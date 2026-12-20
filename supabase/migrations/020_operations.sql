-- 020_operations.sql | Local owner analytics and bounded score retry.
-- ---------------------------------------------------------------------------
-- Reuse the sales lock and reject stale resume or touch submissions during
-- recovery. Never block incoming stops, reviews or an emergency pause.
create or replace function public.guard_recovery_hold() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('qualification:'||new.workspace_id::text,0));
  if public.sales_inbox_held(new.workspace_id) then
    raise exception 'Inbox review pending' using errcode='P7014';
  end if;
  return new;
end $$;
revoke all on function public.guard_recovery_hold() from public,anon,authenticated;
grant execute on function public.guard_recovery_hold() to service_role;
drop trigger if exists recovery_resume on public.owner_actions;
create trigger recovery_resume before insert on public.owner_actions
 for each row when (new.kind='resume') execute function public.guard_recovery_hold();
drop trigger if exists recovery_touch on public.sandbox_mail_events;
create trigger recovery_touch before insert on public.sandbox_mail_events
 for each row when (new.kind in ('first','follow')) execute function public.guard_recovery_hold();

-- ---------------------------------------------------------------------------
-- A score uses stored audit evidence only. A retry may advance the next due
-- time on an existing failed job. It cannot mint a job or reset its budget.
create or replace function public.score_retry_allowed(j public.jobs) returns boolean
language sql stable security invoker set search_path='' as $$
 select j.type='audit.score' and j.status='failed' and j.attempts between 1 and j.max_attempts-1
   and j.locked_at is null and j.locked_by is null and j.finished_at is null
   and j.run_after>statement_timestamp() and exists(
    select from public.website_audit_runs r
    where r.workspace_id=j.workspace_id and r.status in ('completed','blocked')
     and r.id::text=j.payload->>'auditRunId' and r.prospect_id::text=j.payload->>'prospectId'
     and j.idempotency_key='audit.score:'||r.id::text||':audit-score/v2'
     and not exists(select from public.website_audit_scores s where s.workspace_id=r.workspace_id
       and s.audit_run_id=r.id and s.scoring_version='audit-score/v2'));
$$;
revoke all on function public.score_retry_allowed(public.jobs) from public,anon,authenticated;
grant execute on function public.score_retry_allowed(public.jobs) to service_role;

create or replace function public.release_score_retry(p_workspace_id uuid,p_owner_id uuid,p_job uuid,p_attempt integer,p_due timestamptz)
returns text language plpgsql security invoker set search_path='' as $$
declare j public.jobs;
begin
 perform pg_advisory_xact_lock(hashtextextended('qualification:'||p_workspace_id::text,0));
 select * into j from public.jobs where workspace_id=p_workspace_id and id=p_job and type='audit.score' for update;
 if not found or not exists(select from public.workspace_users u join public.workspaces w on w.id=u.workspace_id
   where w.id=p_workspace_id and w.slug like 'sandbox-%' and w.send_mode='disabled'
     and u.user_id=p_owner_id and u.role='owner' and u.status='active')
   or public.sales_inbox_held(p_workspace_id)
   or (select kind='pause' from public.owner_actions where workspace_id=p_workspace_id
     and kind in ('pause','resume') order by seq desc limit 1)
   or j.attempts is distinct from p_attempt or j.run_after is distinct from p_due
   or j.run_after<=clock_timestamp() or public.score_retry_allowed(j) is not true
   then return 'blocked'; end if;
 update public.jobs set run_after=clock_timestamp() where workspace_id=p_workspace_id and id=j.id;
 insert into public.activity_events(workspace_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
 values(p_workspace_id,(j.payload->>'prospectId')::uuid,'sandbox.score.retry','user',p_owner_id,
   'Owner made a local score retry due.',jsonb_build_object('jobId',j.id,'attempt',j.attempts,'previousDue',p_due));
 return 'saved';
end $$;
revoke all on function public.release_score_retry(uuid,uuid,uuid,integer,timestamptz) from public,anon,authenticated;
grant execute on function public.release_score_retry(uuid,uuid,uuid,integer,timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Health stays readable when sales cards exceed their limit. No error strings,
-- raw type names, payloads, cursor data, customer names or traces leave SQL.
create or replace function public.owner_health(p_workspace_id uuid,p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 with jobs as materialized (
   select case when j.type in ('discovery.run','candidate.resolve','audit.run','audit.performance','audit.score','sandbox.simulate')
     then j.type else 'other' end as flow, j.id,j.status,j.attempts,j.run_after,j.updated_at,
     j.status='running' and (j.locked_at is null or j.locked_at<statement_timestamp()-interval '10 minutes') as stale,
     case when j.status='completed' and j.finished_at>=j.created_at
       then extract(epoch from j.finished_at-j.created_at) end as elapsed
    from public.jobs j where j.workspace_id=p_workspace_id
 ), totals as (
   select flow,count(*) filter(where status='queued') as queued,count(*) filter(where status='running') as running,
    count(*) filter(where status='completed') as completed,count(*) filter(where status='failed') as failed,
    count(*) filter(where status='dead_letter') as dead,count(*) filter(where stale) as stale,
    round(avg(elapsed),2) as seconds,max(updated_at) as latest
    from jobs group by flow
 ), exceptions as (
    select flow,id,status,attempts,updated_at as touched,stale from jobs
      where status in ('failed','dead_letter') or stale
      order by updated_at desc,id limit 12
 )
 select jsonb_build_object('workspace',p_workspace_id,'asOf',statement_timestamp(),
  'held',public.sales_inbox_held(p_workspace_id),
  'paused',coalesce((select kind='pause' from public.owner_actions where workspace_id=p_workspace_id
    and kind in ('pause','resume') order by seq desc limit 1),false),
  'touches',(select count(*) from public.sandbox_mail_events where workspace_id=p_workspace_id
    and kind in ('first','follow') and created_at>=date_trunc('day',statement_timestamp(),'UTC')),
  'flows',coalesce((select jsonb_agg(t order by flow) from totals t),'[]'),
  'issues',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object('retryAt',
    case when public.score_retry_allowed(j) then j.run_after end) order by e.touched desc,e.id)
    from exceptions e join public.jobs j on j.workspace_id=p_workspace_id and j.id=e.id),'[]'))
 where exists(select from public.workspace_users u join public.workspaces w on w.id=u.workspace_id
   where w.id=p_workspace_id and w.slug like 'sandbox-%' and w.send_mode='disabled'
    and u.user_id=p_owner_id and u.role='owner' and u.status='active');
$$;
revoke all on function public.owner_health(uuid,uuid) from public,anon,authenticated;
grant execute on function public.owner_health(uuid,uuid) to service_role;

-- ---------------------------------------------------------------------------
-- One statement snapshot for both lifetime figures and rolling first-touch
-- cohorts. Reuse the board's qualification checks and the existing segments.
create or replace function public.owner_operations(p_workspace_id uuid,p_owner_id uuid,p_freshness_days integer)
returns jsonb language sql stable security invoker set search_path='' as $$
 with board as materialized (
   select public.sandbox_sales_board(p_workspace_id,p_owner_id,p_freshness_days) as b
 ), firsts as (
   select prospect_id,min(created_at) as started from public.sandbox_mail_events
    where workspace_id=p_workspace_id and kind='first' group by prospect_id
 ), prospects as (
   select f.started,
    exists(select from public.sandbox_mail_events e where e.workspace_id=p_workspace_id and e.prospect_id=f.prospect_id
      and e.kind='reply' and e.intent not in ('system','bounce')) as replied,
    exists(select from public.sandbox_meetings m where m.workspace_id=p_workspace_id and m.prospect_id=f.prospect_id) as booked,
    (exists(select from public.sandbox_call_results r where r.workspace_id=p_workspace_id and r.prospect_id=f.prospect_id and r.outcome='won')
      or exists(select from public.owner_actions a where a.workspace_id=p_workspace_id and a.prospect_id=f.prospect_id and a.kind='won')) as won
    from firsts f
 ), cohorts as (
   select days,count(started) as sent,count(*) filter(where replied) as replies,
    count(*) filter(where booked) as meetings,count(*) filter(where won) as won
   from (values (7),(30)) as periods(days) left join prospects
    on started between statement_timestamp()-days*interval '24 hours' and statement_timestamp() group by days
 ), plans as (
   select a.id,a.draft_id,a.due_at from public.owner_actions a where a.workspace_id=p_workspace_id and a.kind='plan'
     and not public.sales_inbox_held(p_workspace_id)
     and not exists(select from public.sandbox_mail_events e where e.workspace_id=a.workspace_id and e.prospect_id=a.prospect_id
       and (e.kind in ('stop','follow','review') or (e.kind='reply' and e.intent<>'system')))
   order by a.due_at,a.id limit 101
 )
 select jsonb_build_object('board',b,'summary',public.owner_metrics(p_workspace_id,p_owner_id)-'jobs',
  'cohorts',(select jsonb_agg(c order by days) from cohorts c),
  'plans',coalesce((select jsonb_agg(p order by due_at,id) from plans p),'[]'),
  'answers',(select count(*) from public.owner_actions where workspace_id=p_workspace_id and kind='answer'),
  'edits',(select count(*) from public.owner_actions where workspace_id=p_workspace_id and kind='answer'
    and details->>'body' is distinct from details->>'original'))
 from board where b is not null;
$$;
revoke all on function public.owner_operations(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.owner_operations(uuid,uuid,integer) to service_role;
