-- 011_discovery_audit_reliability.sql
-- RL-036 / RL-066. Retention and resumable performance recovery.
-- ---------------------------------------------------------------------------
-- Include references purged by older versions that still carry provider fields.
-- Keep stable IDs, outcomes and the separate ranking history. A checkpoint holds
-- normalised search results only until the cursor advances or its TTL expires.
-- ---------------------------------------------------------------------------
create or replace function public.purge_expired_discovery_content()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  purged integer;
begin
  update public.discovery_candidates
  set candidate_name = null,
      candidate_category = null,
      candidate_location = null,
      candidate_website_state = 'unknown',
      candidate_summary_json = '{}'::jsonb,
      resolution_notes_json = resolution_notes_json - 'websiteUrl',
      content_purged_at = coalesce(content_purged_at, now()),
      status = case when status in ('new', 'resolving') then 'expired' else status end
  where expires_at <= now()
    and (content_purged_at is null or candidate_category is not null
      or candidate_website_state <> 'unknown' or resolution_notes_json ? 'websiteUrl'
      or candidate_name is not null or candidate_location is not null or candidate_summary_json <> '{}'::jsonb);
  get diagnostics purged = row_count;

  update public.campaign_runs
  set cursor_json = (cursor_json - 'stagedPage') || '{"pageExpired":true}'::jsonb
  where cursor_json ? 'stagedPage'
    and case when jsonb_typeof(cursor_json #> '{stagedPage,expiresAtMs}') = 'number'
             then (cursor_json #>> '{stagedPage,expiresAtMs}')::numeric <= extract(epoch from now()) * 1000
             else true end;
  return purged;
end
$$;

-- ---------------------------------------------------------------------------
-- A failed enqueue must remain discoverable even after the last pending row
-- was closed. Filter stale and malformed parents before applying the batch cap.
-- Rotate the first page so one persistently failing record cannot monopolise it.
-- ---------------------------------------------------------------------------
create or replace function public.pending_performance_recoveries(
  p_scoring_version text, p_limit integer default 3
)
returns table (workspace_id uuid, job_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select j.workspace_id, j.id
  from public.jobs j
  join public.website_audit_runs r on r.workspace_id = j.workspace_id
    and r.id::text = j.payload ->> 'auditRunId'
    and r.prospect_id::text = j.payload ->> 'prospectId'
  where j.type = 'audit.performance' and j.status = 'dead_letter'
    and j.idempotency_key = 'audit.performance:' || r.id::text
    and r.status in ('completed', 'blocked')
    and not exists (
      select 1 from public.jobs s
      where s.workspace_id = j.workspace_id
        and s.idempotency_key = 'audit.score:' || r.id::text || ':' || p_scoring_version
    )
    and not exists (
      select 1 from public.website_audit_scores s
      where s.workspace_id = r.workspace_id and s.prospect_id = r.prospect_id
        and s.audit_run_id = r.id and s.scoring_version = p_scoring_version
    )
  order by md5(j.id::text || floor(extract(epoch from statement_timestamp()) / 30)::text)
  limit least(10, greatest(1, coalesce(p_limit, 3)))
$$;

revoke execute on function public.purge_expired_discovery_content(),
  public.pending_performance_recoveries(text, integer) from public, anon, authenticated;
grant execute on function public.purge_expired_discovery_content(),
  public.pending_performance_recoveries(text, integer) to service_role;
