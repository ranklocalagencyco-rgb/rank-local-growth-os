-- 015_sandbox_pipeline.sql
-- Private manual exercise. No calendar events, workflow jobs or live CRM stage changes.
-- ---------------------------------------------------------------------------
-- Preserve the immutable reviewed thread and its research, including evidence
-- IDs. A meeting pins a brief template version to this exact snapshot.
-- ---------------------------------------------------------------------------
create table if not exists public.sandbox_opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  draft_id uuid not null,
  review_id uuid not null,
  owner_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,prospect_id),
  unique(workspace_id,prospect_id,id),
  foreign key(workspace_id,prospect_id,draft_id,review_id)
    references public.sandbox_mail_events(workspace_id,prospect_id,draft_id,id) on delete cascade,
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id)
);
create table if not exists public.sandbox_meetings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  opportunity_id uuid not null,
  draft_id uuid not null,
  review_id uuid not null,
  foreign key(workspace_id,prospect_id,draft_id,review_id)
    references public.sandbox_mail_events(workspace_id,prospect_id,draft_id,id) on delete cascade,
  owner_id uuid not null,
  start_at timestamptz not null check (isfinite(start_at)),
  timezone text not null default 'Europe/London' check (timezone in ('Europe/London','Asia/Bangkok','UTC')),
  minutes integer not null check (minutes in (15,30,45,60)),
  brief_version text not null default 'brief/v1' check (brief_version='brief/v1'),
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,prospect_id),
  unique(workspace_id,prospect_id,id),
  foreign key(workspace_id,prospect_id,opportunity_id)
    references public.sandbox_opportunities(workspace_id,prospect_id,id) on delete cascade,
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id)
);
create table if not exists public.sandbox_call_results (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  meeting_id uuid not null,
  owner_id uuid not null,
  outcome text not null default 'proposal' check (outcome in ('proposal','won','lost')),
  goal text not null check (length(btrim(goal)) between 1 and 400),
  notes text not null check (length(btrim(notes)) between 1 and 1200),
  next_step text not null check (length(btrim(next_step)) between 1 and 240),
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,prospect_id),
  foreign key(workspace_id,prospect_id,meeting_id)
    references public.sandbox_meetings(workspace_id,prospect_id,id) on delete cascade,
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id)
);
create index if not exists sandbox_meetings_date_idx on public.sandbox_meetings(workspace_id,start_at desc);
create index if not exists sandbox_mail_events_pipeline_idx on public.sandbox_mail_events(workspace_id,prospect_id,created_at desc,id desc);
alter table public.sandbox_opportunities enable row level security;
drop policy if exists sandbox_opportunities_workspace_access on public.sandbox_opportunities;
create policy sandbox_opportunities_workspace_access on public.sandbox_opportunities for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.sandbox_opportunities from public,anon,authenticated,service_role;
grant select,insert on public.sandbox_opportunities to service_role;
alter table public.sandbox_meetings enable row level security;
drop policy if exists sandbox_meetings_workspace_access on public.sandbox_meetings;
create policy sandbox_meetings_workspace_access on public.sandbox_meetings for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.sandbox_meetings from public,anon,authenticated,service_role;
grant select,insert on public.sandbox_meetings to service_role;
alter table public.sandbox_call_results enable row level security;
drop policy if exists sandbox_call_results_workspace_access on public.sandbox_call_results;
create policy sandbox_call_results_workspace_access on public.sandbox_call_results for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.sandbox_call_results from public,anon,authenticated,service_role;
grant select,insert on public.sandbox_call_results to service_role;

-- ---------------------------------------------------------------------------
-- Re-evaluate on every read and inside the write lock. An old reply reviewed
-- after a newer decline cannot take precedence. A safety signal always wins.
-- ---------------------------------------------------------------------------
create or replace function public.sandbox_interest(
  p_workspace_id uuid, p_prospect_id uuid, p_freshness_days integer
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  r public.sandbox_mail_events;
  decision uuid;
  state jsonb;
  q jsonb;
  today date := (statement_timestamp() at time zone 'UTC')::date;
begin
  if p_freshness_days is null or p_freshness_days not between 1 and 365 or p_prospect_id is null
    or exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id and prospect_id=p_prospect_id
      and (kind='stop' or intent in ('unsubscribe','complaint','bounce'))) then return null; end if;
  select * into r from public.sandbox_mail_events where workspace_id=p_workspace_id and prospect_id=p_prospect_id
    and kind='reply' and intent <> 'system' order by created_at desc,id desc limit 1;
  if not found or r.intent not in ('positive','question','pricing','ambiguous') then return null; end if;
  select id into decision from public.sandbox_mail_events where workspace_id=p_workspace_id and prospect_id=p_prospect_id
    and draft_id=r.draft_id and kind='review' and parent_id=r.id and intent='positive';
  if not found or exists(select from public.sandbox_opportunities where workspace_id=p_workspace_id
    and prospect_id=p_prospect_id and draft_id<>r.draft_id) then return null; end if;
  select snapshot into state from public.research_snapshot(p_workspace_id,p_prospect_id,p_freshness_days,'opportunity-score/v1','research/v1');
  q := state->'qualification';
  if state #>> '{draft,id}' is distinct from r.draft_id::text or state #>> '{review,draft_id}' is distinct from r.draft_id::text
    or state #>> '{review,decision}' is distinct from 'approved_internal' or state #>> '{draft,validation_status}' is distinct from 'pass'
    or q->>'suppressed' is distinct from 'false' or q->>'duplicate' is distinct from 'false'
    or q->>'identity_current' is distinct from 'true' or q->>'status' in ('archived','suppressed')
    or q->>'pipeline_stage' in ('won','lost') or q #>> '{review,trading_status}' is distinct from 'active'
    or q #>> '{review,client_status}' is distinct from 'prospect'
    or not exists(select from public.prospects where workspace_id=p_workspace_id and id=p_prospect_id
      and lower(btrim(primary_email)) ~ '^[a-z0-9._+-]+@[a-z0-9.-]+[.]invalid$') then return null; end if;
  if exists(select from unnest(array[
    (q #>> '{review,observed_on}')::date, ((q #>> '{verification,verified_at}')::timestamptz at time zone 'UTC')::date,
    ((q->>'website_verified_at')::timestamptz at time zone 'UTC')::date,
    case when q->>'website_state'='verified_website' then ((q #>> '{audit,completed_at}')::timestamptz at time zone 'UTC')::date else today end,
    case when q->>'website_state'='verified_website' then ((q #>> '{quality,calculated_at}')::timestamptz at time zone 'UTC')::date else today end
  ]) as dates(observation) where observation is null or today - observation not between 0 and p_freshness_days)
    then return null; end if;
  return jsonb_build_object('review',decision,'reply',r.event_key,'research',state);
end
$$;
revoke all on function public.sandbox_interest(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.sandbox_interest(uuid,uuid,integer) to service_role;

-- ---------------------------------------------------------------------------
-- Append one step and its audit event atomically. A conflicting replay never
-- overwrites the first decision. All business identifiers are rechecked.
-- ---------------------------------------------------------------------------
create or replace function public.record_sandbox_pipeline(
  p_workspace_id uuid, p_prospect_id uuid, p_owner_id uuid, p_review_id uuid,
  p_draft_id uuid, p_freshness_days integer, p_kind text, p_values jsonb
) returns text language plpgsql security invoker set search_path='' as $$
declare
  interest jsonb;
  opportunity public.sandbox_opportunities;
  meeting public.sandbox_meetings;
  result public.sandbox_call_results;
  entry uuid;
  label text;
  wall timestamp;
  zone text;
  instant timestamptz;
  duration integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text,0));
  perform 1 from public.prospects where workspace_id=p_workspace_id and id=p_prospect_id for update;
  if not found or p_review_id is null or p_draft_id is null or jsonb_typeof(p_values) is distinct from 'object'
    then return 'blocked'; end if;
  perform 1 from public.workspaces w join public.workspace_users u on w.id=u.workspace_id
    where w.id=p_workspace_id and w.send_mode='disabled' and w.slug like 'sandbox-%'
      and u.user_id=p_owner_id and u.role='owner' and u.status='active';
  if not found then return 'blocked'; end if;
  interest := public.sandbox_interest(p_workspace_id,p_prospect_id,p_freshness_days);
  if interest->>'review' is distinct from p_review_id::text or interest #>> '{research,draft,id}' is distinct from p_draft_id::text
    then return 'blocked'; end if;
  select * into opportunity from public.sandbox_opportunities where workspace_id=p_workspace_id and prospect_id=p_prospect_id;
  select * into meeting from public.sandbox_meetings where workspace_id=p_workspace_id and prospect_id=p_prospect_id;
  if p_kind='open' and p_values='{}'::jsonb then
    if opportunity.id is not null then return 'unchanged'; end if;
    insert into public.sandbox_opportunities(workspace_id,prospect_id,draft_id,review_id,owner_id)
      values(p_workspace_id,p_prospect_id,p_draft_id,p_review_id,p_owner_id) returning id into entry;
    label := 'Sandbox opportunity opened after positive review.';
  elsif p_kind='meet' and opportunity.id is not null then
    zone := p_values->>'zone';
    if zone is null or zone not in ('Europe/London','Asia/Bangkok','UTC')
      or coalesce(p_values->>'start','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(p_values->>'minutes','') not in ('15','30','45','60')
      or p_values - array['start','minutes','zone'] <> '{}'::jsonb then return 'blocked'; end if;
    begin
      wall := (p_values->>'start')::timestamp;
    exception when datetime_field_overflow or invalid_datetime_format then return 'blocked'; end;
    duration := (p_values->>'minutes')::integer;
    instant := wall at time zone zone;
    -- Reject skipped and repeated UK wall times. UTC is always unambiguous.
    if (instant at time zone zone) <> wall or ((instant - interval '1 hour') at time zone zone)=wall
      or ((instant + interval '1 hour') at time zone zone)=wall then return 'time'; end if;
    if meeting.id is not null then
      if (meeting.start_at,meeting.timezone,meeting.minutes)=(instant,zone,duration) then return 'unchanged'; end if;
      return 'conflict';
    end if;
    insert into public.sandbox_meetings(workspace_id,prospect_id,owner_id,opportunity_id,draft_id,review_id,start_at,timezone,minutes)
      values(p_workspace_id,p_prospect_id,p_owner_id,opportunity.id,p_draft_id,p_review_id,instant,zone,duration) returning id into entry;
    label := 'Sandbox meeting and brief recorded. No invitation sent.';
  elsif p_kind='result' and meeting.id is not null then
    if meeting.start_at > clock_timestamp() then return 'future'; end if;
    if p_values->>'meeting' is distinct from meeting.id::text or coalesce(p_values->>'outcome','') not in ('proposal','won','lost')
      or p_values - array['meeting','outcome','goal','notes','next'] <> '{}'::jsonb
      or exists(select from unnest(array['goal','notes','next']) as fields(k)
        where jsonb_typeof(p_values->k) is distinct from 'string' or (p_values->>k) !~ '[^[:space:]]'
        or length(p_values->>k) > case k when 'goal' then 400 when 'notes' then 1200 else 240 end)
      then return 'blocked'; end if;
    select * into result from public.sandbox_call_results where workspace_id=p_workspace_id and prospect_id=p_prospect_id;
    if found then
      if (result.goal,result.notes,result.next_step,result.outcome)=(p_values->>'goal',p_values->>'notes',p_values->>'next',p_values->>'outcome')
        then return 'unchanged'; end if;
      return 'conflict';
    end if;
    insert into public.sandbox_call_results(workspace_id,prospect_id,owner_id,meeting_id,goal,notes,next_step,outcome)
      values(p_workspace_id,p_prospect_id,p_owner_id,meeting.id,p_values->>'goal',p_values->>'notes',p_values->>'next',p_values->>'outcome')
      returning id into entry;
    label := 'Sandbox call recorded with next step.';
  else return 'blocked';
  end if;
  insert into public.activity_events(id,workspace_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
    values(entry,p_workspace_id,p_prospect_id,'sandbox.pipeline.' || p_kind,'user',p_owner_id,label,
      jsonb_build_object('draftId',p_draft_id,'reviewId',p_review_id,'outcome',p_values->>'outcome'));
  return 'saved';
end
$$;
revoke all on function public.record_sandbox_pipeline(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_sandbox_pipeline(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- One consistent read. Lifetime counts use all workspace records, including
-- paused history. Only the bounded review list needs evidence revalidation.
-- ---------------------------------------------------------------------------
create or replace function public.sandbox_board(p_workspace_id uuid,p_owner_id uuid,p_freshness_days integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  with interested as materialized (
    select distinct e.prospect_id from public.sandbox_mail_events e
    join public.sandbox_mail_events reply on reply.workspace_id=e.workspace_id and reply.prospect_id=e.prospect_id
      and reply.draft_id=e.draft_id and reply.id=e.parent_id and reply.kind='reply'
      and reply.intent in ('positive','question','pricing','ambiguous')
    where e.workspace_id=p_workspace_id and e.kind='review' and e.intent='positive'
  ), cards as materialized (
    select i.prospect_id,public.sandbox_interest(p_workspace_id,i.prospect_id,p_freshness_days) as interest,
      o.id as opportunity, m.id as meeting,m.start_at,m.minutes,m.timezone,m.brief_version,original.event_key as meeting_reply,
      r.goal,r.notes,r.next_step,r.outcome
    from interested i
    left join public.sandbox_opportunities o on o.workspace_id=p_workspace_id and o.prospect_id=i.prospect_id
    left join public.sandbox_meetings m on m.workspace_id=p_workspace_id and m.prospect_id=i.prospect_id and m.opportunity_id=o.id
    left join public.sandbox_mail_events reviewed on reviewed.workspace_id=m.workspace_id and reviewed.id=m.review_id
    left join public.sandbox_mail_events original on original.workspace_id=m.workspace_id and original.id=reviewed.parent_id
    left join public.sandbox_call_results r on r.workspace_id=p_workspace_id and r.meeting_id=m.id and r.prospect_id=i.prospect_id
    where (select count(*) from interested)<=100
  )
  select jsonb_build_object(
    'workspace',p_workspace_id,
    'cards',coalesce((select jsonb_agg(case when interest is null then jsonb_build_object('prospect_id',prospect_id)
      else to_jsonb(c) end order by start_at,prospect_id) from cards c),'[]'::jsonb),
    'metrics',jsonb_build_object(
      'candidates',(select count(*) from public.discovery_candidates where workspace_id=p_workspace_id),
      'resolved',(select count(distinct resolved_prospect_id) from public.discovery_candidates where workspace_id=p_workspace_id),
      'scored',(select count(distinct prospect_id) from public.opportunity_scores where workspace_id=p_workspace_id),
      'audited',(select count(distinct prospect_id) from public.website_audit_runs where workspace_id=p_workspace_id and status='completed'),
      'approved',(select count(*) from public.prospect_draft_reviews where workspace_id=p_workspace_id and decision='approved_internal'),
      'rejected',(select count(*) from public.prospect_draft_reviews where workspace_id=p_workspace_id and decision='rejected'),
      'sent',(select count(distinct prospect_id) from public.sandbox_mail_events where workspace_id=p_workspace_id and kind='first'),
      'replied',(select count(distinct prospect_id) from public.sandbox_mail_events where workspace_id=p_workspace_id and kind='reply'
        and intent not in ('system','bounce')),
      'positive',(select count(*) from interested),
      'opened',(select count(*) from public.sandbox_opportunities where workspace_id=p_workspace_id),
      'meetings',(select count(*) from public.sandbox_meetings where workspace_id=p_workspace_id),
      'won',(select count(*) from public.sandbox_call_results where workspace_id=p_workspace_id and outcome='won'),
      'lost',(select count(*) from public.sandbox_call_results where workspace_id=p_workspace_id and outcome='lost'),
      'failedJobs',(select count(*) from public.jobs where workspace_id=p_workspace_id and status in ('failed','dead_letter')),
      'runs',(select count(*) from public.campaign_runs where workspace_id=p_workspace_id),
      'usd',(select coalesce(sum(provider_cost_usd),0) from public.campaign_runs where workspace_id=p_workspace_id)
    )
  ) where exists(select from public.workspaces w join public.workspace_users u on w.id=u.workspace_id
    where w.id=p_workspace_id and w.send_mode='disabled' and w.slug like 'sandbox-%'
      and u.user_id=p_owner_id and u.role='owner' and u.status='active');
$$;
revoke all on function public.sandbox_board(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.sandbox_board(uuid,uuid,integer) to service_role;
