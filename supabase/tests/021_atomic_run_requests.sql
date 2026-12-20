-- 021_atomic_run_requests.sql | Rollback-only, disposable PostgreSQL.
begin;
create function pg_temp.reject_request_event() returns trigger language plpgsql as $$
begin
  if current_setting('test.reject',true)=tg_table_name then
    raise exception 'forced write failure' using errcode='P2199';
  end if;
  if current_setting('test.reject',true)='revoke' and tg_table_name='domain_events' then
    update public.workspace_users set status='disabled' where workspace_id=new.workspace_id;
  end if;
  return new;
end $$;
create trigger refuse_activity before insert on public.activity_events for each row execute function pg_temp.reject_request_event();
create trigger refuse_domain before insert on public.domain_events for each row execute function pg_temp.reject_request_event();

do $$
declare
  w uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid();
  c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); target uuid; r uuid; a uuid; j uuid;
  kind text; fault text; details jsonb; result jsonb; total int;
  fn text:='public.enqueue_run_request(uuid,uuid,text,uuid,uuid,uuid,uuid,jsonb)';
begin
  if has_function_privilege('anon',fn,'execute') or has_function_privilege('authenticated',fn,'execute')
    or not has_function_privilege('service_role',fn,'execute') then raise exception 'RPC grants'; end if;
  insert into public.workspaces(id,name,slug) values(w,'Fixture',w::text);
  insert into public.workspace_users(workspace_id,user_id,role) values(w,u,'owner'),(w,other_id,'analyst');
  insert into public.campaigns(id,workspace_id,name,target_categories,target_locations) values(c,w,'Test','{trade}','{town}');
  insert into public.prospects(id,workspace_id,display_name,normalized_name,website_state,website_url)
    values(p,w,'Test','test','verified_website','https://test.invalid/');
  foreach kind in array array['discovery.run','audit.run'] loop
    r:=gen_random_uuid(); a:=gen_random_uuid();
    target:=case when kind='discovery.run' then c else p end;
    details:=case when kind='discovery.run' then '{"units":1,"categories":["trade"],"locations":["town"]}'::jsonb
      else '{"websiteUrl":"https://test.invalid/","domain":"test.invalid","crawlerVersion":"test","rulesVersion":"test"}'::jsonb end;
    begin
      perform public.enqueue_run_request(w,other_id,kind,target,r,a,gen_random_uuid(),details);
      raise exception 'Analyst allowed';
    exception when insufficient_privilege then null; end;
    begin
      perform public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),'{}');
      raise exception 'Stale eligibility allowed';
    exception when sqlstate 'P2101' then null; end;
    foreach fault in array array['activity_events','domain_events'] loop
      perform set_config('test.reject',fault,true);
      begin
        perform public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),details);
        raise exception 'Write failure ignored';
      exception when sqlstate 'P2199' then null; end;
      if exists(select from public.campaign_runs where id=r) or exists(select from public.website_audit_runs where id=r)
        or exists(select from public.jobs where workspace_id=w and type=kind)
        or exists(select from public.activity_events where id=a)
        or exists(select from public.domain_events where workspace_id=w and idempotency_key like '%:'||r)
        then raise exception 'Partial write'; end if;
    end loop;
    perform set_config('test.reject','revoke',true);
    begin
      perform public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),details);
      raise exception 'Mid-request owner revocation ignored';
    exception when insufficient_privilege then
      if sqlerrm<>'Owner revoked' then raise; end if;
    end;
    perform set_config('test.reject','',true);
    result:=public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),details);
    j:=(result->'job'->>'id')::uuid;
    if j is null or result->>'deduplicated'<>'false' or not exists(select from public.jobs where id=j and workspace_id=w
      and idempotency_key=kind||':'||r and type=kind and max_attempts=case when kind='discovery.run' then 5 else 4 end)
      or not exists(select from public.activity_events where id=a and actor_id=u and workspace_id=w and metadata->>'jobId'=j::text)
      or not exists(select from public.domain_events where workspace_id=w and payload->>'jobId'=j::text)
      then raise exception 'Bad receipt'; end if;
    begin
      perform public.enqueue_run_request(w,u,kind,target,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),details);
      raise exception 'Second active request allowed';
    exception when sqlstate 'P2102' then null; end;
    begin
      delete from public.activity_events where id=a;
      perform public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),details);
      raise exception 'Incomplete replay allowed' using errcode='P2198';
    exception when raise_exception then
      if sqlerrm<>'Incomplete request events' then raise; end if;
    end;
    if kind='discovery.run' then
      begin
        insert into public.campaign_runs(workspace_id,campaign_id) values(w,c);
        raise exception 'Missing discovery uniqueness';
      exception when unique_violation then null; end;
      update public.campaign_runs set status='completed' where id=r and job_id=j;
      if not found then raise exception 'Missing link'; end if;
      update public.jobs set status='completed' where id=j;
    else
      begin
        perform public.enqueue_run_request(w,u,kind,p,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
          details||jsonb_build_object('retryOf',gen_random_uuid()));
        raise exception 'Stale retry allowed';
      exception when sqlstate 'P2103' then null; end;
      details:=details||jsonb_build_object('retryOf',r);
      begin
        perform public.enqueue_run_request(w,u,kind,p,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),details);
        raise exception 'Retry of live job';
      exception when sqlstate 'P2104' then null; end;
      update public.jobs set status='dead_letter' where id=j;
      perform set_config('test.reject','domain_events',true);
      begin
        perform public.enqueue_run_request(w,u,kind,p,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),details);
        raise exception 'Failed replacement accepted';
      exception when sqlstate 'P2199' then null; end;
      if not exists(select from public.website_audit_runs where id=r and status='queued' and job_id=j)
        then raise exception 'Parent changed after rollback'; end if;
      perform set_config('test.reject','',true);
      perform public.enqueue_run_request(w,u,kind,p,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),details);
      if not exists(select from public.website_audit_runs where id=r and status='failed')
        then raise exception 'Parent still active'; end if;
    end if;
    select count(*) into total from public.jobs where workspace_id=w;
    result:=public.enqueue_run_request(w,u,kind,target,r,a,gen_random_uuid(),details);
    if result->>'deduplicated' is distinct from 'true' or result->'job'->>'id' is distinct from j::text
      or total<>(select count(*) from public.jobs where workspace_id=w) then raise exception 'Late replay duplicated work'; end if;
    if kind='discovery.run' then
      perform public.enqueue_run_request(w,u,kind,c,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),details);
    end if;
  end loop;
end $$;
rollback;
