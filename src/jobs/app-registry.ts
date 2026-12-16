import { registerAuditJobs } from "@/audit/jobs";
import { SafeFetcher } from "@/audit/safe-fetch";
import { registerScoreJobs } from "@/audit/score/jobs";
import { getRuntimeConfig } from "@/config/env";
import { createSupabaseAuditStore } from "@/data/audit-store";
import { createSupabaseDiscoveryStore } from "@/data/discovery-store";
import { createSupabasePerformanceStore, createSupabaseScoreStore } from "@/data/performance-store";
import { getSupabaseAdminClient } from "@/db/client";
import { registerDiscoveryJobs } from "@/discovery/jobs";
import { getDiscoveryProvider } from "@/discovery/providers/registry";
import { JobRegistry, processJobs, type ProcessJobsSummary } from "@/jobs/processor";
import type { DbClient } from "@/jobs/queue";
import { registerPerformanceJobs } from "@/performance/jobs";
import { getPerformanceProvider } from "@/performance/providers/registry";

/** Wires every background job type the application knows about. */
export function createAppJobRegistry(client: DbClient, workspaceId: string): JobRegistry {
  const config = getRuntimeConfig();
  const registry = new JobRegistry();
  registerDiscoveryJobs(registry, { store: createSupabaseDiscoveryStore(client, workspaceId), getProvider: getDiscoveryProvider, config });
  registerAuditJobs(registry, {
    store: createSupabaseAuditStore(client, workspaceId),
    createFetcher: () => new SafeFetcher({ timeoutMs: config.auditRequestTimeoutMs, maxRedirects: config.auditMaxRedirects, maxBytes: config.auditMaxResponseBytes }),
    config,
  });
  registerPerformanceJobs(registry, { store: createSupabasePerformanceStore(client, workspaceId), getProvider: getPerformanceProvider, config });
  registerScoreJobs(registry, { store: createSupabaseScoreStore(client, workspaceId) });
  return registry;
}

export type JobBatchResult = ProcessJobsSummary & { purgedCandidates: number };

/** Runs one bounded batch of queued jobs. Returns null when the database is not configured. */
export async function runJobBatch(options: { workerId: string; limit?: number; timeBudgetMs?: number }): Promise<JobBatchResult | null> {
  const client = getSupabaseAdminClient();
  if (!client) return null;

  const purge = await client.rpc("purge_expired_discovery_content", {});
  const purgedCandidates = purge.error ? 0 : purge.data ?? 0;

  const summary = await processJobs({ client, registry: (workspaceId) => createAppJobRegistry(client, workspaceId), workerId: options.workerId, limit: options.limit, timeBudgetMs: options.timeBudgetMs });
  return { ...summary, purgedCandidates };
}
