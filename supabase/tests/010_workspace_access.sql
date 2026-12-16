-- Run with psql -v ON_ERROR_STOP=1 on a disposable database after migration 010.
-- Synthetic fixtures only. This does not exercise GoTrue, start a worker or send messages.
begin;

do $$
declare
  app_table text;
  browser_role text;
  routine text;
begin
  foreach app_table in array array[
    'workspaces', 'workspace_users', 'domain_events', 'workflow_runs', 'campaigns', 'campaign_runs',
    'prospects', 'prospect_source_refs', 'activity_events', 'suppressions', 'jobs', 'discovery_candidates',
    'prospect_website_verifications', 'prospect_field_evidence', 'local_rank_observations',
    'website_audit_runs', 'website_audit_pages', 'website_audit_findings', 'website_performance_observations',
    'website_audit_scores'
  ] loop
    app_table := 'public.' || app_table;
    if not (select relrowsecurity from pg_class where oid = app_table::regclass) then
      raise exception 'RLS missing on %', app_table;
    end if;
    foreach browser_role in array array['anon', 'authenticated'] loop
      if has_table_privilege(browser_role, app_table, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
         or has_any_column_privilege(browser_role, app_table, 'SELECT, INSERT, UPDATE, REFERENCES') then
        raise exception 'Unexpected % access to %', browser_role, app_table;
      end if;
    end loop;
    if not has_table_privilege('service_role', app_table, 'SELECT') then
      raise exception 'Backend cannot read %', app_table;
    end if;
  end loop;

  foreach app_table in array array['public.workspaces', 'public.workspace_users'] loop
    if has_table_privilege('service_role', app_table, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or has_any_column_privilege('service_role', app_table, 'INSERT, UPDATE, REFERENCES') then
      raise exception 'Unexpected backend administration of %', app_table;
    end if;
  end loop;

  foreach routine in array array[
    'public.is_active_owner_session(uuid,uuid,uuid)', 'public.is_workspace_member(uuid)',
    'public.claim_jobs(text,integer,interval)', 'public.purge_expired_discovery_content()'
  ] loop
    if has_function_privilege('anon', routine, 'EXECUTE') or has_function_privilege('authenticated', routine, 'EXECUTE')
       or not has_function_privilege('service_role', routine, 'EXECUTE') then
      raise exception 'Unexpected execute privileges for %', routine;
    end if;
  end loop;
end
$$;

insert into public.workspaces (id, slug, name) values
  ('aaaa1111-1111-4111-8111-111111111111', 'access-test-a', 'Test A'),
  ('bbbb2222-2222-4222-8222-222222222222', 'access-test-b', 'Test B');
insert into public.workspace_users (workspace_id, user_id, role) values
  ('aaaa1111-1111-4111-8111-111111111111', 'cccc3333-3333-4333-8333-333333333333', 'owner');

set local role service_role;
do $$
declare
  a uuid := 'aaaa1111-1111-4111-8111-111111111111';
  b uuid := 'bbbb2222-2222-4222-8222-222222222222';
  owner_id uuid := 'cccc3333-3333-4333-8333-333333333333';
  campaign uuid;
begin
  if not exists (select from public.workspace_users where user_id = owner_id and workspace_id = a and role = 'owner' and status = 'active') then
    raise exception 'Backend cannot read active owner';
  end if;
  if public.is_active_owner_session(owner_id, a, gen_random_uuid()) is distinct from false then
    raise exception 'An absent Auth session must be denied';
  end if;
  insert into public.campaigns (workspace_id, name) values (a, 'Test campaign') returning id into campaign;
  insert into public.campaign_runs (workspace_id, campaign_id) values (a, campaign);
  begin
    insert into public.campaign_runs (workspace_id, campaign_id) values (b, campaign);
    raise exception 'Cross-workspace campaign run accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.campaign_runs (workspace_id, campaign_id) values (null, campaign);
    raise exception 'Missing campaign workspace accepted';
  exception when not_null_violation then null;
  end;
end
$$;

rollback;
