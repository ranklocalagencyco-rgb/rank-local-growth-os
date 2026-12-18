-- 012_qualification_ranking.sql
-- Owner-recorded business evidence and private, reproducible opportunity scores.
-- No outbound permissions, provider jobs, schedules or automatic pipeline changes.

-- ---------------------------------------------------------------------------
-- Evidence and scores. Composite keys exclude foreign workspace / prospect links.
-- ---------------------------------------------------------------------------
create unique index if not exists verifications_qualification_idx
  on public.prospect_website_verifications (workspace_id, prospect_id, id);
create unique index if not exists audit_scores_qualification_idx
  on public.website_audit_scores (workspace_id, prospect_id, audit_run_id, id);

create table if not exists public.prospect_qualifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  verified_by uuid not null,
  entity_type text not null default 'unknown' check (entity_type in ('limited_company','llp','scottish_partnership','sole_trader','unincorporated_partnership','public_body','unknown')),
  trading_status text not null default 'unknown' check (trading_status in ('active','inactive','unknown')),
  client_status text not null default 'unknown' check (client_status in ('prospect','active_client','unknown')),
  service_fit text not null default 'unknown' check (service_fit in ('website','local_seo','none','unknown')),
  territory_fit text not null default 'unknown' check (territory_fit in ('inside','outside','unknown')),
  contact_route text not null default 'unknown' check (contact_route in ('phone','email','both','none','unknown')),
  source_type text not null default 'operator' check (source_type in ('operator','companies_house')),
  source_reference text not null check (source_reference ~ '^[A-Za-z0-9][A-Za-z0-9 ._-]{2,79}$'),
  observed_on date not null,
  identity_signature text not null check (identity_signature ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  unique (workspace_id,prospect_id,id),
  foreign key (workspace_id,prospect_id) references public.prospects(workspace_id,id) on delete cascade,
  foreign key (workspace_id,verified_by) references public.workspace_users(workspace_id,user_id)
);

alter table public.prospect_qualifications add column if not exists established_trading text not null default 'unknown'
  check (established_trading in ('yes','no','unknown'));

create table if not exists public.opportunity_scores (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  qualification_id uuid not null,
  verification_id uuid not null,
  audit_run_id uuid,
  audit_score_id uuid,
  score_version text not null,
  input_revision text not null check (input_revision ~ '^[a-f0-9]{64}$'),
  freshness_days integer not null check (freshness_days between 1 and 365),
  total_score integer not null check (total_score between 0 and 100),
  commercial_strength integer not null check (commercial_strength between 0 and 25),
  digital_gap integer not null check (digital_gap between 0 and 35),
  reachability integer not null check (reachability between 0 and 15),
  service_fit integer not null check (service_fit between 0 and 15),
  timing integer not null check (timing between 0 and 10),
  explanation_json jsonb not null default '{}'::jsonb,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  check (total_score = commercial_strength + digital_gap + reachability + service_fit + timing),
  check ((audit_run_id is null) = (audit_score_id is null)),
  check (jsonb_typeof(explanation_json->'contributions') = 'array' and
         coalesce(jsonb_array_length(explanation_json->'contributions'), 0) = 5),
  unique (workspace_id,prospect_id,score_version,input_revision,freshness_days,timing),
  foreign key (workspace_id,created_by) references public.workspace_users(workspace_id,user_id),
  foreign key (workspace_id,prospect_id,qualification_id) references public.prospect_qualifications(workspace_id,prospect_id,id) on delete cascade,
  foreign key (workspace_id,prospect_id,verification_id) references public.prospect_website_verifications(workspace_id,prospect_id,id) on delete cascade,
  foreign key (workspace_id,prospect_id,audit_run_id,audit_score_id)
    references public.website_audit_scores(workspace_id,prospect_id,audit_run_id,id) on delete cascade
);

create index if not exists prospect_qualifications_latest_idx on public.prospect_qualifications (workspace_id,prospect_id,created_at desc,id desc);
create index if not exists opportunity_scores_latest_idx on public.opportunity_scores (workspace_id,prospect_id,created_at desc,id desc);
alter table public.prospect_qualifications enable row level security;
alter table public.opportunity_scores enable row level security;
drop policy if exists prospect_qualifications_workspace_access on public.prospect_qualifications;
create policy prospect_qualifications_workspace_access on public.prospect_qualifications for all
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
drop policy if exists opportunity_scores_workspace_access on public.opportunity_scores;
create policy opportunity_scores_workspace_access on public.opportunity_scores for all
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.prospect_qualifications, public.opportunity_scores from public, anon, authenticated, service_role;
grant select,insert on public.prospect_qualifications, public.opportunity_scores to service_role;

-- ---------------------------------------------------------------------------
-- Identity matching. The first three entries mirror existing suppression hashes.
-- Extra hashes retain domain aliases, company number and durable provider references.
-- Neither these keys nor the signature appear in the operator interface.
-- ---------------------------------------------------------------------------
alter table public.suppressions add column if not exists identity_keys text[] not null default '{}';

create or replace function public.qualification_hash(value text)
returns text language sql immutable strict security invoker set search_path = '' as $$
  select encode(sha256(convert_to(value, 'UTF8')), 'hex')
$$;

create or replace function public.qualification_domain(value text)
returns text language sql immutable strict security invoker set search_path = '' as $$
  select nullif(rtrim(regexp_replace(split_part(split_part(split_part(split_part(
    regexp_replace(lower(btrim(value)), '^https?://', ''), '/', 1), ':', 1), '?', 1), '#', 1), '^www[0-9]*\.', ''), '.'), '')
$$;

create or replace function public.qualification_phone(value text, country text)
returns text language sql immutable strict security invoker set search_path = '' as $$
  with digits as (select regexp_replace(value, '[^0-9]', '', 'g') as n),
  normal as (
    select case
      when btrim(value) like '+%' then regexp_replace(n, '^440', '44')
      when n like '00%' then regexp_replace(substr(n,3), '^440', '44')
      when upper(country) = 'GB' and n like '0%' then '44' || substr(n,2)
      when upper(country) = 'GB' and n not like '44%' then '44' || n
      else n end as n from digits
  )
  select case when length(n) between 8 and 15 then '+' || n end from normal
$$;

create or replace function public.qualification_keys(p public.prospects)
returns text[] language sql stable security invoker set search_path = '' as $$
  select array[
    public.qualification_hash(nullif(lower(btrim(p.primary_email)),'')),
    public.qualification_hash(public.qualification_phone(p.primary_phone,p.country_code)),
    public.qualification_hash(public.qualification_domain(coalesce(nullif(btrim(p.canonical_domain),''),p.website_url))),
    public.qualification_hash(public.qualification_domain(p.website_url)),
    public.qualification_hash('company:' || nullif(upper(regexp_replace(p.company_number,'[[:space:]]','','g')),''))
  ] || array(
    select public.qualification_hash('source:' || s.provider || ':' || s.external_id)
    from public.prospect_source_refs s where s.workspace_id = p.workspace_id and s.prospect_id = p.id order by s.id
  )
$$;

create or replace function public.qualification_identity(p public.prospects)
returns text language sql stable security invoker set search_path = '' as $$
  select public.qualification_hash(jsonb_build_array(
    p.workspace_id, p.id, p.display_name, p.entity_type, p.country_code, p.city, p.region, p.postcode,
    p.website_state, p.website_url, p.canonical_domain, p.primary_email, p.primary_phone, p.company_number
  )::text)
$$;

-- ---------------------------------------------------------------------------
-- One consistent snapshot. Match against the entire workspace BEFORE applying
-- the keyset page size. Return only facts used in review, never the match keys.
-- ---------------------------------------------------------------------------
create or replace function public.qualification_snapshot(
  p_workspace_id uuid, p_prospect_id uuid default null, p_after uuid default null,
  p_freshness_days integer default 90, p_score_version text default 'opportunity-score/v1'
)
returns table (snapshot jsonb)
language sql stable security invoker set search_path = '' as $$
  with identities as materialized (
    select p.id, p.status, array_remove(public.qualification_keys(p),null) as keys
    from public.prospects p where p.workspace_id = p_workspace_id
  ), flags as materialized (
    select s.prospect_id, s.scope, lower(s.domain_hash) as domain_hash, array_remove(array[lower(s.email_hash),lower(s.phone_hash),lower(s.domain_hash)] || s.identity_keys || i.keys,null) as keys
    from public.suppressions s left join identities i on i.id = s.prospect_id where s.workspace_id = p_workspace_id
  ), subjects as (
    select p.* from public.prospects p
    where p.workspace_id = p_workspace_id and (p_prospect_id is null or p.id = p_prospect_id)
      and (p_after is null or p.id > p_after)
    order by p.id limit 100
  ), facts as (
    select p.id, jsonb_build_object(
      'id',p.id,'workspace_id',p.workspace_id,'display_name',p.display_name,'city',p.city,'region',p.region,'postcode',p.postcode,
      'country_code',p.country_code,'website_state',p.website_state,'website_url',p.website_url,'canonical_domain',p.canonical_domain,
      'website_verified_at',p.website_verified_at,'entity_type',p.entity_type,'company_number',p.company_number,
      'status',p.status,'pipeline_stage',p.pipeline_stage,
      'has_phone',public.qualification_phone(p.primary_phone,p.country_code) is not null,
      'has_email',coalesce(btrim(p.primary_email) ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$', false),
      'identified',cardinality(i.keys) > 0,
      'identity_current',coalesce(q.identity_signature = public.qualification_identity(p::public.prospects),false),
      'duplicate',exists(select from identities d where d.id <> p.id and d.keys && i.keys),
      'suppressed',p.status = 'suppressed' or exists(select from flags f where f.prospect_id = p.id or f.keys && i.keys
              or (f.scope = 'domain' and f.domain_hash = public.qualification_hash(public.qualification_domain(split_part(p.primary_email,'@',2)))))
         or exists(select from identities s where s.status = 'suppressed' and s.keys && i.keys),
      'verification',to_jsonb(v), 'audit',to_jsonb(a), 'quality',to_jsonb(s),
      'review',to_jsonb(q) - 'identity_signature' - 'verified_by' - 'workspace_id' - 'prospect_id'
    ) as data, public.qualification_identity(p::public.prospects) as signature
    from subjects p join identities i on i.id = p.id
    left join lateral (
      select * from public.prospect_qualifications r where r.workspace_id = p_workspace_id and r.prospect_id = p.id
      order by r.created_at desc,r.id desc limit 1
    ) q on true
    left join lateral (
      select v.id,v.state,v.website_url,v.canonical_domain,v.verifier_version,v.verified_at
      from public.prospect_website_verifications v
      where v.workspace_id = p_workspace_id and v.prospect_id = p.id and v.is_current
      order by v.verified_at desc,v.id desc limit 1
    ) v on true
    left join lateral (
      select a.id,a.status,a.completed_at,a.website_url,a.canonical_domain,a.crawler_version,a.rules_version,
        a.pages_succeeded,a.pages_failed,a.site_summary_json->'crawlScope' as scope,
        coalesce(a.site_summary_json->'challengePages', '[]'::jsonb) <> '[]'::jsonb as challenged
      from public.website_audit_runs a where a.workspace_id = p_workspace_id and a.prospect_id = p.id
      order by a.created_at desc,a.id desc limit 1
    ) a on true
    left join lateral (
      select s.id,s.scoring_version,s.overall_score,s.score_status,s.evidence_coverage,s.calculated_at
      from public.website_audit_scores s
      where s.workspace_id = p_workspace_id and s.prospect_id = p.id and s.audit_run_id = a.id
      order by s.calculated_at desc,s.id desc limit 1
    ) s on true
  ), revisions as (
    select id,data,public.qualification_hash(data::text || signature) as revision from facts
  )
  select r.data || jsonb_build_object('revision',r.revision,'score',to_jsonb(o))
  from revisions r
  left join lateral (
    select o.id,o.total_score,o.score_version,o.freshness_days,o.explanation_json,o.created_at
    from public.opportunity_scores o where o.workspace_id = p_workspace_id and o.prospect_id = r.id and o.input_revision = r.revision
      and o.freshness_days = p_freshness_days and o.score_version = p_score_version
    order by o.created_at desc,o.id desc limit 1
  ) o on true order by r.id
$$;

-- ---------------------------------------------------------------------------
-- Serialize owner decisions within one workspace. Compare the full input set
-- under lock. Writes and their event are a single transaction. A score is never
-- permission to contact a prospect, nor an instruction to change a sales stage.
-- ---------------------------------------------------------------------------
create or replace function public.record_qualification(
  p_workspace_id uuid, p_prospect_id uuid, p_owner_id uuid, p_revision text,
  p_operation text, p_entry_id uuid, p_values jsonb
)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  person public.prospects;
  facts jsonb;
  keys text[];
  number_value text;
  entry uuid;
  event_name text;
  description text;
begin
  perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text, 0));
  perform 1 from public.workspace_users where workspace_id = p_workspace_id and user_id = p_owner_id
    and role = 'owner' and status = 'active';
  if not found then return 'unavailable'; end if;

  select * into person from public.prospects where workspace_id = p_workspace_id and id = p_prospect_id for update;
  if not found then return 'unavailable'; end if;
  select snapshot into facts from public.qualification_snapshot(p_workspace_id,p_prospect_id);
  if facts is null or (facts->>'revision') is distinct from p_revision then return 'stale'; end if;
  if (facts->>'suppressed')::boolean is not false then return 'suppressed'; end if;

  if p_operation = 'suppress' then
    if coalesce(p_values->>'reason','') not in ('opt_out','do_not_contact') then return 'invalid'; end if;
    keys := public.qualification_keys(person);
    insert into public.suppressions(id,workspace_id,prospect_id,scope,email_hash,phone_hash,domain_hash,identity_keys,reason,source,created_by)
    values(p_entry_id,p_workspace_id,p_prospect_id,'prospect',keys[1],keys[2],keys[3],array_remove(keys,null),p_values->>'reason','operator',p_owner_id)
    on conflict(id) do nothing returning id into entry;
    if entry is null then return 'unchanged'; end if;
    update public.prospects set status = 'suppressed', current_opportunity_score = null, current_score_version = null
      where workspace_id = p_workspace_id and id = p_prospect_id and status <> 'archived';
    event_name := 'prospect.suppressed';
    description := 'Suppression recorded for this prospect and its matching business identifiers.';
  elsif person.status = 'archived' or person.pipeline_stage = 'won' then
    return 'excluded';
  elsif p_operation = 'verify' then
    if (p_values->>'observedOn')::date > (statement_timestamp() at time zone 'UTC')::date then return 'invalid'; end if;
    number_value := nullif(p_values->>'companyNumber','');
    if number_value is not null and (number_value !~ '^([A-Z]{2}|[0-9]{2})[0-9]{6}$' or
      (person.company_number is not null and upper(btrim(person.company_number)) <> number_value)) then return 'invalid'; end if;
    update public.prospects set entity_type = p_values->>'entityType', company_number = coalesce(number_value,company_number),
      current_opportunity_score = null, current_score_version = null
      where workspace_id = p_workspace_id and id = p_prospect_id returning * into person;
    insert into public.prospect_qualifications(id,workspace_id,prospect_id,verified_by,entity_type,trading_status,established_trading,client_status,
      service_fit,territory_fit,contact_route,source_type,source_reference,observed_on,identity_signature)
    values(p_entry_id,p_workspace_id,p_prospect_id,p_owner_id,person.entity_type,p_values->>'tradingStatus',coalesce(p_values->>'establishedTrading','unknown'),p_values->>'clientStatus',
      p_values->>'serviceFit',p_values->>'territoryFit',p_values->>'contactRoute',p_values->>'sourceType',p_values->>'sourceReference',
      (p_values->>'observedOn')::date,public.qualification_identity(person))
    returning id into entry;
    event_name := 'prospect.verification_recorded';
    description := 'An owner recorded dated qualification evidence.';
  elsif p_operation = 'score' then
    if (facts->>'identity_current')::boolean is not true or (facts->>'duplicate')::boolean is not false
      or (facts->>'identified')::boolean is not true or person.entity_type not in ('limited_company','llp')
      or (facts #>> '{review,trading_status}') is distinct from 'active'
      or (facts #>> '{review,client_status}') is distinct from 'prospect'
      or (facts #>> '{review,source_type}') is distinct from 'operator'
      or (facts #>> '{review,territory_fit}') is distinct from 'inside'
      or coalesce(facts #>> '{review,service_fit}','') not in ('website','local_seo')
      or person.website_state not in ('verified_website','verified_no_website')
      or (facts #>> '{verification,state}') is distinct from person.website_state
      or (person.website_state = 'verified_website' and (
        (facts #>> '{audit,status}') is distinct from 'completed' or (facts #>> '{quality,score_status}') is distinct from 'complete'
        or (facts #>> '{audit,challenged}') is distinct from 'false'))
    then return 'excluded'; end if;
    insert into public.opportunity_scores(id,workspace_id,prospect_id,qualification_id,verification_id,audit_run_id,audit_score_id,
      score_version,input_revision,freshness_days,total_score,commercial_strength,digital_gap,reachability,service_fit,timing,explanation_json,created_by)
    values(p_entry_id,p_workspace_id,p_prospect_id,(facts #>> '{review,id}')::uuid,(facts #>> '{verification,id}')::uuid,
      case when person.website_state = 'verified_website' then (facts #>> '{audit,id}')::uuid end,
      case when person.website_state = 'verified_website' then (facts #>> '{quality,id}')::uuid end,
      p_values->>'version',p_revision,(p_values->>'freshnessDays')::integer,(p_values->>'total')::integer,
      (p_values #>> '{components,commercial_strength}')::integer,(p_values #>> '{components,digital_gap}')::integer,
      (p_values #>> '{components,reachability}')::integer,(p_values #>> '{components,service_fit}')::integer,
      (p_values #>> '{components,timing}')::integer,jsonb_build_object('contributions',p_values->'contributions'),p_owner_id)
    on conflict do nothing returning id into entry;
    if entry is null then return 'unchanged'; end if;
    event_name := 'prospect.opportunity_scored';
    description := 'Opportunity score recorded for internal review.';
  else
    return 'invalid';
  end if;
  insert into public.activity_events(id,workspace_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
    values(entry,p_workspace_id,p_prospect_id,event_name,'user',p_owner_id,description,jsonb_build_object('recordId',entry));
  return 'saved';
end
$$;

revoke all on function public.qualification_hash(text), public.qualification_domain(text), public.qualification_phone(text,text),
  public.qualification_keys(public.prospects),public.qualification_identity(public.prospects),
  public.qualification_snapshot(uuid,uuid,uuid,integer,text),public.record_qualification(uuid,uuid,uuid,text,text,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function public.qualification_hash(text), public.qualification_domain(text), public.qualification_phone(text,text),
  public.qualification_keys(public.prospects),public.qualification_identity(public.prospects),
  public.qualification_snapshot(uuid,uuid,uuid,integer,text),public.record_qualification(uuid,uuid,uuid,text,text,uuid,jsonb)
  to service_role;
