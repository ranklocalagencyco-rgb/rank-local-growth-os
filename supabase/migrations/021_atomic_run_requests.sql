-- 021_atomic_run_requests.sql | One transaction per owner discovery or website audit request.
-- ---- Stop on legacy damage. Never backfill, cancel or choose a winning job here.
do $$
begin
  if exists (
    select 1 from public.campaign_runs where run_type='discovery' and status in ('queued','running')
    group by workspace_id,campaign_id having count(*)>1
  ) then raise exception 'Review duplicate active discovery runs before applying 021'; end if;

  if exists (
    with requests as (
      select workspace_id, id, job_id, requested_by, status, campaign_id as target,
        'discovery.run' as kind, 'campaign.run_requested' as event_name,
        'campaignRunId' as run_field, 'campaignId' as target_field
      from public.campaign_runs where run_type='discovery'
      union all
      select workspace_id, id, job_id, requested_by, status, prospect_id,
        'audit.run','audit.requested','auditRunId','prospectId' from public.website_audit_runs
    )
    select 1 from requests r
    full join (select * from public.jobs where type in ('audit.run','discovery.run')) j
      on j.workspace_id=r.workspace_id and j.id=r.job_id and j.type=r.kind
    where (r.status in ('queued','running') or r.requested_by is not null or j.status in ('queued','running','failed'))
      and (r.id is null or j.id is null or j.idempotency_key<>r.kind||':'||r.id
        or j.payload->>r.run_field is distinct from r.id::text
        or j.payload->>r.target_field is distinct from r.target::text
        or not exists (select from public.activity_events a where a.workspace_id=r.workspace_id
          and a.event_type=r.event_name and a.metadata->>r.run_field=r.id::text and a.metadata->>'jobId'=j.id::text
          and (case when r.kind='audit.run' then a.prospect_id else a.campaign_id end)=r.target)
        or not exists (select from public.domain_events d where d.workspace_id=r.workspace_id
          and d.event_type=r.event_name and d.idempotency_key=r.event_name||':'||r.id
          and d.aggregate_id=case when r.kind='audit.run' then r.id else r.target end
          and d.payload->>'jobId'=j.id::text))
  ) then raise exception 'Review incomplete run, job or request event links before applying 021'; end if;
end $$;

create unique index if not exists campaign_runs_active_discovery_idx
  on public.campaign_runs(workspace_id,campaign_id)
  where run_type='discovery' and status in ('queued','running');

-- ---- One target lock, then fresh eligibility and membership checks. The caller supplies
-- a stable, scoped run ID for this submission. A replay must match the whole receipt.
create or replace function public.enqueue_run_request(
  p_workspace_id uuid, p_owner_id uuid, p_kind text, p_target_id uuid, p_run_id uuid,
  p_activity_id uuid, p_trace_id uuid, p_details jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  discovery boolean := p_kind='discovery.run';
  event_name text;
  event_key text;
  job_payload jsonb;
  activity_data jsonb;
  domain_data jsonb;
  summary_text text;
  units integer;
  retry_id uuid;
  prior public.website_audit_runs%rowtype;
  queued public.jobs%rowtype;
  replay boolean;
  linked uuid;
begin
  if discovery then
    units := (p_details->>'units')::integer;
    perform 1 from public.campaigns c where c.workspace_id=p_workspace_id and c.id=p_target_id
      and to_jsonb(c.target_categories)=p_details->'categories'
      and to_jsonb(c.target_locations)=p_details->'locations' and units>0 for update;
    if not found then raise exception 'Campaign changed' using errcode='P2101'; end if;
    event_name := 'campaign.run_requested';
    job_payload := jsonb_build_object('campaignRunId',p_run_id,'campaignId',p_target_id);
    summary_text := format('Discovery run requested (%s search unit%s).', units, case when units=1 then '' else 's' end);
    select job_id into linked from public.campaign_runs where workspace_id=p_workspace_id
      and campaign_id=p_target_id and id=p_run_id and requested_by=p_owner_id and run_type='discovery';
    replay := found;
  elsif p_kind='audit.run' then
    retry_id := (p_details->>'retryOf')::uuid;
    perform 1 from public.prospects p where p.workspace_id=p_workspace_id and p.id=p_target_id
      and p.website_state='verified_website' and p.website_url=p_details->>'websiteUrl' and p.website_url<>''
      and p.canonical_domain is not distinct from (p_details->>'sourceDomain')
      and length(p_details->>'domain')>0 for update;
    if not found then raise exception 'Prospect changed' using errcode='P2101'; end if;
    event_name := 'audit.requested';
    job_payload := jsonb_build_object('auditRunId',p_run_id,'prospectId',p_target_id);
    summary_text := format('Website audit requested for %s.',p_details->>'domain');
    select job_id into linked from public.website_audit_runs where workspace_id=p_workspace_id
      and prospect_id=p_target_id and id=p_run_id and requested_by=p_owner_id
      and website_url=p_details->>'websiteUrl' and canonical_domain=p_details->>'domain';
    replay := found;
  else
    raise exception 'Unknown job type';
  end if;
  if not exists (select from public.workspace_users where workspace_id=p_workspace_id
    and user_id=p_owner_id and role='owner' and status='active') then
    raise exception 'Owner required' using errcode='42501';
  end if;

  if not replay then
    if discovery then
      if exists (select from public.campaign_runs where workspace_id=p_workspace_id
        and campaign_id=p_target_id and status in ('queued','running')) then
        raise exception 'Discovery active' using errcode='P2102';
      end if;
      insert into public.campaign_runs(id,workspace_id,campaign_id,requested_by,search_units_total)
        values(p_run_id,p_workspace_id,p_target_id,p_owner_id,units) returning job_id into strict linked;
    else
      if retry_id is not null then
        select * into prior from public.website_audit_runs where workspace_id=p_workspace_id
          and prospect_id=p_target_id order by created_at desc,id desc limit 1 for update;
        if prior.id is distinct from retry_id then raise exception 'Stale retry' using errcode='P2103'; end if;
        if prior.status<>'failed' then
          perform 1 from public.jobs where workspace_id=p_workspace_id and id=prior.job_id
            and type='audit.run' and status='dead_letter' and idempotency_key='audit.run:'||retry_id
            and payload=jsonb_build_object('auditRunId',retry_id,'prospectId',p_target_id) for update;
          if not found or prior.status not in ('queued','running') then
            raise exception 'Retry ineligible' using errcode='P2104';
          end if;
          update public.website_audit_runs set status='failed',failed_at=now(),error_summary='Audit attempts exhausted.'
            where workspace_id=p_workspace_id and id=prior.id and prospect_id=p_target_id;
        end if;
      end if;
      if exists (select from public.website_audit_runs where workspace_id=p_workspace_id
        and prospect_id=p_target_id and status in ('queued','running')) then
        raise exception 'Audit active' using errcode='P2102';
      end if;
      insert into public.website_audit_runs(id,workspace_id,prospect_id,requested_by,website_url,canonical_domain,crawler_version,rules_version)
        values(p_run_id,p_workspace_id,p_target_id,p_owner_id,p_details->>'websiteUrl',p_details->>'domain',
          p_details->>'crawlerVersion',p_details->>'rulesVersion') returning job_id into strict linked;
    end if;

    insert into public.jobs(workspace_id,type,idempotency_key,payload,max_attempts,trace_id)
      values(p_workspace_id,p_kind,p_kind||':'||p_run_id,job_payload,case when discovery then 5 else 4 end,p_trace_id)
      returning * into strict queued;
    if discovery then
      update public.campaign_runs set job_id=queued.id where workspace_id=p_workspace_id and campaign_id=p_target_id
        and id=p_run_id returning job_id into strict linked;
    else
      update public.website_audit_runs set job_id=queued.id where workspace_id=p_workspace_id and prospect_id=p_target_id
        and id=p_run_id returning job_id into strict linked;
    end if;
  else
    select * into strict queued from public.jobs where workspace_id=p_workspace_id and id=linked
      and type=p_kind and idempotency_key=p_kind||':'||p_run_id and payload=job_payload;
  end if;
  if linked is distinct from queued.id then raise exception 'Missing job link'; end if;
  event_key := event_name||':'||p_run_id;
  activity_data := jsonb_build_object(case when discovery then 'campaignRunId' else 'auditRunId' end,p_run_id,'jobId',linked);
  domain_data := case when discovery then activity_data else
    jsonb_build_object('prospectId',p_target_id,'jobId',linked,'websiteUrl',p_details->>'websiteUrl') end;
  if not replay then
    insert into public.activity_events(id,workspace_id,campaign_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
      values(p_activity_id,p_workspace_id,case when discovery then p_target_id end,case when not discovery then p_target_id end,
        event_name,'user',p_owner_id,summary_text,activity_data);
    insert into public.domain_events(workspace_id,aggregate_type,aggregate_id,event_type,idempotency_key,payload)
      values(p_workspace_id,case when discovery then 'campaign' else 'website_audit_run' end,
        case when discovery then p_target_id else p_run_id end,event_name,event_key,domain_data);
  end if;
  if not exists (select from public.activity_events where id=p_activity_id and workspace_id=p_workspace_id
      and actor_type='user' and actor_id=p_owner_id and event_type=event_name and metadata=activity_data
      and campaign_id is not distinct from (case when discovery then p_target_id end)
      and prospect_id is not distinct from (case when not discovery then p_target_id end))
    or not exists (select from public.domain_events where workspace_id=p_workspace_id and idempotency_key=event_key
      and event_type=event_name and payload=domain_data
      and aggregate_type=case when discovery then 'campaign' else 'website_audit_run' end
      and aggregate_id=case when discovery then p_target_id else p_run_id end) then
    raise exception 'Incomplete request events';
  end if;
  -- An audit retry can wait on the old run or job after the first owner check.
  -- Recheck after all waits so a committed revocation aborts the entire request.
  if not exists (select from public.workspace_users where workspace_id=p_workspace_id
    and user_id=p_owner_id and role='owner' and status='active') then
    raise exception 'Owner revoked' using errcode='42501';
  end if;
  return jsonb_build_object('job',to_jsonb(queued),'deduplicated',replay);
end $$;

revoke all on function public.enqueue_run_request(uuid,uuid,text,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.enqueue_run_request(uuid,uuid,text,uuid,uuid,uuid,uuid,jsonb) to service_role;
