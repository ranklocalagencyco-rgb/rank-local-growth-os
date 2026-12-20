import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readOwnerAccess } from "@/auth/session";
import { getAuditReportData } from "@/data/audit-report";
import { getProspectAuditDetail } from "@/data/audit";
import { getResearch, recordResearch } from "@/data/research";
import { getQualification, getQualificationQueue, recordQualification } from "@/data/qualification";
import { getCampaigns, getProspectDetail, getProspects } from "@/data/crm";
import { createCampaign, createProspect } from "@/data/crm-writes";
import { getCampaignDetail, getCandidateCounts } from "@/data/discovery";
import { requestDiscoveryRun } from "@/discovery/run";
import { requestPerformanceAndScore, requestWebsiteAudit } from "@/audit/run";
import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import { performanceJobIdempotencyKey, scoreJobIdempotencyKey } from "@/audit/follow-up";
import { safeReturnPath } from "@/domain/workspaces";
import HomePage from "../../app/page";
import CampaignsPage from "../../app/campaigns/page";
import CampaignDetailPage from "../../app/campaigns/[id]/page";
import ProspectsPage from "../../app/prospects/page";
import ProspectDetailPage from "../../app/prospects/[id]/page";
import AuditReportPage from "../../app/audits/[auditRunId]/report/page";
import { createCampaignAction } from "../../app/campaigns/actions";
import * as campaignActions from "../../app/campaigns/[id]/actions";
import { createProspectAction } from "../../app/prospects/actions";
import { approveResearchAction, generateResearchAction, rejectResearchAction, calculateOpportunityAction, saveVerificationAction, suppressProspectAction, runPerformanceAndScoreAction, runWebsiteAuditAction } from "../../app/prospects/[id]/actions";
import { isCurrentOwnerSession, signIn, signOut } from "../../app/login/actions";

const mock = vi.hoisted(() => ({
  admin: vi.fn(), claims: vi.fn(), identity: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), clear: vi.fn(), invalidate: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getSupabaseAdminClient: mock.admin }));
vi.mock("../../utils/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: mock.claims, getUser: mock.identity, signInWithPassword: mock.signIn, signOut: mock.signOut } }),
  clearSessionCookies: mock.clear,
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error("redirect " + location); } }));
vi.mock("next/cache", () => ({ revalidatePath: mock.invalidate }));

const id = (n: number) => "11111111-1111-4111-8111-" + String(n).padStart(12, "0");
const a = id(1), b = id(2), user = id(3), session = id(4);
const campaign = id(5), prospect = id(6), run = id(7), foreign = id(8), missing = id(9);
const claims = { sub: user, session_id: session, role: "authenticated", is_anonymous: false };
const member = { workspace_id: a, user_id: user, status: "active", role: "owner" };
const active = { id: user, email_confirmed_at: "2026-01-01T00:00:00Z" };
const rpc = vi.fn();
const requestId = id(20);
const requests = () => rpc.mock.calls.filter(([fn]) => fn === "enqueue_run_request").map(([, args]) => args);

// Mock the RPC boundary only. The rollback suite in supabase/tests/021 exercises the writes.
function requestRpc(name: string, args: Record<string, string>) {
  if (name === "is_active_owner_session") return { data: true, error: null };
  if (name !== "enqueue_run_request") throw new Error("Unexpected RPC");
  const { p_kind: type, p_target_id: target, p_run_id: runId, p_workspace_id: workspace_id } = args;
  const payload = type === "audit.run" ? { prospectId: target, auditRunId: runId } : { campaignId: target, campaignRunId: runId };
  return { data: { job: { id: id(90), type, workspace_id, payload, idempotency_key: type + ":" + runId }, deduplicated: false }, error: null };
}

function refuseRequest(code: string) {
  rpc.mockImplementation((name: string, args: Record<string, string>) => name === "enqueue_run_request"
    ? { data: null, error: { code, message: "private database detail" } } : requestRpc(name, args));
}
type Row = Record<string, unknown>;
let rows: Record<string, Row[]>;
let writes: { table: string; row: Row }[];
let reads: string[];

// Small in-memory query adapter. Deliberately no implicit workspace filter or database policy.
function from(table: string) {
  let data = rows[table] ?? [];
  const write = (row: Row) => {
    writes.push({ table, row });
    data = [{ id: id(100 + writes.length), ...row }];
    return query;
  };
  const result = () => ({ data, error: null });
  const single = () => ({ data: data.length === 1 ? data[0] : null, error: data.length > 1 ? { message: "Ambiguous" } : null });
  const query = {
    select: () => { reads.push(table); return query; },
    eq: (key: string, value: unknown) => { data = data.filter((row) => row[key] === value); return query; },
    in: (key: string, values: unknown[]) => { data = data.filter((row) => values.includes(row[key])); return query; },
    order: () => query,
    limit: (n: number) => { data = data.slice(0, n); return query; },
    insert: write, upsert: write, update: write, single, maybeSingle: single,
    then: (resolve: (value: ReturnType<typeof result>) => void) => resolve(result()),
  };
  return query;
}

function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.stubEnv("WORKSPACE_ID", a);
  vi.stubEnv("PERFORMANCE_PROVIDER", "none");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network access"); }));
  mock.claims.mockResolvedValue({ data: { claims } });
  mock.identity.mockResolvedValue({ data: { user: active } });
  mock.signIn.mockResolvedValue({ data: { session: {} } });
  mock.signOut.mockResolvedValue({ error: null });
  mock.admin.mockReturnValue({ from, rpc });
  rpc.mockImplementation(requestRpc);
  rows = {
    workspace_users: [member],
    campaigns: [{ id: campaign, workspace_id: a, target_categories: ["Test"], target_locations: ["UK"] }, { id: foreign, workspace_id: b }],
    prospects: [{ id: prospect, workspace_id: a, website_state: "verified_website", website_url: "https://test.invalid" }, { id: foreign, workspace_id: b }],
    website_audit_runs: [{ id: run, workspace_id: a, prospect_id: prospect, status: "completed" }, { id: foreign, workspace_id: b, prospect_id: foreign }],
  };
  reads = [];
  writes = [];
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("verified owner and session lifecycle", () => {
  it("logs in, checks exact user/workspace/session, rechecks tab identity and logs out locally", async () => {
    const next = "/audits/" + run + "/report";
    await expect(signIn(form({ email: "owner@example.invalid", password: "synthetic", next }))).rejects.toThrow("redirect " + next);
    expect(rpc).toHaveBeenCalledWith("is_active_owner_session", { p_user_id: user, p_workspace_id: a, p_session_id: session });
    const access = await readOwnerAccess();
    if (access.status !== "owner") throw new Error("Expected access");
    expect(access.owner).toMatchObject({ workspaceId: a, userId: user, role: "owner" });
    expect(await isCurrentOwnerSession(access.stamp)).toBe(true);
    expect(await isCurrentOwnerSession("different")).toBe(false);
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await isCurrentOwnerSession(access.stamp)).toBe(false);
    await expect(signOut()).rejects.toThrow("redirect /login?reason=signed-out");
    expect(mock.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mock.clear).toHaveBeenCalledOnce();
    expect(mock.invalidate).toHaveBeenCalledWith("/", "layout");
  });

  it("clears cookies and reports uncertainty when revocation fails", async () => {
    mock.signOut.mockRejectedValue(new Error("private failure"));
    await expect(signOut()).rejects.toThrow("redirect /login?reason=local-signout");
    expect(mock.clear).toHaveBeenCalledOnce();
  });

  it("rejects absent, malformed, anonymous, expired and unconfirmed identities before admin reads", async () => {
    mock.claims.mockResolvedValueOnce({ data: null });
    expect((await readOwnerAccess()).status).toBe("required");
    mock.claims.mockResolvedValueOnce({ error: { status: 401 } });
    expect((await readOwnerAccess()).status).toBe("expired");
    for (const change of [{ session_id: null }, { sub: "invalid" }, { role: "anon" }, { is_anonymous: true }]) {
      mock.claims.mockResolvedValueOnce({ data: { claims: { ...claims, ...change } } });
      expect((await readOwnerAccess()).status).toBe("denied");
    }
    for (const account of [{ id: user }, { ...active, id: foreign }, { ...active, is_anonymous: true }]) {
      mock.identity.mockResolvedValueOnce({ data: { user: account } });
      expect((await readOwnerAccess()).status).toBe("denied");
    }
    mock.identity.mockResolvedValueOnce({ error: { status: 503 } });
    expect((await readOwnerAccess()).status).toBe("unavailable");
    expect(mock.admin).not.toHaveBeenCalled();
  });

  it("fails closed for missing or invalid configuration and failed membership or session checks", async () => {
    for (const value of ["", "invalid"]) {
      vi.stubEnv("WORKSPACE_ID", value);
      expect((await readOwnerAccess()).status).toBe("unavailable");
    }
    expect(mock.admin).not.toHaveBeenCalled();
    vi.stubEnv("WORKSPACE_ID", a);
    mock.admin.mockReturnValueOnce(null);
    expect((await readOwnerAccess()).status).toBe("unavailable");
    rows.workspace_users = [member, member];
    expect((await readOwnerAccess()).status).toBe("unavailable");
    rows.workspace_users = [member];
    rpc.mockResolvedValueOnce({ data: null, error: { message: "sensitive" } });
    expect((await readOwnerAccess()).status).toBe("unavailable");
    rpc.mockResolvedValueOnce({ data: false });
    expect((await readOwnerAccess()).status).toBe("expired");
    expect(writes).toEqual([]);
  });

  it("refuses removed, disabled, non-owner, foreign and mismatched members and clears a denied login", async () => {
    for (const record of [null, { status: "disabled" }, { role: "analyst" }, { role: "operator" }, { workspace_id: b }, { user_id: foreign }]) {
      rows.workspace_users = record ? [{ ...member, ...record }] : [];
      expect((await readOwnerAccess()).status).toBe("denied");
    }
    await expect(signIn(form({ email: "denied@example.invalid", password: "synthetic" }))).rejects.toThrow("redirect /login?reason=denied");
    expect(mock.signOut).toHaveBeenCalledOnce();
    expect(mock.clear).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses generic credential and availability errors and returns only to known internal page paths", async () => {
    for (const unsafe of [null, "//outside.invalid", "https://outside.invalid", "/login", "/api/jobs/run", "/prospects?retry=1", "/%2f", "/campaigns/" + campaign + "/.."]) {
      expect(safeReturnPath(unsafe)).toBe("/");
    }
    const credentials = form({ email: "test@example.invalid", password: "synthetic", next: "//outside.invalid" });
    mock.signIn.mockResolvedValueOnce({ error: { status: 400 } }).mockResolvedValueOnce({ error: { status: 503 } });
    await expect(signIn(credentials)).rejects.toThrow("redirect /login?reason=credentials");
    await expect(signIn(credentials)).rejects.toThrow("redirect /login?reason=unavailable");
    await expect(signIn(credentials)).rejects.toThrow(/^redirect \/$/);
    expect(mock.clear).toHaveBeenCalledTimes(2);
  });
});

describe("every business entry point", () => {
  it("guards all six pages before any business read", async () => {
    mock.claims.mockResolvedValue({ data: null });
    const pages = [HomePage, CampaignsPage, ProspectsPage,
      () => CampaignDetailPage({ params: Promise.resolve({ id: campaign }), searchParams: Promise.resolve({}) }),
      () => ProspectDetailPage({ params: Promise.resolve({ id: prospect }), searchParams: Promise.resolve({}) }),
      () => AuditReportPage({ params: Promise.resolve({ auditRunId: run }) }),
    ];
    for (const page of pages) await expect(page()).rejects.toThrow("redirect /login?reason=required");
    expect(reads).toEqual([]);
  });

  it("denies stale form actions and direct data calls without reads, writes, events or jobs", async () => {
    const data = form({ campaignId: campaign, prospectId: prospect, name: "Test", displayName: "Test" });
    expect((await readOwnerAccess()).status).toBe("owner");
    rpc.mockResolvedValue({ data: false, error: null });
    for (const action of [createCampaignAction, campaignActions.runDiscoveryAction, createProspectAction, runWebsiteAuditAction, runPerformanceAndScoreAction, approveResearchAction, generateResearchAction, rejectResearchAction, saveVerificationAction, calculateOpportunityAction, suppressProspectAction, createCampaign, createProspect]) {
      await expect(action(data)).rejects.toThrow("redirect /login?reason=expired");
    }
    for (const direct of [() => getResearch(prospect), () => recordResearch("generate", data), getCampaigns, getProspects, getQualificationQueue, () => getQualification(prospect), () => recordQualification("score", data), () => getCampaignDetail(campaign), () => getCandidateCounts([campaign]), () => getProspectDetail(prospect),
      () => getProspectAuditDetail(prospect), () => getAuditReportData(run), () => requestDiscoveryRun(campaign), () => requestWebsiteAudit(prospect), () => requestPerformanceAndScore(prospect)]) {
      await expect(direct()).rejects.toThrow("redirect /login?reason=expired");
    }
    expect(campaignActions).not.toHaveProperty("processJobsNowAction");
    expect(new Set(reads)).toEqual(new Set(["workspace_users"]));
    expect(writes).toEqual([]);
  });

  it("gives identical foreign and missing results and never inspects children or writes for either", async () => {
    expect(await getCampaignDetail(foreign)).toEqual(await getCampaignDetail(missing));
    expect(await getProspectDetail(foreign)).toEqual(await getProspectDetail(missing));
    expect(await getProspectAuditDetail(foreign)).toEqual(await getProspectAuditDetail(missing));
    expect(await getAuditReportData(foreign)).toEqual(await getAuditReportData(missing));
    for (const value of [foreign, missing]) {
      await expect(requestDiscoveryRun(value)).rejects.toThrow("Campaign not found in this workspace.");
      await expect(requestWebsiteAudit(value)).rejects.toThrow("Prospect not found in this workspace.");
      await expect(requestPerformanceAndScore(value)).rejects.toThrow("Prospect not found in this workspace.");
    }
    expect(new Set(reads)).toEqual(new Set(["workspace_users", "campaigns", "prospects", "website_audit_runs"]));
    expect(writes).toEqual([]);
  });

  it("filters lists, related evidence and print data by workspace and parent", async () => {
    expect((await getCampaigns()).map((row) => row.id)).toEqual([campaign]);
    expect((await getProspects()).map((row) => row.id)).toEqual([prospect]);
    const page = { id: id(11), workspace_id: a, prospect_id: prospect, audit_run_id: run };
    const related = [page, { ...page, workspace_id: b }, { ...page, prospect_id: foreign }, { ...page, audit_run_id: foreign }];
    for (const table of ["website_audit_pages", "website_audit_findings", "website_performance_observations"]) rows[table] = related;
    rows.discovery_candidates = [{ workspace_id: a, campaign_id: campaign }, { workspace_id: b, campaign_id: campaign }];
    rows.activity_events = [{ workspace_id: a, prospect_id: prospect }, { workspace_id: b, prospect_id: prospect }];
    expect((await getCandidateCounts([campaign])).get(campaign)).toBe(1);
    expect((await getCampaignDetail(campaign)).candidates).toHaveLength(1);
    expect((await getProspectDetail(prospect)).activity).toHaveLength(1);
    expect(await getProspectAuditDetail(prospect)).toMatchObject({ pages: [page], findings: [page], performance: [page] });
    expect(await getAuditReportData(run)).toMatchObject({ status: "ok", data: { pages: [page], findings: [page], observations: [page] } });
    rows.prospects = [];
    expect(await getAuditReportData(run)).toEqual({ status: "not_found" });
    expect(writes).toEqual([]);
  });

  it("rejects stale score and retry submissions without falling back to a previous completed audit", async () => {
    rows.website_audit_runs.unshift({ id: id(50), workspace_id: a, prospect_id: prospect, status: "failed" });
    await expect(runPerformanceAndScoreAction(form({ prospectId: prospect, auditRunId: run }))).rejects.toThrow("error=");
    await expect(requestPerformanceAndScore(prospect)).rejects.toThrow("no completed website audit");
    refuseRequest("P2103");
    await expect(runWebsiteAuditAction(form({ prospectId: prospect, retryOf: run, requestId }))).rejects.toThrow("newer+audit");
    await expect(requestWebsiteAudit(prospect, foreign)).rejects.toThrow("newer audit");
    expect(writes).toEqual([]);
  });

  it("queues a fresh audit for an eligible failure but rejects a second request while active", async () => {
    rows.website_audit_runs[0].status = "failed";
    await expect(runWebsiteAuditAction(form({ prospectId: prospect, retryOf: run, requestId }))).rejects.toThrow("notice=");
    expect(requests()).toMatchObject([{ p_kind: "audit.run", p_target_id: prospect, p_details: { retryOf: run } }]);
    refuseRequest("P2104");
    await expect(requestWebsiteAudit(prospect, run)).rejects.toThrow("not eligible");
    refuseRequest("P2102");
    await expect(requestWebsiteAudit(prospect)).rejects.toThrow("already queued");
    expect(writes).toEqual([]);
  });

  it("does not resubmit active or finished provider work and reads only this prospect's follow-up jobs", async () => {
    const payload = { auditRunId: run, prospectId: prospect };
    const job = { id: id(51), workspace_id: a, type: "audit.performance", status: "failed", payload, idempotency_key: performanceJobIdempotencyKey(run) };
    rows.jobs = [{ ...job, workspace_id: b }, { ...job, payload: { ...payload, prospectId: foreign } }, job];
    expect((await getProspectAuditDetail(prospect)).performanceJob).toEqual(job);
    await expect(requestPerformanceAndScore(prospect, run)).rejects.toThrow("in progress");
    expect(writes).toEqual([]);
    job.status = "completed";
    vi.stubEnv("PERFORMANCE_PROVIDER", "pagespeed");
    await requestPerformanceAndScore(prospect, run);
    expect(writes).toHaveLength(1);
    expect(writes[0].row).toMatchObject({ type: "audit.score", workspace_id: a, payload, idempotency_key: scoreJobIdempotencyKey(run, AUDIT_SCORE_VERSION) });
    rows.jobs.push({ ...writes[0].row, status: "queued" });
    await expect(requestPerformanceAndScore(prospect, run)).rejects.toThrow("Scoring in progress");
    expect(writes).toHaveLength(1);
  });

  it("uses the verified owner and workspace for creates, requests, events and queued jobs", async () => {
    const data = form({ name: "Synthetic", displayName: "Synthetic", workspaceId: b, userId: foreign, campaignId: campaign, prospectId: prospect, requestId });
    await createCampaignAction(data);
    await createProspectAction(data);
    for (const action of [campaignActions.runDiscoveryAction, runWebsiteAuditAction, runPerformanceAndScoreAction]) {
      await expect(action(data)).rejects.toThrow("notice=");
    }
    expect(requests()).toMatchObject([
      { p_kind: "discovery.run", p_workspace_id: a, p_owner_id: user, p_target_id: campaign, p_details: { units: 1 } },
      { p_kind: "audit.run", p_workspace_id: a, p_owner_id: user, p_target_id: prospect, p_details: { domain: "test.invalid" } },
    ]);
    expect(writes.filter(({ table }) => table === "jobs")).toHaveLength(1); // Score only
    expect(writes.filter(({ table }) => ["activity_events", "domain_events"].includes(table))).toEqual([]);
    for (const { table, row } of writes) {
      if (row.job_id) continue;
      expect(row.workspace_id).toBe(a);
      if (table === "campaigns") expect(row.created_by).toBe(user);
      if (table === "activity_events") expect(row.actor_id).toBe(user);
      if (table.endsWith("_runs")) expect(row.requested_by).toBe(user);
    }
  });

  it("keeps the same scoped IDs across a lost response and separates new requests", async () => {
    await requestDiscoveryRun(campaign, requestId);
    await requestDiscoveryRun(campaign, requestId);
    await requestDiscoveryRun(campaign, id(21));
    await requestWebsiteAudit(prospect, undefined, requestId);
    const [first, repeat, next, audit] = requests();
    expect(repeat).toMatchObject({ p_run_id: first.p_run_id, p_activity_id: first.p_activity_id });
    expect(new Set([first.p_run_id, next.p_run_id, audit.p_run_id]).size).toBe(3);
    expect(writes).toEqual([]);
  });

  it("fails closed on invalid receipts, database errors and missing submission IDs", async () => {
    await expect(campaignActions.runDiscoveryAction(form({ campaignId: campaign }))).rejects.toThrow("error=");
    await expect(runWebsiteAuditAction(form({ prospectId: prospect, requestId: "bad" }))).rejects.toThrow("error=");
    expect(requests()).toEqual([]);
    rpc.mockResolvedValue({ data: true, error: null });
    await expect(requestDiscoveryRun(campaign)).rejects.toThrow("Unable to confirm");
    refuseRequest("23514");
    await expect(requestWebsiteAudit(prospect)).rejects.toThrow("Unable to confirm");
    await expect(campaignActions.runDiscoveryAction(form({ campaignId: campaign, requestId }))).rejects.toThrow("Unable+to+confirm");
    expect(writes).toEqual([]);
  });
});
