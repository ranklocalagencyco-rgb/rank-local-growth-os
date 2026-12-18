import { enqueueScoreJob, performanceJobIdempotencyKey, PERFORMANCE_AUDIT_JOB } from "@/audit/follow-up";
import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import { createSupabaseAuditStore } from "@/data/audit-store";
import { isRecordId } from "@/domain/workspaces";
import type { DbClient } from "@/jobs/queue";

// The dead letter is the durable recovery request. Never change that job's state or call a provider.
// The score enqueue is the final checkpoint. A restart before it replays all preceding writes safely.
export async function recoverPerformanceJob(client: DbClient, workspaceId: string, jobId: string): Promise<"ignored" | "scored" | "queued"> {
  if (!isRecordId(workspaceId) || !isRecordId(jobId)) return "ignored";
  const job = await client.from("jobs").select("id,workspace_id,type,status,idempotency_key,payload,trace_id")
    .eq("workspace_id", workspaceId).eq("id", jobId).eq("type", PERFORMANCE_AUDIT_JOB).eq("status", "dead_letter").maybeSingle();
  if (job.error) throw new Error("Unable to verify measurement job.");
  if (!job.data) return "ignored";
  const auditRunId = job.data.payload?.auditRunId;
  const prospectId = job.data.payload?.prospectId;
  if (!isRecordId(auditRunId) || !isRecordId(prospectId) || job.data.idempotency_key !== performanceJobIdempotencyKey(auditRunId)) return "ignored";

  const run = await client.from("website_audit_runs").select("id").eq("workspace_id", workspaceId)
    .eq("prospect_id", prospectId).eq("id", auditRunId).in("status", ["completed", "blocked"]).maybeSingle();
  if (run.error) throw new Error("Unable to verify measurement parent.");
  if (!run.data) return "ignored";

  const score = await client.from("website_audit_scores").select("id").eq("workspace_id", workspaceId)
    .eq("prospect_id", prospectId).eq("audit_run_id", auditRunId).eq("scoring_version", AUDIT_SCORE_VERSION).maybeSingle();
  if (score.error) throw new Error("Unable to verify stored score.");
  if (score.data) return "scored";

  const failed = await client.from("website_performance_observations")
    .update({ status: "failed", error_code: "performance_job_exhausted", error_summary: "Measurement stopped. No further provider requests will be made." })
    .eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", auditRunId).eq("status", "pending");
  if (failed.error) throw new Error("Unable to finish outstanding measurements.");

  const store = createSupabaseAuditStore(client, workspaceId);
  const eventType = "audit.performance_recovered";
  await store.recordActivity({
    workspaceId, prospectId, eventType, idempotencyKey: eventType + ":" + auditRunId,
    summary: "Performance collection stopped. The score uses available evidence only. No new measurements were requested.",
    metadata: { auditRunId, jobId },
  });
  await enqueueScoreJob(store, { workspaceId, prospectId, auditRunId, traceId: job.data.trace_id }, AUDIT_SCORE_VERSION);
  return "queued";
}

/** Called by the existing machine batch only. Recovery failures remain eligible for the next batch. */
export async function recoverPerformanceBatch(client: DbClient, limit = 3) {
  const max = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 10)) : 3;
  const { data, error } = await client.rpc("pending_performance_recoveries", { p_scoring_version: AUDIT_SCORE_VERSION, p_limit: max });
  if (error) throw new Error("Unable to check unfinished measurements.");
  const results = await Promise.allSettled((data ?? []).slice(0, max).map(({ workspace_id, job_id }) =>
    recoverPerformanceJob(client, workspace_id, job_id)));
  return {
    queued: results.filter((r) => r.status === "fulfilled" && r.value === "queued").length,
    failed: results.filter((r) => r.status === "rejected").length,
  };
}
