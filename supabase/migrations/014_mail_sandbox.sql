-- 014_mail_sandbox.sql
-- Fictional mailbox only. No credentials, provider, worker, queue claim or schedule.
-- ---------------------------------------------------------------------------
-- The immutable draft ID doubles as the sandbox thread ID. Each delivery has a
-- completed job receipt. Replies point to a delivery, reviews to a reply.
-- ---------------------------------------------------------------------------
create unique index if not exists jobs_mail_receipt_idx on public.jobs(workspace_id,id);
create table if not exists public.sandbox_mail_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  draft_id uuid not null,
  event_key text not null,
  kind text not null default 'first' check (kind in ('first','follow','reply','review','stop')),
  parent_id uuid,
  job_id uuid,
  actor_id uuid not null,
  policy_version text not null default 'fixture/v1' check (policy_version='fixture/v1'),
  intent text check (intent in ('positive','pricing','question','later','negative','ambiguous','system','bounce','unsubscribe','complaint')),
  identity_keys text[] not null default '{}',
  created_at timestamptz not null default clock_timestamp(),
  unique (workspace_id,draft_id,event_key),
  unique (workspace_id,prospect_id,draft_id,id),
  check ((kind in ('first','follow')) = (job_id is not null)),
  check ((kind in ('reply','review')) = (intent is not null)),
  check ((kind='first') = (parent_id is null)),
  foreign key (workspace_id,prospect_id,draft_id) references public.prospect_research_drafts(workspace_id,prospect_id,id) on delete cascade,
  foreign key (workspace_id,prospect_id,draft_id,parent_id) references public.sandbox_mail_events(workspace_id,prospect_id,draft_id,id) on delete cascade,
  foreign key (workspace_id,job_id) references public.jobs(workspace_id,id),
  foreign key (workspace_id,actor_id) references public.workspace_users(workspace_id,user_id)
);
create index if not exists sandbox_mail_events_recent_idx on public.sandbox_mail_events(workspace_id,created_at desc);
alter table public.sandbox_mail_events enable row level security;
drop policy if exists sandbox_mail_events_workspace_access on public.sandbox_mail_events;
create policy sandbox_mail_events_workspace_access on public.sandbox_mail_events for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.sandbox_mail_events from public,anon,authenticated,service_role;
grant select,insert on public.sandbox_mail_events to service_role;

-- ---------------------------------------------------------------------------
-- Serialize with qualification, suppression and competing mailbox operations.
-- No content, recipient, job payload or new workspace is supplied by the browser.
-- ---------------------------------------------------------------------------
create or replace function public.record_sandbox_mail(
  p_workspace_id uuid, p_prospect_id uuid, p_owner_id uuid, p_draft_id uuid,
  p_kind text, p_parent_id uuid, p_fixture text, p_intent text, p_freshness_days integer
) returns text language plpgsql security invoker set search_path='' as $$
declare
  person public.prospects;
  parent public.sandbox_mail_events;
  state jsonb;
  q jsonb;
  today date;
  receipt uuid;
  entry uuid;
  k text;
  keys text[];
  label text;
begin
  perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text,0));
  select * into person from public.prospects where workspace_id=p_workspace_id and id=p_prospect_id for update;
  if not found or p_draft_id is null or p_kind is null then return 'blocked'; end if;
  perform 1 from public.workspaces w join public.workspace_users u on w.id=u.workspace_id
    where w.id=p_workspace_id and w.send_mode='disabled' and w.slug like 'sandbox-%'
      and u.user_id=p_owner_id and u.role='owner' and u.status='active';
  if not found then return 'blocked'; end if;
  if p_kind <> 'first' then
    select * into parent from public.sandbox_mail_events where workspace_id=p_workspace_id
      and prospect_id=p_prospect_id and draft_id=p_draft_id and id=p_parent_id;
    if not found or (p_kind='review' and parent.kind <> 'reply')
      or (p_kind in ('follow','stop') and parent.kind <> 'first')
      or (p_kind='reply' and parent.kind not in ('first','follow')) then return 'blocked'; end if;
  elsif p_parent_id is not null then return 'blocked';
  end if;
  if p_kind='reply' then
    -- One immutable event per canned provider fixture per thread. Hard signals
    -- cannot be downgraded by a caller. Keep accepting objections after a stop.
    label := case p_fixture when 'interested' then 'positive' when 'cost' then 'pricing'
      when 'unclear' then 'ambiguous' when 'away' then 'system' when 'failed' then 'bounce'
      when 'remove' then 'unsubscribe' when 'privacy' then 'complaint'
      when 'decline' then 'negative' when 'timing' then 'later' when 'details' then 'question' end;
    if label is null or label is distinct from p_intent then return 'blocked'; end if;
    k := 'reply:' || p_fixture;
  elsif p_kind='review' then
    if p_intent is null
      or p_intent not in ('positive','question','pricing','negative','later','ambiguous','unsubscribe','complaint','bounce')
      then return 'blocked'; end if;
    label := p_intent;
    -- An objection from a stale tab must survive an earlier ordinary review.
    -- Permit only escalation, and key each safety decision independently.
    if p_intent in ('unsubscribe','complaint','bounce') then
      k := 'review:' || parent.id::text || ':' || label;
    else
      if parent.intent in ('unsubscribe','complaint','bounce') or exists(
        select from public.sandbox_mail_events where workspace_id=p_workspace_id and parent_id=parent.id
          and kind='review' and intent in ('unsubscribe','complaint','bounce')
      ) then return 'blocked'; end if;
      k := 'review:' || parent.id::text;
    end if;
  elsif p_kind in ('first','follow','stop') then
    k := p_kind;
  else return 'blocked';
  end if;
  if exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id and draft_id=p_draft_id
      and prospect_id=p_prospect_id and event_key=k) then return 'unchanged'; end if;

  keys := array_remove(public.qualification_keys(person),null);
  if p_kind in ('first','follow') then
    if lower(btrim(coalesce(person.primary_email,''))) !~ '^[a-z0-9._+-]+@[a-z0-9.-]+[.]invalid$'
      or p_freshness_days is null or p_freshness_days not between 1 and 365 then return 'blocked'; end if;
    if exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id and prospect_id=p_prospect_id
      and (kind in ('stop','review') or (kind='reply' and intent <> 'system'))) then return 'stopped'; end if;
    today := (clock_timestamp() at time zone 'UTC')::date;
    if (select count(*) from public.sandbox_mail_events where workspace_id=p_workspace_id and kind in ('first','follow')
      and created_at >= (today::timestamp at time zone 'UTC')) >= 10 then return 'limit'; end if;

    select snapshot into state from public.research_snapshot(p_workspace_id,p_prospect_id,p_freshness_days,'opportunity-score/v1','research/v1');
    q := state->'qualification';
    if state #>> '{draft,id}' is distinct from p_draft_id::text or state #>> '{review,draft_id}' is distinct from p_draft_id::text
      or state #>> '{review,decision}' is distinct from 'approved_internal' or state #>> '{draft,validation_status}' is distinct from 'pass'
      or q->>'suppressed' is distinct from 'false' or q->>'duplicate' is distinct from 'false'
      or q->>'identity_current' is distinct from 'true' or q->>'status' in ('archived','suppressed') or q->>'pipeline_stage'='won'
      or q #>> '{review,trading_status}' is distinct from 'active' or q #>> '{review,client_status}' is distinct from 'prospect'
      or q #>> '{review,entity_type}' not in ('limited_company','llp') or q #>> '{review,contact_route}' not in ('email','both')
      or q #>> '{review,territory_fit}' is distinct from 'inside' or q #>> '{review,service_fit}' not in ('website','local_seo')
      then return 'blocked'; end if;
    if exists(select from unnest(array[
      (q #>> '{review,observed_on}')::date, (q #>> '{verification,verified_at}')::timestamptz at time zone 'UTC',
      (q->>'website_verified_at')::timestamptz at time zone 'UTC',
      case when q->>'website_state'='verified_website' then (q #>> '{audit,completed_at}')::timestamptz at time zone 'UTC' else today end,
      case when q->>'website_state'='verified_website' then (q #>> '{quality,calculated_at}')::timestamptz at time zone 'UTC' else today end
    ]) as dates(observation) where observation is null or today - observation::date not between 0 and p_freshness_days)
      then return 'blocked'; end if;

    -- Completed synchronously in this transaction. Never publish a claimable job.
    insert into public.jobs(workspace_id,type,idempotency_key,payload,status,attempts,max_attempts,trace_id,finished_at)
      values(p_workspace_id,'sandbox.simulate','sandbox.simulate:' || p_draft_id::text || ':' || k,
        jsonb_build_object('draftId',p_draft_id,'prospectId',p_prospect_id),'completed',1,1,p_draft_id::text,clock_timestamp())
      on conflict do nothing returning id into receipt;
    if receipt is null then return 'blocked'; end if;
  else
    -- Preserve identifiers used at delivery even when a business record changes.
    keys := keys || parent.identity_keys;
  end if;

  insert into public.sandbox_mail_events(workspace_id,prospect_id,draft_id,event_key,kind,parent_id,job_id,actor_id,intent,identity_keys)
    values(p_workspace_id,p_prospect_id,p_draft_id,k,p_kind,p_parent_id,receipt,p_owner_id,label,keys) returning id into entry;
  if label in ('unsubscribe','complaint') then
    insert into public.suppressions(id,workspace_id,prospect_id,scope,identity_keys,reason,source,created_by)
      values(entry,p_workspace_id,p_prospect_id,'prospect',keys,'opt_out','sandbox',p_owner_id);
    update public.prospects set status='suppressed',current_opportunity_score=null,current_score_version=null
      where workspace_id=p_workspace_id and id=p_prospect_id and status <> 'archived';
  end if;
  insert into public.activity_events(id,workspace_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
    values(entry,p_workspace_id,p_prospect_id,'sandbox.' || p_kind,'user',p_owner_id,
      case when label in ('unsubscribe','complaint') then 'Sandbox objection recorded. Matching identities suppressed.'
        when p_kind='review' then 'Sandbox reply reviewed. Follow-ups stopped.'
        when p_kind='stop' then 'Sandbox follow-ups stopped manually.'
        when label='system' then 'Sandbox automatic response recorded.'
        when p_kind='reply' then 'Sandbox response recorded. Follow-ups stopped.'
        else 'Owner approved a simulated delivery. No email sent.' end,
      jsonb_build_object('draftId',p_draft_id,'parentId',p_parent_id,'intent',label,'previousIntent',parent.intent,'jobId',receipt));
  return 'saved';
end
$$;
revoke all on function public.record_sandbox_mail(uuid,uuid,uuid,uuid,text,uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.record_sandbox_mail(uuid,uuid,uuid,uuid,text,uuid,text,text,integer) to service_role;
