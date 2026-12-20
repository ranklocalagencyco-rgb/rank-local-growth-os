-- 016_owner_controls.sql · Local sequence, reply, deal and stop controls.
-- ---------------------------------------------------------------------------
create table if not exists public.owner_actions (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null,
  prospect_id uuid,
  draft_id uuid,
  anchor uuid,
  kind text not null default 'pause' check(kind in ('pause','resume','plan','answer','handoff','won','lost','done','sync_hold','sync_cursor','inbound')),
  action_key text not null,
  details jsonb not null default '{}'::jsonb,
  due_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,action_key),
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id),
  foreign key(workspace_id,prospect_id,draft_id,anchor)
    references public.sandbox_mail_events(workspace_id,prospect_id,draft_id,id) on delete cascade,
  check ((kind in ('pause','resume','sync_hold','sync_cursor') and prospect_id is null and draft_id is null and anchor is null)
    or (kind not in ('pause','resume','sync_hold','sync_cursor') and prospect_id is not null and draft_id is not null and anchor is not null))
);
create index if not exists owner_actions_recent_idx on public.owner_actions(workspace_id,seq desc);
create index if not exists owner_actions_prospect_idx on public.owner_actions(workspace_id,prospect_id,created_at desc);
alter table public.owner_actions enable row level security;
drop policy if exists owner_actions_workspace_access on public.owner_actions;
create policy owner_actions_workspace_access on public.owner_actions for all to service_role
 using(public.is_workspace_member(workspace_id)) with check(public.is_workspace_member(workspace_id));
revoke all on public.owner_actions from public,anon,authenticated,service_role;
grant select,insert on public.owner_actions to service_role;

-- ---------------------------------------------------------------------------
-- One owner decision under the same workspace lock as the existing inbox.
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
   if not found then return 'blocked'; end if;
   if p_kind='plan' then
     if prev.kind='pause' or e.kind<>'first' or p_values-array['days']<>'{}'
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
         if p_values-array['budget','timing','decision','transcript','due']<>'{}'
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
-- Check the last possible point, including legacy first/follow actions. A
-- rejection rolls back the completed job receipt in the same transaction.
create or replace function public.guard_simulation() returns trigger language plpgsql security invoker set search_path='' as $$
declare
 due timestamptz;
 local_time timestamp;
 today timestamptz;
begin
 if new.kind not in ('first','follow') then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('qualification:'||new.workspace_id::text,0));
 if (select kind from public.owner_actions where workspace_id=new.workspace_id and kind in ('pause','resume') order by seq desc limit 1)='pause'
   then raise exception 'Paused by owner' using errcode='P7010'; end if;
 if exists(select from public.campaigns c join public.discovery_candidates d on c.workspace_id=d.workspace_id and c.id=d.campaign_id
   where c.workspace_id=new.workspace_id and d.resolved_prospect_id=new.prospect_id and c.status in ('paused','completed'))
   then raise exception 'Inactive campaign' using errcode='P7013'; end if;
 if (select kind='sync_hold' or details ? 'page' from public.owner_actions
      where workspace_id=new.workspace_id and kind in ('sync_hold','sync_cursor') order by seq desc limit 1)
   then raise exception 'Sync incomplete' using errcode='P7014'; end if;
 if new.kind='follow' then
   select due_at into due from public.owner_actions where workspace_id=new.workspace_id and draft_id=new.draft_id and kind='plan';
   local_time:=clock_timestamp() at time zone 'Europe/London';
   if due is not null and (clock_timestamp()<due or extract(isodow from local_time)>5 or
     local_time::time<time '09:00' or local_time::time>=time '17:00') then
     raise exception 'Outside planned window' using errcode='P7011'; end if;
 end if;
 today:=date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC';
 if exists(select from public.campaigns c where c.workspace_id=new.workspace_id and c.daily_send_cap is not null
   and exists(select from public.discovery_candidates d where d.workspace_id=c.workspace_id and d.campaign_id=c.id
     and d.resolved_prospect_id=new.prospect_id)
   and c.daily_send_cap <= (select count(*) from public.sandbox_mail_events m where m.workspace_id=c.workspace_id
     and m.kind in ('first','follow') and m.created_at>=today and exists(select from public.discovery_candidates d
       where d.workspace_id=c.workspace_id and d.campaign_id=c.id and d.resolved_prospect_id=m.prospect_id)))
    then raise exception 'Campaign limit reached' using errcode='P7012'; end if;
 return new;
end $$;
revoke all on function public.guard_simulation() from public,anon,authenticated;
grant execute on function public.guard_simulation() to service_role;
drop trigger if exists guard_simulation on public.sandbox_mail_events;
create trigger guard_simulation before insert on public.sandbox_mail_events for each row execute function public.guard_simulation();

-- ---------------------------------------------------------------------------
-- Workspace-level counts only. Campaign attribution is multi-touch. Names
-- remain separate even when campaigns have identical display names.
create or replace function public.owner_metrics(p_workspace_id uuid,p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 with persons as (
   select p.id,coalesce(nullif(p.city,''),'Unknown') as city,
     case when score.total_score is null then 'Unscored' when score.total_score>=80 then '80–100'
       when score.total_score>=60 then '60–79' else '0–59' end as band,
     exists(select from public.sandbox_mail_events e where e.workspace_id=p.workspace_id and e.prospect_id=p.id and e.kind='first') as sent,
     exists(select from public.sandbox_mail_events e where e.workspace_id=p.workspace_id and e.prospect_id=p.id and e.kind='reply' and e.intent not in ('bounce','system')) as replied,
     exists(select from public.sandbox_meetings m where m.workspace_id=p.workspace_id and m.prospect_id=p.id) as meeting,
     (exists(select from public.sandbox_call_results r where r.workspace_id=p.workspace_id and r.prospect_id=p.id and r.outcome='won')
       or exists(select from public.owner_actions a where a.workspace_id=p.workspace_id and a.prospect_id=p.id and a.kind='won')) as won
   from public.prospects p left join lateral (
     select total_score from public.opportunity_scores s where s.workspace_id=p.workspace_id and s.prospect_id=p.id
     order by s.created_at desc,s.id desc limit 1
   ) score on true where p.workspace_id=p_workspace_id
 ), segments as (
   select id,'Town' as dimension,city as label from persons
   union all select id,'Score',band from persons
   union all select distinct d.resolved_prospect_id,'Category',coalesce(nullif(d.candidate_category,''),'Unknown')
     from public.discovery_candidates d where d.workspace_id=p_workspace_id and d.resolved_prospect_id is not null
   union all select distinct d.resolved_prospect_id,'Campaign',c.name||' · '||left(c.id::text,8)
     from public.campaigns c left join public.discovery_candidates d on d.campaign_id=c.id and d.workspace_id=c.workspace_id
     where c.workspace_id=p_workspace_id
 ), groups as (
   select dimension,label,count(p.id) as prospects,count(*) filter(where sent) as sent,
     count(*) filter(where replied) as replies,count(*) filter(where meeting) as meetings,count(*) filter(where won) as won
     from segments s left join persons p using(id) group by dimension,label
 ), jobs as (
   select type,count(*) filter(where status='queued') as queued,count(*) filter(where status='running') as running,
    count(*) filter(where status='completed') as completed,count(*) filter(where status in ('failed','dead_letter')) as failed
    from public.jobs where workspace_id=p_workspace_id group by type
 ), costs as (
   select coalesce(provider,'Unknown') as provider,sum(provider_requests) as requests,sum(provider_cost_usd) as usd
    from public.campaign_runs where workspace_id=p_workspace_id group by provider
 )
 select jsonb_build_object('groups',coalesce((select jsonb_agg(g order by dimension,prospects desc,label) from groups g),'[]'),
   'jobs',coalesce((select jsonb_agg(j order by type) from jobs j),'[]'),
   'costs',coalesce((select jsonb_agg(c order by provider) from costs c),'[]'),
   'auditFailures',(select count(*) from public.website_audit_runs where workspace_id=p_workspace_id and status in ('failed','blocked')),
   'bounces',(select count(distinct prospect_id) from public.sandbox_mail_events where workspace_id=p_workspace_id and intent='bounce'),
   'objections',(select count(distinct prospect_id) from public.sandbox_mail_events where workspace_id=p_workspace_id and intent in ('complaint','unsubscribe')),
   'corrections',(select count(*) from public.sandbox_mail_events r join public.sandbox_mail_events m
     on m.workspace_id=r.workspace_id and m.id=r.parent_id where r.workspace_id=p_workspace_id and r.kind='review' and m.intent<>r.intent))
 where exists(select from public.workspace_users u join public.workspaces w on u.workspace_id=w.id where w.id=p_workspace_id
   and u.user_id=p_owner_id and u.status='active' and u.role='owner' and w.slug like 'sandbox-%' and w.send_mode='disabled');
$$;
revoke all on function public.owner_metrics(uuid,uuid) from public,anon,authenticated;
grant execute on function public.owner_metrics(uuid,uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Single fictional mailbox per workspace. The sandbox draft UUID is its thread
-- reference. Keep receipts, never sender headers or MIME. An interrupted sync
-- holds outbound touches until a complete page commits its cursor.
create or replace function public.mail_checkpoint(p_workspace_id uuid,p_owner_id uuid,p_op text,
 p_cursor jsonb,p_next jsonb,p_thread uuid,p_message text,p_intent text)
returns text language plpgsql security invoker set search_path='' as $$
declare
 latest public.owner_actions;
 e public.sandbox_mail_events;
 receipt public.owner_actions;
 example text;
 result text;
begin
 perform pg_advisory_xact_lock(hashtextextended('qualification:'||p_workspace_id::text,0));
 if not exists(select from public.workspace_users u join public.workspaces w on w.id=u.workspace_id
     where w.id=p_workspace_id and w.slug like 'sandbox-%' and w.send_mode='disabled'
       and u.user_id=p_owner_id and u.status='active' and u.role='owner') then return 'blocked'; end if;
 if jsonb_typeof(p_cursor) is distinct from 'object' or coalesce(p_cursor->>'since','') !~ '^[0-9]{1,30}$'
   or p_cursor-array['since','page']<>'{}' or length(coalesce(p_cursor->>'page',''))>2048 then return 'blocked'; end if;
 select * into latest from public.owner_actions where workspace_id=p_workspace_id and kind in ('sync_hold','sync_cursor')
   order by seq desc limit 1;
 if latest.id is not null and latest.details<>p_cursor then return 'conflict'; end if;
 if p_op='hold' then
   if latest.kind='sync_hold' then return 'unchanged'; end if;
   insert into public.owner_actions(workspace_id,owner_id,kind,action_key,details)
     values(p_workspace_id,p_owner_id,'sync_hold','hold:'||coalesce(latest.id::text,'start'),p_cursor);
   return 'saved';
 end if;
 if latest.kind is distinct from 'sync_hold' then return 'blocked'; end if;
 if p_op='advance' then
   if jsonb_typeof(p_next) is distinct from 'object' or p_next-array['since','page']<>'{}'
     or coalesce(p_next->>'since','') !~ '^[0-9]{1,30}$'
     or (p_next->>'since')::numeric < (p_cursor->>'since')::numeric
     or (p_next ? 'page' and (length(coalesce(p_next->>'page','')) not between 1 and 2048
       or p_next->>'since'<>p_cursor->>'since' or p_next=p_cursor)) then return 'blocked'; end if;
   insert into public.owner_actions(workspace_id,owner_id,kind,action_key,details)
    values(p_workspace_id,p_owner_id,'sync_cursor','cursor:'||latest.id::text,p_next);
   return 'saved';
 end if;
 if p_op is distinct from 'ingest' or coalesce(p_message,'') !~ '^[a-zA-Z0-9_-]{1,128}$' then return 'blocked'; end if;
 select * into e from public.sandbox_mail_events where workspace_id=p_workspace_id and draft_id=p_thread and kind='first';
 if not found then return 'blocked'; end if;
 select * into receipt from public.owner_actions where workspace_id=p_workspace_id and action_key='inbound:'||p_message;
 if found then
   if receipt.draft_id=p_thread and receipt.details->>'intent'=p_intent then return 'unchanged'; end if;
   return 'conflict';
 end if;
 -- Only known synthetic messages are eligible for this rehearsal.
 example:=case p_intent when 'positive' then 'interested' when 'question' then 'details' when 'pricing' then 'cost'
   when 'negative' then 'decline' when 'later' then 'timing' when 'ambiguous' then 'unclear' when 'system' then 'away'
   when 'unsubscribe' then 'remove' when 'complaint' then 'privacy' when 'bounce' then 'failed' end;
 if example is null then return 'blocked'; end if;
 result:=public.record_sandbox_mail(p_workspace_id,e.prospect_id,p_owner_id,e.draft_id,'reply',e.id,example,p_intent,90);
 if result not in ('saved','unchanged') then return 'blocked'; end if;
 -- Same-ID retries returned above. A different ID with identical ordinary
 -- wording cannot reuse an earlier human decision. Close the fictional
 -- thread conservatively and keep processing any subsequent objections.
 if result='unchanged' and p_intent not in ('bounce','complaint','unsubscribe','system') then
   result:=public.record_sandbox_mail(p_workspace_id,e.prospect_id,p_owner_id,e.draft_id,'stop',e.id,null,null,90);
   if result not in ('saved','unchanged') then return 'blocked'; end if;
 end if;
 insert into public.owner_actions(workspace_id,owner_id,prospect_id,draft_id,anchor,kind,action_key,details)
   values(p_workspace_id,p_owner_id,e.prospect_id,e.draft_id,e.id,'inbound','inbound:'||p_message,jsonb_build_object('intent',p_intent));
 return 'saved';
end $$;
revoke all on function public.mail_checkpoint(uuid,uuid,text,jsonb,jsonb,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mail_checkpoint(uuid,uuid,text,jsonb,jsonb,uuid,text,text) to service_role;
