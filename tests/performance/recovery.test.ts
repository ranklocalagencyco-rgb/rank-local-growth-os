import { afterEach, describe, expect, it, vi } from "vitest";

import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import { performanceJobIdempotencyKey, scoreJobIdempotencyKey } from "@/audit/follow-up";
import { runJobBatch } from "@/jobs/app-registry";
import type { DbClient } from "@/jobs/queue";
import { recoverPerformanceBatch, recoverPerformanceJob } from "@/performance/recovery";

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/db/client", () => ({ getSupabaseAdminClient: admin }));
const id = (n: number) => "11111111-1111-4111-8111-" + String(n).padStart(12, "0");
const workspace = id(1), prospect = id(2), run = id(3), jobId = id(4), other = id(5);
const parent = { workspace_id: workspace, prospect_id: prospect, audit_run_id: run };
type Row = Record<string, unknown>;

/** No implicit tenancy, provider, queue worker or live data. Reproduce both unique constraints. */
function fixture() {
  const tables: Record<string, Row[]> = {
    jobs: [{ id: jobId, workspace_id: workspace, type: "audit.performance", status: "dead_letter",
      payload: { auditRunId: run, prospectId: prospect }, idempotency_key: performanceJobIdempotencyKey(run), trace_id: id(6) }],
    website_audit_runs: [{ id: run, workspace_id: workspace, prospect_id: prospect, status: "completed" }],
    website_audit_scores: [],
    website_performance_observations: [
      { ...parent, strategy: "mobile", status: "pending", attempts: 3 },
      { ...parent, strategy: "desktop", status: "succeeded", performance_score: 84 },
      { ...parent, status: "pending", workspace_id: other },
      { ...parent, status: "pending", prospect_id: other },
      { ...parent, status: "pending", audit_run_id: other },
    ],
    activity_events: [],
  };
  const faults = { scoreUnavailable: false, scanUnavailable: false };
  const rpc = vi.fn(async (name: string) => {
    if (name === "pending_performance_recoveries") return faults.scanUnavailable
      ? { error: { message: "private internal error" } }
      : { data: [{ workspace_id: workspace, job_id: jobId }], error: null };
    if (name === "purge_expired_discovery_content") return { data: 0, error: null };
    if (name === "claim_jobs") return { data: [], error: null };
    throw new Error("Unexpected RPC");
  });

  const from = (table: string) => {
    let rows = tables[table];
    let patch: Row | null = null;
    const single = () => ({ data: rows[0] ?? null, error: null });
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return query; },
      in: (key: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
      update: (values: Row) => { patch = values; return query; },
      upsert: (row: Row, options: { onConflict: string; ignoreDuplicates: boolean }) => {
        if (table === "jobs" && faults.scoreUnavailable) throw new Error("interrupted enqueue");
        const conflict = options.onConflict.split(",");
        const exists = rows.some((existing) => conflict.every((key) => existing[key] === row[key]));
        if (!(exists && options.ignoreDuplicates)) tables[table].push(row);
        rows = exists ? [] : [row];
        return query;
      },
      maybeSingle: single,
      single,
      then: (resolve: (value: { error: null }) => void) => {
        if (patch) for (const row of rows) Object.assign(row, patch);
        resolve({ error: null });
      },
    };
    return query;
  };
  return { client: { from, rpc } as unknown as DbClient, tables, faults, rpc };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  admin.mockReset();
});

describe("performance dead-letter recovery", () => {
  it("restarts after losing score enqueue, keeps terminal and unrelated rows intact, and never calls a provider", async () => {
    const network = vi.fn(() => { throw new Error("Unexpected network access"); });
    vi.stubGlobal("fetch", network);
    const { client, tables, faults, rpc } = fixture();
    const observations = tables.website_performance_observations;
    const unchanged = structuredClone(observations.slice(1));
    faults.scoreUnavailable = true;
    expect(await recoverPerformanceBatch(client, 100)).toEqual({ queued: 0, failed: 1 });
    expect(rpc).toHaveBeenCalledWith("pending_performance_recoveries", { p_scoring_version: AUDIT_SCORE_VERSION, p_limit: 10 });
    expect(observations[0]).toMatchObject({ status: "failed", error_code: "performance_job_exhausted", attempts: 3 });
    expect(tables.jobs).toHaveLength(1);
    faults.scoreUnavailable = false;
    await recoverPerformanceBatch(client);
    await recoverPerformanceJob(client, workspace, jobId);
    await recoverPerformanceJob(client, workspace, jobId);
    expect(tables.activity_events).toHaveLength(1);
    expect(tables.activity_events[0]).toMatchObject({ event_type: "audit.performance_recovered", workspace_id: workspace, prospect_id: prospect });
    expect(tables.jobs).toHaveLength(2);
    expect(tables.jobs[0].status).toBe("dead_letter");
    expect(tables.jobs[1]).toMatchObject({ type: "audit.score", workspace_id: workspace, payload: { auditRunId: run, prospectId: prospect }, idempotency_key: scoreJobIdempotencyKey(run, AUDIT_SCORE_VERSION) });
    expect(observations.slice(1)).toEqual(unchanged);
    expect(network).not.toHaveBeenCalled();
  });

  it("can score blocked or empty runs and preserves prior terminal failures", async () => {
    for (const observations of [[], [{ ...parent, strategy: "mobile", status: "failed", error_code: "timeout" }]]) {
      const { client, tables } = fixture();
      tables.website_audit_runs[0].status = "blocked";
      const stored = structuredClone(observations);
      tables.website_performance_observations = observations;
      expect(await recoverPerformanceJob(client, workspace, jobId)).toBe("queued");
      expect(observations).toEqual(stored);
      expect(tables.jobs[1].type).toBe("audit.score");
    }
  });

  it("rejects stale, forged, foreign, live, completed and previously scored work without writes", async () => {
    for (const patch of [
      { workspace_id: other }, { type: "audit.score" }, { status: "running" }, { status: "completed" },
      { idempotency_key: "wrong" }, { payload: { auditRunId: run, prospectId: other } }, { payload: { auditRunId: "malformed" } },
    ]) {
      const { client, tables } = fixture();
      Object.assign(tables.jobs[0], patch);
      const before = structuredClone(tables);
      expect(await recoverPerformanceJob(client, workspace, jobId)).toBe("ignored");
      expect(tables).toEqual(before);
    }
    const { client, tables } = fixture();
    tables.website_audit_scores.push({ ...parent, scoring_version: AUDIT_SCORE_VERSION });
    const before = structuredClone(tables);
    expect(await recoverPerformanceJob(client, workspace, jobId)).toBe("scored");
    expect(tables).toEqual(before);
  });

  it("keeps ordinary leases available after scan failure, logs safely and avoids claims when out of time", async () => {
    const { client, faults, rpc } = fixture();
    admin.mockReturnValue(client);
    faults.scanUnavailable = true;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runJobBatch({ workerId: "fixture" })).toMatchObject({ errors: [{ type: "audit.performance" }] });
    expect(rpc.mock.calls.map(([name]) => name)).toContain("claim_jobs");
    expect(JSON.stringify(log.mock.calls)).toContain("audit.performance_recovery_pending");
    expect(JSON.stringify(log.mock.calls)).not.toContain("private internal error");
    rpc.mockClear();
    expect(await runJobBatch({ workerId: "fixture", timeBudgetMs: 0 })).toMatchObject({ claimed: 0 });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("claim_jobs");
  });
});
