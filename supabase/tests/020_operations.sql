-- 020_operations.sql | Run against disposable PostgreSQL only.
begin;
do $$
declare
 w uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 p uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); j uuid:=gen_random_uuid(); ctl uuid;
 due timestamptz:=now()+interval '10 minutes'; h jsonb; fn text;
begin
 foreach fn in array array['public.owner_health(uuid,uuid)','public.owner_operations(uuid,uuid,integer)',
   'public.release_score_retry(uuid,uuid,uuid,integer,timestamptz)','public.score_retry_allowed(public.jobs)',
   'public.guard_recovery_hold()'] loop
   if has_function_privilege('anon',fn,'execute') or has_function_privilege('authenticated',fn,'execute')
     or not has_function_privilege('service_role',fn,'execute') then raise exception 'Function permissions %',fn; end if;
 end loop;
 insert into public.workspaces(id,slug,name) values(w,'sandbox-ops-a','Ops A'),(b,'sandbox-ops-b','Ops B');
 insert into public.workspace_users(workspace_id,user_id,role) values(w,u,'owner'),(w,a,'analyst'),(b,a,'owner');
 insert into public.prospects(id,workspace_id,display_name,normalized_name) values(p,w,'Example','example');
 insert into public.website_audit_runs(id,workspace_id,prospect_id,website_url,canonical_domain,status,crawler_version,rules_version,completed_at)
 values(r,w,p,'https://sample.invalid','sample.invalid','completed','test','test',now());
 insert into public.jobs(id,workspace_id,type,status,attempts,run_after,idempotency_key,payload,trace_id,last_error)
 values(j,w,'audit.score','failed',1,due,'audit.score:'||r::text||':audit-score/v2',
    jsonb_build_object('auditRunId',r,'prospectId',p),'private-trace','private-error');
 insert into public.jobs(workspace_id,type,status,idempotency_key,trace_id,locked_at) values
  (w,'private-type','dead_letter','one','private-trace',null),
  (w,'audit.run','running','two','private-trace',now()-interval '11 minutes'),
  (b,'discovery.run','failed','foreign','private-trace',null);
 if public.owner_health(w,a) is not null or public.owner_operations(w,a,90) is not null
    or public.owner_health(b,u) is not null or public.owner_operations(b,u,90) is not null
    or public.owner_operations(w,u,0) is not null then raise exception 'Scope'; end if;
 h:=public.owner_health(w,u);
 if h is null or jsonb_array_length(h->'issues')<>3 or h::text ~ 'private-|auditRunId|prospectId|discovery.run'
   or not (h->'flows' @> '[{"flow":"audit.run","stale":1},{"flow":"other","dead":1},{"flow":"audit.score","failed":1}]')
   or not (h->'issues' @> jsonb_build_array(jsonb_build_object('id',j,'retryAt',due)))
   then raise exception 'Projection'; end if;
 if public.owner_operations(w,u,90)#>>'{cohorts,0,sent}' is distinct from '0' then raise exception 'Empty cohort'; end if;
 if public.release_score_retry(w,a,j,1,due)<>'blocked' or public.release_score_retry(b,a,j,1,due)<>'blocked'
   or public.release_score_retry(w,u,j,2,due)<>'blocked' or public.release_score_retry(w,u,j,1,now())<>'blocked'
   then raise exception 'Stale or foreign retry'; end if;
 perform public.record_owner_action(w,u,90,'pause',null,'{}');
 select id into strict ctl from public.owner_actions where workspace_id=w and kind='pause';
 if public.release_score_retry(w,u,j,1,due)<>'blocked' then raise exception 'Paused retry'; end if;
 begin
  perform public.inbox_step(w,u,'open',null,'{"since":"1"}',null,null,null);
  if public.owner_health(w,u)->>'held' is distinct from 'true' then raise exception 'Missing hold'; end if;
  perform public.record_owner_action(w,u,90,'resume',ctl,'{}');
  raise exception 'Resume during recovery';
 exception when sqlstate 'P7014' then null; end;
 perform public.record_owner_action(w,u,90,'resume',ctl,'{}');
 begin
  perform public.inbox_step(w,u,'open',null,'{"since":"1"}',null,null,null);
  if public.release_score_retry(w,u,j,1,due)<>'blocked' then raise exception 'Held retry'; end if;
  raise sqlstate 'ZX001';
 exception when sqlstate 'ZX001' then null; end;
 update public.jobs set status='dead_letter' where id=j;
 if public.release_score_retry(w,u,j,1,due)<>'blocked' then raise exception 'Dead job'; end if;
 update public.jobs set status='failed',attempts=max_attempts where id=j;
 if public.release_score_retry(w,u,j,3,due)<>'blocked' then raise exception 'Exhausted job'; end if;
 update public.jobs set attempts=1,type='audit.performance' where id=j;
 if public.release_score_retry(w,u,j,1,due)<>'blocked' then raise exception 'External job'; end if;
 update public.jobs set type='audit.score' where id=j;
 if public.release_score_retry(w,u,j,1,due) is distinct from 'saved' then raise exception 'Release failed'; end if;
 if public.release_score_retry(w,u,j,1,due) is distinct from 'blocked' then raise exception 'Replay succeeded'; end if;
 if not exists(select from public.jobs where id=j and attempts=1 and status='failed' and run_after<=clock_timestamp())
   or (select count(*) from public.activity_events where workspace_id=w and actor_id=u and event_type='sandbox.score.retry')<>1
   then raise exception 'Expected one scheduling change'; end if;
 insert into public.jobs(workspace_id,type,status,idempotency_key,trace_id)
  select w,'audit.run','failed','bulk-'||n,'test' from generate_series(1,25) n;
 h:=public.owner_health(w,u);
 if jsonb_array_length(h->'issues')<>12 or not h->'flows' @> '[{"flow":"audit.run","failed":25}]'
   then raise exception 'Detail cap changed totals'; end if;
 update public.workspace_users set status='disabled' where workspace_id=w and user_id=u;
 if public.owner_health(w,u) is not null or public.owner_operations(w,u,90) is not null then raise exception 'Revoked'; end if;
end $$;
rollback;
