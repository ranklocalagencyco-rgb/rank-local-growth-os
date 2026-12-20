import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, JobRow } from "@/db/types";
import { isRecordId } from "@/domain/workspaces";
import { deterministicUuid } from "@/domain/deterministic-id";
import { createTraceId } from "@/logging/logger";

// Postgres-backed durable job queue (RL-006). Jobs survive restarts, are claimed atomically
// via the claim_jobs SQL function, retry with backoff, and dead-letter after max attempts.

export type DbClient = SupabaseClient<Database>;

/** Handler inputs must stay within the workspace of the database-claimed job. */
export function requireJobWorkspace(scope: string, workspaceId: string) {
  if (!scope || scope !== workspaceId) throw new Error("Job workspace mismatch");
}

export type EnqueueJobInput = {
  workspaceId: string;
  type: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  runAfter?: Date;
  traceId?: string;
};

export type EnqueueJobResult = { job: JobRow; deduplicated: boolean };

type RunRequest = {
  workspaceId: string;
  ownerId: string;
  targetId: string;
  requestId: string;
} & (
  | { type: "discovery.run"; details: { units: number; categories: string[]; locations: string[] } }
  | { type: "audit.run"; details: {
      websiteUrl: string; sourceDomain: string | null; domain: string;
      crawlerVersion: string; rulesVersion: string; retryOf?: string;
    } }
);

export class RunRequestError extends Error {
  constructor(readonly code: string) { super("Unable to confirm the run request."); }
}

// Root jobs need their parent, job link and two events in the same transaction.
// Never fall back to the ordinary upsert after a timeout or an ambiguous response.
async function enqueueRun(client: DbClient, input: RunRequest): Promise<EnqueueJobResult> {
  const { workspaceId, ownerId, targetId, requestId, type, details } = input;
  if (!isRecordId(requestId)) throw new RunRequestError("invalid");
  const runId = deterministicUuid(type, [workspaceId, ownerId, targetId, requestId].join(":").toLowerCase());
  const discovery = type === "discovery.run";
  const event = discovery ? "campaign.run_requested" : "audit.requested";
  const { data, error } = await client.rpc("enqueue_run_request", {
    p_workspace_id: workspaceId, p_owner_id: ownerId, p_target_id: targetId, p_kind: type,
    p_run_id: runId, p_activity_id: deterministicUuid("activity_event", event + ":" + runId),
    p_trace_id: createTraceId(), p_details: details,
  });
  if (error) throw new RunRequestError(error.code);
  const job = data?.job;
  if (!job || !isRecordId(job.id) || typeof data.deduplicated !== "boolean" || job.workspace_id !== workspaceId
      || job.type !== type || job.idempotency_key !== type + ":" + runId
      || job.payload?.[discovery ? "campaignRunId" : "auditRunId"] !== runId
      || job.payload?.[discovery ? "campaignId" : "prospectId"] !== targetId) {
    throw new RunRequestError("invalid");
  }
  return data;
}

export async function enqueueJob(client: DbClient, input: EnqueueJobInput | RunRequest): Promise<EnqueueJobResult> {
  if ("requestId" in input) return enqueueRun(client, input);
  const insert = await client
    .from("jobs")
    .upsert(
      {
        workspace_id: input.workspaceId,
        type: input.type,
        idempotency_key: input.idempotencyKey,
        payload: input.payload,
        max_attempts: input.maxAttempts ?? 3,
        run_after: (input.runAfter ?? new Date()).toISOString(),
        trace_id: input.traceId ?? createTraceId(),
      },
      { onConflict: "workspace_id,idempotency_key", ignoreDuplicates: true },
    )
    .select("*")
    .maybeSingle();

  if (insert.error) throw new Error(`Unable to enqueue job: ${insert.error.message}`);
  if (insert.data) return { job: insert.data, deduplicated: false };

  const existing = await client.from("jobs").select("*").eq("workspace_id", input.workspaceId).eq("idempotency_key", input.idempotencyKey).single();
  if (existing.error) throw new Error(`Unable to load existing job: ${existing.error.message}`);
  return { job: existing.data, deduplicated: true };
}

export async function claimJobs(client: DbClient, workerId: string, limit: number): Promise<JobRow[]> {
  const { data, error } = await client.rpc("claim_jobs", { p_worker_id: workerId, p_limit: limit });
  if (error) throw new Error(`Unable to claim jobs: ${error.message}`);
  return data ?? [];
}

export async function completeJob(client: DbClient, job: Pick<JobRow, "id" | "workspace_id">): Promise<void> {
  const { error } = await client
    .from("jobs")
    .update({ status: "completed", finished_at: new Date().toISOString(), locked_at: null, locked_by: null, last_error: null })
    .eq("workspace_id", job.workspace_id)
    .eq("id", job.id);
  if (error) throw new Error(`Unable to complete job: ${error.message}`);
}

export function retryDelaySeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(attempt - 1, 0), 15 * 60);
}

export async function failJob(client: DbClient, job: Pick<JobRow, "id" | "workspace_id" | "attempts" | "max_attempts">, error: unknown, options: { retryable: boolean }): Promise<"failed" | "dead_letter"> {
  const message = error instanceof Error ? error.message.slice(0, 500) : "Job failed";
  const deadLetter = !options.retryable || job.attempts >= job.max_attempts;
  const status = deadLetter ? "dead_letter" : "failed";
  const runAfter = new Date(Date.now() + retryDelaySeconds(job.attempts) * 1000).toISOString();

  const update = await client
    .from("jobs")
    .update({
      status,
      last_error: message,
      locked_at: null,
      locked_by: null,
      run_after: deadLetter ? undefined : runAfter,
      finished_at: deadLetter ? new Date().toISOString() : null,
    })
    .eq("workspace_id", job.workspace_id)
    .eq("id", job.id);
  if (update.error) throw new Error(`Unable to record job failure: ${update.error.message}`);
  return status;
}

/** Re-queues a job that made durable progress and wants another slice of work. Resets the retry budget. */
export async function requeueJob(client: DbClient, job: Pick<JobRow, "id" | "workspace_id">, delaySeconds: number): Promise<void> {
  const { error } = await client
    .from("jobs")
    .update({ status: "queued", attempts: 0, locked_at: null, locked_by: null, run_after: new Date(Date.now() + delaySeconds * 1000).toISOString() })
    .eq("workspace_id", job.workspace_id)
    .eq("id", job.id);
  if (error) throw new Error(`Unable to requeue job: ${error.message}`);
}
