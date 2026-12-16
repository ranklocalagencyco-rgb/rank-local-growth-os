-- 010_workspace_access.sql
-- RL-003 / RL-196. Server-only membership, live session verification and workspace integrity.
-- Existing rows are not rewritten. Inconsistent relationships must be reviewed before applying.

-- ---------------------------------------------------------------------------
-- Foundation access. No direct business data access for browser roles, even
-- where Supabase's project-level default privileges included application tables.
-- ---------------------------------------------------------------------------
alter table public.workspaces enable row level security;
alter table public.workspace_users enable row level security;
alter table public.domain_events enable row level security;
alter table public.workflow_runs enable row level security;

revoke all privileges on table
  public.workspaces, public.workspace_users, public.domain_events, public.workflow_runs,
  public.campaigns, public.campaign_runs, public.prospects, public.prospect_source_refs,
  public.activity_events, public.suppressions, public.jobs, public.discovery_candidates,
  public.prospect_website_verifications, public.prospect_field_evidence, public.local_rank_observations,
  public.website_audit_runs, public.website_audit_pages, public.website_audit_findings,
  public.website_performance_observations, public.website_audit_scores
  from public, anon, authenticated;

-- Owner provisioning is an administrative operation outside the application.
revoke all privileges on table public.workspaces, public.workspace_users from service_role;
grant select on table public.workspaces, public.workspace_users to service_role;
drop policy if exists workspaces_workspace_access on public.workspaces;
create policy workspaces_workspace_access on public.workspaces for select to service_role using (true);
drop policy if exists workspace_users_workspace_access on public.workspace_users;
create policy workspace_users_workspace_access on public.workspace_users for select to service_role using (true);
drop policy if exists workflow_runs_workspace_access on public.workflow_runs;
create policy workflow_runs_workspace_access on public.workflow_runs for all to service_role using (true) with check (true);
drop policy if exists domain_events_workspace_access on public.domain_events;
create policy domain_events_workspace_access on public.domain_events for all to service_role using (true) with check (true);

-- ---------------------------------------------------------------------------
-- Signed, unexpired claims alone do not establish that the session still exists.
-- Read only the matching Auth session and active owner. No Auth rows leave SQL.
-- The plain Postgres migration validator has no GoTrue schema. Deny in that case.
-- ---------------------------------------------------------------------------
create or replace function public.is_active_owner_session(
  p_user_id uuid, p_workspace_id uuid, p_session_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if pg_catalog.to_regclass('auth.sessions') is null then
    return false;
  end if;
  return exists (
    select 1 from auth.sessions s
    join public.workspace_users m on m.user_id = s.user_id
    where s.id = p_session_id and s.user_id = p_user_id
      and (s.not_after is null or s.not_after > pg_catalog.now())
      and m.workspace_id = p_workspace_id and m.role = 'owner' and m.status = 'active'
  );
end
$$;

-- PostgreSQL otherwise grants new functions EXECUTE to PUBLIC by default.
revoke execute on function public.is_active_owner_session(uuid, uuid, uuid),
  public.is_workspace_member(uuid), public.claim_jobs(text, integer, interval),
  public.purge_expired_discovery_content() from public, anon, authenticated;
grant execute on function public.is_active_owner_session(uuid, uuid, uuid),
  public.is_workspace_member(uuid), public.claim_jobs(text, integer, interval),
  public.purge_expired_discovery_content() to service_role;

-- ---------------------------------------------------------------------------
-- Enforce the workspace at both ends of each relationship. Keep the original
-- single-column foreign keys and their existing cascade / set-null semantics.
-- The optional keys below use MATCH SIMPLE, so a removed optional link is valid.
-- ---------------------------------------------------------------------------
alter table public.campaign_runs alter column workspace_id set not null;
create unique index if not exists campaigns_workspace_id_key on public.campaigns (workspace_id, id);
create unique index if not exists campaign_runs_workspace_parent_key on public.campaign_runs (workspace_id, campaign_id, id);
create unique index if not exists prospects_workspace_id_key on public.prospects (workspace_id, id);
create unique index if not exists source_refs_workspace_parent_key on public.prospect_source_refs (workspace_id, prospect_id, id);
create unique index if not exists candidates_workspace_id_key on public.discovery_candidates (workspace_id, id);
create unique index if not exists candidates_workspace_parent_key on public.discovery_candidates (workspace_id, campaign_id, id);
create unique index if not exists audit_runs_workspace_parent_key on public.website_audit_runs (workspace_id, prospect_id, id);
create unique index if not exists audit_pages_workspace_parent_key on public.website_audit_pages (workspace_id, audit_run_id, id);
create unique index if not exists jobs_workspace_id_key on public.jobs (workspace_id, id);

-- Only the fixed application relationships below are touched. Validation fails
-- on any conflicting existing record rather than inferring a new workspace.
do $$
declare
  link record;
  fk_name text;
  parent_columns text;
begin
  for link in select * from (values
    ('campaign_runs', 'campaign_id', 'campaigns', null),
    ('campaign_runs', 'job_id', 'jobs', null),
    ('prospect_source_refs', 'prospect_id', 'prospects', null),
    ('activity_events', 'campaign_id', 'campaigns', null),
    ('activity_events', 'prospect_id', 'prospects', null),
    ('suppressions', 'prospect_id', 'prospects', null),
    ('discovery_candidates', 'campaign_id', 'campaigns', null),
    ('discovery_candidates', 'campaign_run_id', 'campaign_runs', 'campaign_id'),
    ('discovery_candidates', 'resolved_prospect_id', 'prospects', null),
    ('local_rank_observations', 'campaign_id', 'campaigns', null),
    ('local_rank_observations', 'campaign_run_id', 'campaign_runs', 'campaign_id'),
    ('local_rank_observations', 'candidate_id', 'discovery_candidates', 'campaign_id'),
    ('local_rank_observations', 'prospect_id', 'prospects', null),
    ('prospect_website_verifications', 'prospect_id', 'prospects', null),
    ('prospect_website_verifications', 'candidate_id', 'discovery_candidates', null),
    ('prospect_field_evidence', 'prospect_id', 'prospects', null),
    ('prospect_field_evidence', 'source_ref_id', 'prospect_source_refs', 'prospect_id'),
    ('website_audit_runs', 'prospect_id', 'prospects', null),
    ('website_audit_runs', 'job_id', 'jobs', null),
    ('website_audit_pages', 'audit_run_id', 'website_audit_runs', 'prospect_id'),
    ('website_audit_findings', 'audit_run_id', 'website_audit_runs', 'prospect_id'),
    ('website_audit_findings', 'page_id', 'website_audit_pages', 'audit_run_id'),
    ('website_performance_observations', 'audit_run_id', 'website_audit_runs', 'prospect_id'),
    ('website_audit_scores', 'audit_run_id', 'website_audit_runs', 'prospect_id')
  ) as links(child_table, child_key, parent_table, parent_key)
  loop
    fk_name := link.child_table || '_' || link.child_key || '_workspace_fk';
    parent_columns := case when link.parent_key is null then 'workspace_id'
                         else format('workspace_id, %I', link.parent_key) end;
    if not exists (
      select 1 from pg_constraint
      where conrelid = format('public.%I', link.child_table)::regclass and conname = fk_name
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (%s, %I) references public.%I (%s, id)',
        link.child_table, fk_name, parent_columns, link.child_key, link.parent_table, parent_columns
      );
    end if;
  end loop;
end
$$;
