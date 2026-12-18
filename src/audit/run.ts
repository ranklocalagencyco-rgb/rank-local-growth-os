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
import { auditJobIdempotencyKey, isAuditEligible, WEBSITE_AUDIT_JOB } from "@/audit/jobs";
import { deterministicUuid } from "@/domain/deterministic-id";
import { normalizeDomain } from "@/domain/identifiers";
import { enqueueJob } from "@/jobs/queue";
import { createTraceId } from "@/logging/logger";

export class AuditRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditRequestError";
  }
}

/** Creates an audit run for an eligible prospect and enqueues the durable job. Returns immediately. */
export async function requestWebsiteAudit(prospectId: string, retryOf?: string): Promise<{ runId: string; jobId: string }> {
  const { client, workspaceId, userId } = await requireOwner();
  if (!isRecordId(prospectId)) throw new AuditRequestError("Prospect not found in this workspace.");
  const prospect = await client.from("prospects").select("id,workspace_id,display_name,website_state,website_url,canonical_domain").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (prospect.error) throw new Error("Unable to load prospect.");
  if (!prospect.data) throw new AuditRequestError("Prospect not found in this workspace.");
  if (!isAuditEligible(prospect.data)) throw new AuditRequestError("Only prospects with a verified website can be audited.");

  const websiteUrl = prospect.data.website_url as string;
  const canonicalDomain = normalizeDomain(websiteUrl) ?? prospect.data.canonical_domain;
  if (!canonicalDomain) throw new AuditRequestError("The prospect website has no usable domain.");

  if (retryOf !== undefined) {
    if (!isRecordId(retryOf)) throw new AuditRequestError("Refresh the prospect before retrying.");
    const latest = await client.from("website_audit_runs").select("id,status,job_id").eq("workspace_id", workspaceId)
      .eq("prospect_id", prospectId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (latest.error) throw new Error("Unable to check the latest audit.");
    if (!latest.data || latest.data.id !== retryOf) throw new AuditRequestError("A newer audit exists. Refresh the prospect.");
    if (latest.data.status !== "failed") {
      const { latestJob } = await getAuditJobs(client, workspaceId, prospectId, retryOf, latest.data.job_id);
      if (latestJob?.status !== "dead_letter" || !["queued", "running"].includes(latest.data.status)) {
        throw new AuditRequestError("This audit is not eligible for retry. Refresh the prospect.");
      }
      // A final infrastructure failure may have left the run active. Close only
      // this exact dead job's parent before the normal unique-indexed create.
      const closed = await client.from("website_audit_runs").update({ status: "failed", failed_at: new Date().toISOString(), error_summary: "Audit attempts exhausted." })
        .eq("workspace_id", workspaceId).eq("prospect_id", prospectId).eq("id", retryOf).eq("job_id", latestJob.id)
        .in("status", ["queued", "running"]).select("id").maybeSingle();
      if (closed.error || !closed.data) throw new AuditRequestError("The audit changed. Refresh the prospect.");
    }
  }
  const active = await client.from("website_audit_runs").select("id").eq("workspace_id", workspaceId).eq("prospect_id", prospect.data.id).in("status", ["queued", "running"]).limit(1);
  if (active.error) throw new Error("Unable to check existing audits.");
  if (active.data && active.data.length > 0) throw new AuditRequestError("An audit is already queued or running for this prospect.");

  const traceId = createTraceId();
  const run = await client
    .from("website_audit_runs")
    .insert({ workspace_id: workspaceId, prospect_id: prospect.data.id, requested_by: userId, status: "queued", website_url: websiteUrl, canonical_domain: canonicalDomain, crawler_version: AUDIT_CRAWLER_VERSION, rules_version: AUDIT_RULES_VERSION })
    .select("id")
    .single();
  if (run.error) {
    if (run.error.code === "23505") throw new AuditRequestError("An audit is already queued or running for this prospect.");
    throw new Error("Unable to create audit run.");
  }

  const { job } = await enqueueJob(client, { workspaceId, type: WEBSITE_AUDIT_JOB, idempotencyKey: auditJobIdempotencyKey(run.data.id), payload: { auditRunId: run.data.id, prospectId: prospect.data.id }, maxAttempts: 4, traceId });
  const link = await client.from("website_audit_runs").update({ job_id: job.id }).eq("workspace_id", workspaceId).eq("prospect_id", prospect.data.id).eq("id", run.data.id);
  if (link.error) throw new Error("Unable to link audit run to job.");

  await client.from("activity_events").upsert(
    { id: deterministicUuid("activity_event", `audit.requested:${run.data.id}`), workspace_id: workspaceId, campaign_id: null, prospect_id: prospect.data.id, event_type: "audit.requested", actor_type: "user", actor_id: userId, summary: `Website audit requested for ${canonicalDomain}.`, metadata: { auditRunId: run.data.id, jobId: job.id } },
    { onConflict: "id", ignoreDuplicates: true },
  );
  await client.from("domain_events").upsert(
    { workspace_id: workspaceId, aggregate_type: "website_audit_run", aggregate_id: run.data.id, event_type: "audit.requested", idempotency_key: `audit.requested:${run.data.id}`, payload: { prospectId: prospect.data.id, jobId: job.id, websiteUrl } },
    { onConflict: "workspace_id,idempotency_key", ignoreDuplicates: true },
  );
  return { runId: run.data.id, jobId: job.id };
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
