-- 019_sales_board.sql | A single owner snapshot and a recovery veto for the local pipeline.
-- ---------------------------------------------------------------------------
-- A later page may contain an objection. Match the simulation guard and also
-- check the durable recovery row, including its final owner-review phase.
create or replace function public.sales_inbox_held(p_workspace_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from public.inbox_recovery where workspace_id=p_workspace_id)
    or coalesce((select kind='sync_hold' or details ? 'page' from public.owner_actions
      where workspace_id=p_workspace_id and kind in ('sync_hold','sync_cursor')
      order by seq desc limit 1),false);
$$;
revoke all on function public.sales_inbox_held(uuid) from public,anon,authenticated;
grant execute on function public.sales_inbox_held(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Retain 015 interest checks. Both write RPCs already call this after taking
-- the same workspace lock as inbox_step. Empty cards retain lifetime counts.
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
  if public.sales_inbox_held(p_workspace_id) or p_freshness_days is null or p_freshness_days not between 1 and 365 or p_prospect_id is null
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
-- Preserve the 016 action keys and add optional, bounded owner statements.
create or replace function public.record_owner_action(p_workspace_id uuid,p_owner_id uuid,p_freshness_days integer,
 p_kind text,p_anchor uuid,p_values jsonb) returns text language plpgsql security invoker set search_path='' as $$
declare
 e public.sandbox_mail_events;
 prev public.owner_actions;
 k text;
 due timestamptz;
 r public.sandbox_call_results;
 day_local date;
 n integer;
 state jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text,0));
 if not exists(select from public.workspaces w join public.workspace_users u on u.workspace_id=w.id
   where w.id=p_workspace_id and w.slug like 'sandbox-%' and w.send_mode='disabled'
   and u.user_id=p_owner_id and u.role='owner' and u.status='active')
   or jsonb_typeof(p_values) is distinct from 'object' then return 'blocked'; end if;
 select * into prev from public.owner_actions where workspace_id=p_workspace_id and kind in ('pause','resume') order by seq desc limit 1;
 if p_kind in ('pause','resume') then
   if p_values<>'{}' then return 'blocked'; end if;
   if coalesce(prev.kind,'resume')=p_kind then return 'unchanged'; end if;
   if p_anchor is distinct from prev.id then return 'conflict'; end if;
   k:=p_kind||':'||coalesce(prev.id::text,'initial');
 else
   select * into e from public.sandbox_mail_events where workspace_id=p_workspace_id and id=p_anchor;
   if not found then return 'blocked'; end if;
   perform 1 from public.prospects where workspace_id=p_workspace_id and id=e.prospect_id for update;
   -- A membership can change while the prospect row is locked elsewhere.
   if not found or not exists(select from public.workspaces w join public.workspace_users u on u.workspace_id=w.id
     where w.id=p_workspace_id and w.slug like 'sandbox-%' and w.send_mode='disabled'
       and u.user_id=p_owner_id and u.role='owner' and u.status='active') then return 'blocked'; end if;
   if p_kind='plan' then
     if public.sales_inbox_held(p_workspace_id) or prev.kind='pause' or e.kind<>'first' or p_values-array['days']<>'{}'
       or coalesce(p_values->>'days','') not in ('1','2','3','4','5','7','10')
       or exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id and prospect_id=e.prospect_id
         and (kind in ('follow','review','stop') or (kind='reply' and intent<>'system')))
       then return 'blocked'; end if;
     select snapshot into state from public.research_snapshot(p_workspace_id,e.prospect_id,p_freshness_days,'opportunity-score/v1','research/v1');
     if state #>> '{draft,id}' is distinct from e.draft_id::text
       or state #>> '{review,decision}' is distinct from 'approved_internal'
       or state #>> '{qualification,identity_current}' is distinct from 'true'
       or state #>> '{qualification,suppressed}' is distinct from 'false'
       or state #>> '{qualification,duplicate}' is distinct from 'false'
       or state #>> '{qualification,status}' in ('archived','suppressed')
       or exists(select from public.campaigns c join public.discovery_candidates d on c.workspace_id=d.workspace_id and c.id=d.campaign_id
         where c.workspace_id=p_workspace_id and d.resolved_prospect_id=e.prospect_id and c.status in ('paused','completed'))
       then return 'blocked'; end if;
     n:=(p_values->>'days')::integer;
     day_local:=(clock_timestamp() at time zone 'Europe/London')::date;
     while n>0 loop
       day_local:=day_local+1;
       if extract(isodow from day_local)<=5 then n:=n-1; end if;
     end loop;
     due:=(day_local+time '09:00') at time zone 'Europe/London';
     k:='plan:'||e.draft_id::text;
   else
     if e.kind<>'review' or public.sandbox_interest(p_workspace_id,e.prospect_id,p_freshness_days)->>'review'
       is distinct from e.id::text then return 'blocked'; end if;
     if p_kind='answer' then
       if prev.kind='pause' or p_values-array['body','model','original']<>'{}'
        or p_values->>'model' is distinct from 'reply-selector/v1'
        or exists(select from unnest(array['body','original']) t where jsonb_typeof(p_values->t) is distinct from 'string'
         or length(btrim(p_values->>t)) not between 1 and 800)
        or exists(select from public.sandbox_call_results where workspace_id=p_workspace_id and prospect_id=e.prospect_id)
        then return 'blocked'; end if;
       k:='answer:'||e.id::text;
     else
       select * into r from public.sandbox_call_results where workspace_id=p_workspace_id and prospect_id=e.prospect_id;
       if not found or r.outcome<>'proposal' then return 'blocked'; end if;
       if p_kind='handoff' then
         if p_values-array['budget','timing','decision','transcript','due',
              'problem','scope','objections','exclusions','assumptions','risks']<>'{}'
           or exists(select from unnest(array['problem','scope','objections','exclusions','assumptions','risks']) t
             where p_values ? t and (jsonb_typeof(p_values->t)<>'string' or length(p_values->>t)>400))
           or exists(select from unnest(array['budget','timing','decision','transcript','due']) t
             where jsonb_typeof(p_values->t) is distinct from 'string'
               or length(p_values->>t)>case when t='transcript' then 4000 else 240 end)
           or p_values->>'due' !~ '^20[0-9]{2}-[01][0-9]-[0-3][0-9]$' then return 'blocked'; end if;
         begin
           due:=((p_values->>'due')::date+time '09:00') at time zone 'Europe/London';
         exception when datetime_field_overflow or invalid_datetime_format then return 'blocked'; end;
         k:='handoff:'||e.prospect_id::text;
       elsif p_kind in ('won','lost','done') and p_values='{}' and exists(
         select from public.owner_actions where workspace_id=p_workspace_id and prospect_id=e.prospect_id and kind='handoff') then
         k:=(case when p_kind='done' then 'done:' else 'close:' end)||e.prospect_id::text;
       else return 'blocked'; end if;
     end if;
   end if;
 end if;
 select * into prev from public.owner_actions where workspace_id=p_workspace_id and action_key=k;
 if found then
   if prev.kind=p_kind and prev.details=p_values then return 'unchanged'; end if;
   return 'conflict';
 end if;
 insert into public.owner_actions(workspace_id,owner_id,prospect_id,draft_id,anchor,kind,action_key,details,due_at)
 values(p_workspace_id,p_owner_id,e.prospect_id,e.draft_id,e.id,p_kind,k,p_values,due);
 return 'saved';
end $$;
revoke all on function public.record_owner_action(uuid,uuid,integer,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.record_owner_action(uuid,uuid,integer,text,uuid,jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Stable functions share the statement snapshot. Project only the current
-- answer and the proposal actions for visible cards. No mailbox log or tokens.
create or replace function public.sandbox_sales_board(p_workspace_id uuid,p_owner_id uuid,p_freshness_days integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  with board as materialized (
    select public.sandbox_board(p_workspace_id,p_owner_id,p_freshness_days) as b
    where p_freshness_days between 1 and 365
  )
  select jsonb_build_object(
    'snapshot', b,
    'held', public.sales_inbox_held(p_workspace_id),
    'won', (select count(*) from public.owner_actions where workspace_id=p_workspace_id and kind='won'),
    'lost', (select count(*) from public.owner_actions where workspace_id=p_workspace_id and kind='lost'),
    'actions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'prospect',a.prospect_id,'draft',a.draft_id,'anchor',a.anchor,'kind',a.kind,
        'due',a.due_at,'details',case when a.kind='answer' then jsonb_build_object('body',a.details->'body')
                                    else a.details end) order by a.seq)
      from jsonb_array_elements(b->'cards') c
      join public.owner_actions a on a.workspace_id=p_workspace_id
        and a.prospect_id=(c->>'prospect_id')::uuid
        and a.draft_id=(c#>>'{interest,research,draft,id}')::uuid
      where (a.kind='answer' and a.anchor=(c#>>'{interest,review}')::uuid and c->>'outcome' is null)
        or (a.kind in ('handoff','won','lost','done') and c->>'outcome'='proposal')
    ),'[]'::jsonb)
  ) from board where b is not null;
$$;
revoke all on function public.sandbox_sales_board(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.sandbox_sales_board(uuid,uuid,integer) to service_role;
