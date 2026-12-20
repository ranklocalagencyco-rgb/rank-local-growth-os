import { requireOwner } from "@/auth/session";
import { isRecordId } from "@/domain/workspaces";
import { AUDIT_CRAWLER_VERSION } from "@/audit/extract";
import { AUDIT_RULES_VERSION } from "@/audit/findings";
import { enqueueAuditFollowUp } from "@/audit/follow-up";
import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import { getAuditJobs } from "@/data/audit";
import { recoverPerformanceJob } from "@/performance/recovery";
import { measurementControl } from "@/domain/audit";
import { getRuntimeConfig } from "@/config/env";
import { isAuditEligible, WEBSITE_AUDIT_JOB } from "@/audit/jobs";
import { normalizeDomain } from "@/domain/identifiers";
import { enqueueJob, RunRequestError } from "@/jobs/queue";
import { createTraceId } from "@/logging/logger";

export class AuditRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditRequestError";
  }
}

/** Creates an audit run for an eligible prospect and enqueues the durable job. Returns immediately. */
export async function requestWebsiteAudit(prospectId: string, retryOf?: string, requestId: string = createTraceId()): Promise<{ runId: string; jobId: string; replayed: boolean }> {
  const { client, workspaceId, userId } = await requireOwner();
  if (!isRecordId(prospectId)) throw new AuditRequestError("Prospect not found in this workspace.");
  const prospect = await client.from("prospects").select("id,workspace_id,display_name,website_state,website_url,canonical_domain").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (prospect.error) throw new Error("Unable to load prospect.");
  if (!prospect.data) throw new AuditRequestError("Prospect not found in this workspace.");
  if (!isAuditEligible(prospect.data)) throw new AuditRequestError("Only prospects with a verified website can be audited.");

  const websiteUrl = prospect.data.website_url as string;
  const canonicalDomain = normalizeDomain(websiteUrl) ?? prospect.data.canonical_domain;
  if (!canonicalDomain) throw new AuditRequestError("The prospect website has no usable domain.");

  if (retryOf !== undefined && !isRecordId(retryOf)) throw new AuditRequestError("Refresh the prospect before retrying.");
  try {
    const { job, deduplicated } = await enqueueJob(client, {
      workspaceId, ownerId: userId, targetId: prospect.data.id, type: WEBSITE_AUDIT_JOB, requestId,
      details: {
        websiteUrl, domain: canonicalDomain, sourceDomain: prospect.data.canonical_domain,
        crawlerVersion: AUDIT_CRAWLER_VERSION, rulesVersion: AUDIT_RULES_VERSION, retryOf,
      },
    });
    return { runId: job.payload.auditRunId as string, jobId: job.id, replayed: deduplicated };
  } catch (error) {
    if (error instanceof RunRequestError) {
      if (error.code === "P2102") throw new AuditRequestError("An audit is already queued or running for this prospect.");
      if (error.code === "P2103") throw new AuditRequestError("A newer audit exists. Refresh the prospect.");
      if (error.code === "P2104") throw new AuditRequestError("This audit is not eligible for retry. Refresh the prospect.");
    }
    throw error;
  }
}

/**
 * Queues performance evidence and the deterministic score for the prospect's latest completed audit. New audits get this
 * automatically; this entry point exists for audits completed before the follow-up jobs existed. Idempotent by job key.
 */
export async function requestPerformanceAndScore(prospectId: string, expectedRunId?: string): Promise<{ runId: string }> {
  const { client, workspaceId } = await requireOwner();
  if (!isRecordId(prospectId)) throw new AuditRequestError("Prospect not found in this workspace.");
  const prospect = await client.from("prospects").select("id").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (prospect.error) throw new Error("Unable to load prospect.");
  if (!prospect.data) throw new AuditRequestError("Prospect not found in this workspace.");
  const run = await client.from("website_audit_runs").select("id,prospect_id,status,job_id").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (run.error) throw new Error("Unable to load audit run.");
  if (!run.data || (expectedRunId !== undefined && run.data.id !== expectedRunId)) throw new AuditRequestError("The latest audit changed. Refresh the prospect.");
  if (run.data.status !== "completed" && run.data.status !== "blocked") throw new AuditRequestError("There is no completed website audit to measure and score yet.");

  const score = await client.from("website_audit_scores").select("id").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", run.data.id).eq("scoring_version", AUDIT_SCORE_VERSION).maybeSingle();
  if (score.error) throw new Error("Unable to load audit score.");
  if (score.data) throw new AuditRequestError(`This audit already has an ${AUDIT_SCORE_VERSION} score. Scores are immutable; run a new audit to measure again.`);

  const { performanceJob, scoreJob } = await getAuditJobs(client, workspaceId, prospectId, run.data.id, run.data.job_id);
  const observations = await client.from("website_performance_observations").select("*")
    .eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("audit_run_id", run.data.id);
  if (observations.error) throw new Error("Unable to load audit measurements.");
  const control = measurementControl(performanceJob, scoreJob, observations.data);
  if (control.disabled) throw new AuditRequestError(control.label + ". Refresh the prospect.");
  if (performanceJob?.status === "dead_letter") {
    const outcome = await recoverPerformanceJob(client, workspaceId, performanceJob.id);
    if (outcome === "ignored") throw new AuditRequestError("The measurement changed. Refresh the prospect.");
    return { runId: run.data.id };
  }
  if (run.data.status === "blocked") throw new AuditRequestError("This site blocked the crawl. Review it manually before a new audit.");
  await enqueueAuditFollowUp(
    { enqueue: async (input) => void (await enqueueJob(client, input)) },
    { workspaceId, auditRunId: run.data.id, prospectId: run.data.prospect_id, traceId: createTraceId(), performanceEnabled: !performanceJob && !observations.data.length && getRuntimeConfig().performanceProvider !== "none", scoringVersion: AUDIT_SCORE_VERSION },
  );
  return { runId: run.data.id };
}
