import { registerAuditJobs } from "@/audit/jobs";
import { SafeFetcher } from "@/audit/safe-fetch";
import { registerScoreJobs } from "@/audit/score/jobs";
import { getRuntimeConfig, isWebWorker } from "@/config/env";
import { createSupabaseAuditStore } from "@/data/audit-store";
import { createSupabaseDiscoveryStore } from "@/data/discovery-store";
import { createSupabasePerformanceStore, createSupabaseScoreStore } from "@/data/performance-store";
import { getSupabaseAdminClient } from "@/db/client";
import { registerDiscoveryJobs } from "@/discovery/jobs";
import { getDiscoveryProvider } from "@/discovery/providers/registry";
import { JobRegistry, processJobs, type ProcessJobsSummary } from "@/jobs/processor";
import type { DbClient } from "@/jobs/queue";
import { createLogger, createTraceId } from "@/logging/logger";
import { recoverPerformanceBatch } from "@/performance/recovery";
import { registerPerformanceJobs } from "@/performance/jobs";
import { getPerformanceProvider } from "@/performance/providers/registry";

/** Wires every background job type the application knows about. */
export function createAppJobRegistry(client: DbClient, workspaceId: string): JobRegistry {
  const config = getRuntimeConfig();
  const registry = new JobRegistry();
  registerDiscoveryJobs(registry, {
    store: createSupabaseDiscoveryStore(client, workspaceId), getProvider: getDiscoveryProvider, config,
    // Synthetic audit runs never probe candidate websites.
    probe: config.jobRuntime === "private-node" ? async (url) => ({ ok: false, url, reason: "disabled" }) : undefined,
  });
  registerAuditJobs(registry, {
    store: createSupabaseAuditStore(client, workspaceId),
    createFetcher: () => new SafeFetcher({ allowedOrigin: config.auditFixtureOrigin, timeoutMs: config.auditRequestTimeoutMs, maxRedirects: config.auditMaxRedirects, maxBytes: config.auditMaxResponseBytes }),
    config,
  });
  registerPerformanceJobs(registry, { store: createSupabasePerformanceStore(client, workspaceId), getProvider: getPerformanceProvider, config });
  registerScoreJobs(registry, { store: createSupabaseScoreStore(client, workspaceId) });
  return registry;
}

export type JobBatchResult = ProcessJobsSummary & { purgedCandidates: number };

/** Runs one bounded batch of queued jobs. Returns null when the database is not configured. */
export async function runJobBatch(options: { workerId: string; limit?: number; timeBudgetMs?: number }): Promise<JobBatchResult | null> {
  if (isWebWorker() || getRuntimeConfig().jobRuntime === "web") return null;
  const client = getSupabaseAdminClient();
  if (!client) return null;

  // Dead letters are never returned by claim_jobs. Close their measurements before leasing more work.
  const started = Date.now();
  const recovery = await recoverPerformanceBatch(client).catch(() => ({ failed: 1 }));
  if (recovery.failed) createLogger().log("warn", "audit.performance_recovery_pending", createTraceId());
  const purge = await client.rpc("purge_expired_discovery_content", {});
  // A private rehearsal must not report a successful zero-row purge on an RPC failure.
  if (getRuntimeConfig().jobRuntime === "private-node" && (purge.error || purge.data == null)) {
    throw new Error("Expiry maintenance unavailable");
  }
  const purgedCandidates = purge.error ? 0 : purge.data ?? 0;

  const summary = await processJobs({ client, registry: (workspaceId) => createAppJobRegistry(client, workspaceId), workerId: options.workerId, limit: options.limit, timeBudgetMs: Math.max(0, (options.timeBudgetMs ?? 45_000) - (Date.now() - started)) });
  if (recovery.failed) summary.errors.push({ jobId: "batch", type: "audit.performance", message: "Some measurement recovery remains pending." });
  return { ...summary, purgedCandidates };
}
