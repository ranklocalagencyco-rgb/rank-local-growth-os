import { auditJobIdempotencyKey, WEBSITE_AUDIT_JOB } from "@/audit/jobs";
import { AUDIT_SCORE_JOB, PERFORMANCE_AUDIT_JOB, performanceJobIdempotencyKey, scoreJobIdempotencyKey } from "@/audit/follow-up";
import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import type { DbClient } from "@/jobs/queue";
import { requireOwner } from "@/auth/session";
import { isRecordId } from "@/domain/workspaces";
import type { JobRow, WebsiteAuditFinding, WebsiteAuditPage, WebsiteAuditRun, WebsiteAuditScore, WebsitePerformanceObservation } from "@/db/types";

export type ProspectAuditDetail = {
  runs: WebsiteAuditRun[];
  latestRun: WebsiteAuditRun | null;
  latestJob: JobRow | null;
  performanceJob: JobRow | null;
  scoreJob: JobRow | null;
  pages: WebsiteAuditPage[];
  findings: WebsiteAuditFinding[];
  /** Performance observations of the latest run (any status). */
  performance: WebsitePerformanceObservation[];
  /** Newest stored score of the latest run. Scores are immutable; a newer scoring version adds a row. */
  score: WebsiteAuditScore | null;
  /** False until migration 008 is applied; the page then hides the score panel instead of failing. */
  scoringAvailable: boolean;
};

const EMPTY: ProspectAuditDetail = { runs: [], latestRun: null, latestJob: null, performanceJob: null, scoreJob: null, pages: [], findings: [], performance: [], score: null, scoringAvailable: true };

/** Postgres / PostgREST codes for "relation does not exist": the migration that adds the table has not been applied yet. */
function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

/** Bind controls to the exact run and owner workspace, including the versioned score. */
export async function getAuditJobs(client: DbClient, workspaceId: string, prospectId: string, runId: string, jobId: string | null) {
  const crawl = auditJobIdempotencyKey(runId);
  const performance = performanceJobIdempotencyKey(runId);
  const score = scoreJobIdempotencyKey(runId, AUDIT_SCORE_VERSION);
  const result = await client.from("jobs").select("*").eq("workspace_id", workspaceId).in("idempotency_key", [crawl, performance, score]);
  if (result.error) throw new Error("Unable to check audit jobs.");
  const find = (key: string, type: string) => result.data.find((job) => job.idempotency_key === key && job.type === type
    && job.payload?.auditRunId === runId && job.payload?.prospectId === prospectId) ?? null;
  const latest = find(crawl, WEBSITE_AUDIT_JOB);
  return { latestJob: latest?.id === jobId ? latest : null, performanceJob: find(performance, PERFORMANCE_AUDIT_JOB), scoreJob: find(score, AUDIT_SCORE_JOB) };
}

/** Latest audit runs for a prospect, with the pages and findings of the most recent run. */
export async function getProspectAuditDetail(prospectId: string): Promise<ProspectAuditDetail> {
  const { workspaceId, client } = await requireOwner();
  if (!isRecordId(prospectId)) return EMPTY;
  const parent = await client.from("prospects").select("id").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (parent.error) throw new Error("Unable to load prospect");
  if (!parent.data) return EMPTY;

  const runs = await client.from("website_audit_runs").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("created_at", { ascending: false }).limit(5);
  if (runs.error) throw new Error("Unable to load audit runs");
  const latestRun = runs.data?.[0] ?? null;
  if (!latestRun) return { ...EMPTY, runs: [] };

  const [pages, findings, jobs, performance, score] = await Promise.all([
    client.from("website_audit_pages").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", latestRun.id).order("fetched_at", { ascending: true }),
    client.from("website_audit_findings").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", latestRun.id).order("severity", { ascending: true }),
    getAuditJobs(client, workspaceId, prospectId, latestRun.id, latestRun.job_id),
    client.from("website_performance_observations").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", latestRun.id).order("strategy", { ascending: false }),
    client.from("website_audit_scores").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", latestRun.id).order("calculated_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (pages.error) throw new Error("Unable to load audit pages");
  if (findings.error) throw new Error("Unable to load audit findings");

  const scoringAvailable = !isMissingTable(performance.error) && !isMissingTable(score.error);
  if (scoringAvailable && performance.error) throw new Error("Unable to load performance observations");
  if (scoringAvailable && score.error) throw new Error("Unable to load audit score");

  return { runs: runs.data ?? [], latestRun, ...jobs, pages: pages.data ?? [], findings: findings.data ?? [], performance: scoringAvailable ? performance.data ?? [] : [], score: scoringAvailable ? score.data ?? null : null, scoringAvailable };
}
