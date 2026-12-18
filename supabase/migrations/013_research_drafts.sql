-- 013_research_drafts.sql
-- Private first-touch research, plain text and one final owner review.
-- These append-only records grant no send permission and have no delivery fields.

-- ---------------------------------------------------------------------------
-- Link the exact scored evidence, workspace, actor and prospect.
-- ---------------------------------------------------------------------------
create unique index if not exists opportunity_scores_research_idx
  on public.opportunity_scores(workspace_id,prospect_id,id);

create table if not exists public.prospect_research_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  score_id uuid not null,
  input_revision text not null check (input_revision ~ '^[0-9a-f]{64}$'),
  input_hash text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  provider text not null check (provider = 'local'),
  model text not null check (model = 'mock-selector/v1'),
  research_version text not null,
  prompt_version text not null,
  research_json jsonb not null default '{}'::jsonb check (jsonb_typeof(research_json) = 'object'),
  subject text not null check (length(subject) between 1 and 120 and subject !~ '[[:cntrl:]<>]'),
  body_text text not null check (length(body_text) between 1 and 1000 and body_text !~ '[<>]'),
  claims_json jsonb not null default '[]'::jsonb check (jsonb_typeof(claims_json) = 'array' and jsonb_array_length(claims_json) between 1 and 6),
  validation_status text not null default 'pass' check (validation_status = 'pass'),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (workspace_id,prospect_id,id),
  unique (workspace_id,prospect_id,input_revision,research_version),
  foreign key (workspace_id,prospect_id,score_id) references public.opportunity_scores(workspace_id,prospect_id,id) on delete cascade,
  foreign key (workspace_id,created_by) references public.workspace_users(workspace_id,user_id)
);

create table if not exists public.prospect_draft_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prospect_id uuid not null,
  draft_id uuid not null,
  decision text not null check (decision in ('approved_internal','rejected')),
  reviewed_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (workspace_id,prospect_id),
  foreign key (workspace_id,prospect_id,draft_id) references public.prospect_research_drafts(workspace_id,prospect_id,id) on delete cascade,
  foreign key (workspace_id,reviewed_by) references public.workspace_users(workspace_id,user_id)
);

alter table public.prospect_research_drafts enable row level security;
alter table public.prospect_draft_reviews enable row level security;
drop policy if exists prospect_research_drafts_workspace_access on public.prospect_research_drafts;
create policy prospect_research_drafts_workspace_access on public.prospect_research_drafts for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
drop policy if exists prospect_draft_reviews_workspace_access on public.prospect_draft_reviews;
create policy prospect_draft_reviews_workspace_access on public.prospect_draft_reviews for all to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.prospect_research_drafts,public.prospect_draft_reviews from public,anon,authenticated,service_role;
grant select,insert on public.prospect_research_drafts,public.prospect_draft_reviews to service_role;

-- ---------------------------------------------------------------------------
-- Reuse the current qualification snapshot. Project one supported site finding.
-- Never pass page titles, raw URLs, provider text, or contacts to the selector.
-- ---------------------------------------------------------------------------
create or replace function public.research_snapshot(
  p_workspace_id uuid, p_prospect_id uuid, p_freshness_days integer, p_score_version text, p_research_version text
)
returns table (snapshot jsonb) language sql stable security invoker set search_path = '' as $$
  with current_input as (
    select q.snapshot as qualification, to_jsonb(f) as finding, run.site_summary_json->'pagesCrawled' as html_pages
    from public.qualification_snapshot(p_workspace_id,p_prospect_id,null,p_freshness_days,p_score_version) q
    left join public.website_audit_runs run on run.workspace_id=p_workspace_id and run.prospect_id=p_prospect_id
      and run.id=(q.snapshot #>> '{audit,id}')::uuid and q.snapshot->>'website_state'='verified_website'
    left join lateral (
      select a.id,a.code,a.rule_version,a.evidence_json->'pagesCrawled' as pages
      from public.website_audit_findings a
      where a.workspace_id = p_workspace_id and a.prospect_id = p_prospect_id
        and q.snapshot->>'website_state' = 'verified_website'
        and a.audit_run_id = (q.snapshot #>> '{audit,id}')::uuid and a.page_id is null and a.scope = 'site'
        and a.rule_version = q.snapshot #>> '{audit,rules_version}'
        and a.code in ('no_contact_page_detected','no_service_pages_detected','location_pages_missing','no_localbusiness_schema')
      order by case a.code when 'no_contact_page_detected' then 1 when 'no_service_pages_detected' then 2
        when 'location_pages_missing' then 3 else 4 end, a.id limit 1
    ) f on true
    where p_prospect_id is not null and q.snapshot->>'id' = p_prospect_id::text
  ), inputs as (
    select *,public.qualification_hash(jsonb_build_array(
      qualification->>'revision', qualification->'score',finding,html_pages,p_freshness_days,p_score_version,p_research_version
    )::text) as revision from current_input
  )
  select jsonb_build_object('qualification',i.qualification,'finding',i.finding,'html_pages',i.html_pages,'revision',i.revision,
    'draft',to_jsonb(d),'review',to_jsonb(r),
    'previous',exists(select 1 from public.prospect_research_drafts past
      where past.workspace_id=p_workspace_id and past.prospect_id=p_prospect_id))
  from inputs i
  left join lateral (
    select t.id,t.score_id,t.input_revision,t.input_hash,t.provider,t.model,t.research_version,t.prompt_version,
      t.research_json,t.subject,t.body_text,t.claims_json,t.validation_status
    from public.prospect_research_drafts t
    where t.workspace_id=p_workspace_id and t.prospect_id=p_prospect_id and t.input_revision=i.revision
      and t.score_id=(i.qualification #>> '{score,id}')::uuid and t.research_version=p_research_version
      and (i.qualification->>'suppressed')::boolean is false
  ) d on true
  left join lateral (
    select v.draft_id,v.decision from public.prospect_draft_reviews v
    where v.workspace_id=p_workspace_id and v.prospect_id=p_prospect_id
  ) r on true
$$;

-- ---------------------------------------------------------------------------
-- Serialize against both suppression/qualification and competing owner actions.
-- Only the server supplies the validated deterministic package. At review it must
-- still exactly equal the immutable stored text, evidence, provenance and claims.
-- ---------------------------------------------------------------------------
create or replace function public.record_research(
  p_workspace_id uuid, p_prospect_id uuid, p_owner_id uuid, p_freshness_days integer, p_score_version text,
  p_research_version text, p_revision text, p_draft_id uuid, p_operation text, p_values jsonb
)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  state jsonb;
  q jsonb;
  today date := (statement_timestamp() at time zone 'UTC')::date;
  event_id uuid;
  event_name text;
  description text;
begin
  perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text,0));
  perform 1 from public.workspace_users where workspace_id=p_workspace_id and user_id=p_owner_id and role='owner' and status='active';
  if not found then return 'blocked'; end if;
  perform 1 from public.prospects where workspace_id=p_workspace_id and id=p_prospect_id for update;
  if not found then return 'blocked'; end if;

  select snapshot into state from public.research_snapshot(p_workspace_id,p_prospect_id,p_freshness_days,p_score_version,p_research_version);
  if state is null or state->>'revision' is distinct from p_revision then return 'stale'; end if;
  q := state->'qualification';
  if (q->>'suppressed')::boolean is not false or (q->>'duplicate')::boolean is not false
    or (q->>'identity_current')::boolean is not true or q->>'status' in ('archived','suppressed')
    or q->>'pipeline_stage'='won' or q #>> '{score,id}' is null
    or q #>> '{review,client_status}' is distinct from 'prospect' or q #>> '{review,trading_status}' is distinct from 'active'
    or q #>> '{review,source_type}' is distinct from 'operator'
    or p_score_version is distinct from 'opportunity-score/v1' or p_research_version is distinct from 'research/v1'
    or p_values->>'research_version' is distinct from p_research_version or p_values->>'validation_status' is distinct from 'pass'
    or p_values->>'prompt_version' is distinct from 'first-touch/v1'
    or p_values->>'score_id' is distinct from q #>> '{score,id}' or p_values->>'input_revision' is distinct from p_revision
    then return 'blocked'; end if;
  if exists (
    select from unnest(array[
      (q #>> '{review,observed_on}')::date, (q #>> '{verification,verified_at}')::timestamptz at time zone 'UTC',
      (q->>'website_verified_at')::timestamptz at time zone 'UTC',
      case when q->>'website_state'='verified_website' then (q #>> '{audit,completed_at}')::timestamptz at time zone 'UTC' else today end,
      case when q->>'website_state'='verified_website' then (q #>> '{quality,calculated_at}')::timestamptz at time zone 'UTC' else today end
    ]) as dates(observation)
    where observation is null or today - observation::date not between 0 and p_freshness_days
  ) then return 'stale'; end if;
  if state->>'review' is not null then return 'closed'; end if;

  if p_operation='generate' then
    if state->>'draft' is not null then return 'unchanged'; end if;
    insert into public.prospect_research_drafts(id,workspace_id,prospect_id,score_id,input_revision,input_hash,provider,model,
      research_version,prompt_version,research_json,subject,body_text,claims_json,validation_status,created_by)
    values(p_draft_id,p_workspace_id,p_prospect_id,(q #>> '{score,id}')::uuid,p_revision,p_values->>'input_hash',
      p_values->>'provider',p_values->>'model',p_research_version,p_values->>'prompt_version',p_values->'research_json',
      p_values->>'subject',p_values->>'body_text',p_values->'claims_json','pass',p_owner_id)
    on conflict do nothing returning id into event_id;
    event_name := 'prospect.draft_generated';
    description := 'Research and a first-touch draft were prepared for internal review.';
  elsif p_operation in ('approve','reject') then
    if state #>> '{draft,id}' is distinct from p_draft_id::text or (state->'draft') - 'id' is distinct from p_values then
      return 'stale';
    end if;
    insert into public.prospect_draft_reviews(workspace_id,prospect_id,draft_id,decision,reviewed_by)
    values(p_workspace_id,p_prospect_id,p_draft_id,case when p_operation='approve' then 'approved_internal' else 'rejected' end,p_owner_id)
    on conflict do nothing returning id into event_id;
    event_name := case when p_operation='approve' then 'prospect.draft_approved_internal' else 'prospect.draft_rejected' end;
    description := case when p_operation='approve' then 'Draft approved for internal review only. No delivery authorised.'
      else 'Draft rejected. Further first touches are closed.' end;
  else return 'blocked'; end if;
  if event_id is null then return 'unchanged'; end if;
  insert into public.activity_events(id,workspace_id,prospect_id,event_type,actor_type,actor_id,summary,metadata)
    values(event_id,p_workspace_id,p_prospect_id,event_name,'user',p_owner_id,description,jsonb_build_object('draftId',p_draft_id));
  return 'saved';
end
$$;

revoke all on function public.research_snapshot(uuid,uuid,integer,text,text),
  public.record_research(uuid,uuid,uuid,integer,text,text,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.research_snapshot(uuid,uuid,integer,text,text),
  public.record_research(uuid,uuid,uuid,integer,text,text,text,uuid,text,jsonb) to service_role;
