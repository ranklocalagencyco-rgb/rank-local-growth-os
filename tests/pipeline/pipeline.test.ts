import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pipeline, recordPipeline } from "@/data/pipeline-writes";
import { safeReturnPath } from "@/domain/workspaces";
import { meetingTime, parsePipeline, rate, readBoard } from "@/pipeline/model";
import { draftId } from "@/research/model";
import { pending } from "../research/fixture";
import { now, uuid } from "../qualification/fixture";

const mock = vi.hoisted(() => ({ owner: vi.fn(), rpc: vi.fn(), research: vi.fn(), enabled: vi.fn() }));
vi.mock("@/auth/session", () => ({ requireOwner: mock.owner }));
vi.mock("@/data/research", () => ({ getResearch: mock.research }));
vi.mock("@/data/mail-writes", () => ({ mailEnabled: mock.enabled }));

const ids = { prospectId: uuid(1), draftId: uuid(3), reviewId: uuid(4) };
const appointment = { kind: "meet", start: "2026-04-30T12:30", minutes: "30", zone: "Europe/London" };
const result = { kind: "result", meeting: uuid(8), goal: "More calls", notes: "Needs quote page", next: "Review scope", outcome: "proposal" };

function form(fields: Record<string, string | undefined> = {}) {
  const f = new FormData();
  for (const [key, value] of Object.entries({ kind: "open", ...ids, ...fields })) if (value !== undefined) f.append(key, value);
  return f;
}

function sample() {
  const research = pending();
  research.review = { draft_id: draftId(research), decision: "approved_internal" };
  return {
    workspace: uuid(2),
    metrics: { candidates: 4, resolved: 2, scored: 1, audited: 1, approved: 1, rejected: 0, sent: 1, replied: 1,
      positive: 1, opened: 1, meetings: 1, won: 0, lost: 0, failedJobs: 0, runs: 1, usd: 0.00001 },
    cards: [{ prospect_id: ids.prospectId, interest: { review: ids.reviewId, reply: "reply:interested", research },
      opportunity: uuid(7), meeting_reply: "reply:interested", meeting: uuid(8), start_at: now.toISOString(), timezone: "UTC", minutes: 30, brief_version: "brief/v1",
      outcome: null, goal: null, notes: null, next_step: null }],
  };
}

describe("private meeting board", () => {
  it("shows only the approved draft and its supported audit evidence", () => {
    const data = sample();
    const [row] = readBoard(data, uuid(2), now, 90).rows;
    expect(row.content.research_json.observation).toContain("dedicated contact page");
    expect(row.audit).toEqual(uuid(5));
    expect(row.reply).toBe("Yes, please send it.");
    expect(row.brief?.caution).toContain("Never promise");
    expect(row.brief?.focus).toContain("quote");
    expect(readBoard(data, uuid(2), new Date("2027-01-01"), 90).paused).toBe(1);
    data.cards[0].interest.research.draft!.subject = "Unverified";
    expect(readBoard(data, uuid(2), now, 90).rows).toHaveLength(0);
  });
  it("hides a held prospect while retaining historical counts", () => {
    const data = { ...sample(), cards: [{ prospect_id: uuid(1) }] };
    expect(readBoard(data, uuid(2), now, 90)).toMatchObject({ rows: [], paused: 1, metrics: { meetings: 1 } });
  });
  it("rejects partial, foreign, duplicated and unknown data", () => {
    const data = sample();
    const card = data.cards[0];
    for (const invalid of [{ ...data, workspace: uuid(4) }, { ...data, cards: [] },
      { ...data, cards: [card, card], metrics: { ...data.metrics, positive: 2 } },
      ...[{ prospect_id: uuid(4) }, { brief_version: "v2" }, { start_at: null }, { outcome: "won" }].map(change => (
        { ...data, cards: [{ ...card, ...change }] }))]) expect(() => readBoard(invalid, uuid(2), now, 90)).toThrow();
  });
  it("keeps zero denominators distinct from no conversions", () => {
    expect([rate(0, 0), rate(0, 5), rate(1, 3)]).toEqual(["—", "0%", "33.3%"]);
  });
  it("renders London summer time and a Bangkok date rollover", () => {
    expect(meetingTime("2026-07-10T18:30:00Z", "Europe/London")).toContain("19:30");
    expect(meetingTime("2026-07-10T18:30:00Z", "Asia/Bangkok")).toContain("11 Jul 2026");
    expect(safeReturnPath("/pipeline")).toBe("/pipeline");
    expect(safeReturnPath("/pipeline?x=1")).toBe("/");
  });
});

describe("manual transitions", () => {
  beforeEach(() => {
    mock.owner.mockReset().mockResolvedValue({ client: { rpc: mock.rpc }, userId: uuid(9), workspaceId: uuid(2) });
    mock.rpc.mockReset().mockResolvedValue({ data: "saved" });
    mock.research.mockReset().mockResolvedValue({ status: "approved_internal", id: ids.draftId });
    mock.enabled.mockReset().mockReturnValue(true);
    vi.stubEnv("QUALIFICATION_FRESHNESS_DAYS", "90");
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each([{}, appointment, result])("accepts a valid owner transition %j", async fields => {
    expect(await recordPipeline(form(fields))).toBe("saved");
    const { kind, ...values } = fields as Record<string, string>;
    expect(mock.rpc).toHaveBeenCalledWith("record_sandbox_pipeline", {
      p_owner_id: uuid(9), p_workspace_id: uuid(2), p_kind: kind ?? "open", p_values: values, p_draft_id: ids.draftId,
      p_review_id: ids.reviewId, p_prospect_id: ids.prospectId, p_freshness_days: 90,
    });
  });
  it.each([
    { kind: "send" }, { ownerId: uuid(2) }, { workspaceId: uuid(5) }, { notes: "wrong step" }, { draftId: "x" },
    { ...appointment, start: "2026-02-29T12:30" }, { ...appointment, zone: "GMT" }, { ...appointment, minutes: "-5" },
    { ...appointment, start: "2026-01-01T00:00Z" }, { ...result, goal: " " }, { ...result, next: "x".repeat(241) },
    { ...result, notes: "x".repeat(1201) }, { ...result, meeting: "bad" }, { ...result, outcome: "emailed" },
  ])("rejects invalid fields %j", async fields => {
    expect(await recordPipeline(form(fields))).toBe("blocked");
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("rejects duplicate IDs before writing", () => {
    const f = form();
    f.append("reviewId", ids.reviewId);
    expect(parsePipeline(f)).toBeNull();
  });
  it("fails closed outside the local sandbox and on owner denial", async () => {
    mock.enabled.mockReturnValue(false);
    expect(await pipeline()).toBeNull();
    expect(await recordPipeline(form())).toBe("blocked");
    mock.owner.mockRejectedValue(new Error("denied"));
    await expect(recordPipeline(form())).rejects.toThrow("denied");
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("rechecks qualification, approval and the exact draft on every transition", async () => {
    for (const state of [{ status: "blocked" }, { status: "approved_internal", id: uuid(11) }, { status: "rejected" }]) {
      mock.research.mockResolvedValue(state);
      for (const op of [form(), form(appointment), form(result)]) expect(await recordPipeline(op)).toBe("blocked");
    }
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("keeps transport failures and unknown replies out of user messages", async () => {
    mock.rpc.mockResolvedValueOnce({ data: "unexpected" }).mockRejectedValueOnce(new Error("private"));
    expect(await recordPipeline(form())).toBe("unavailable");
    expect(await recordPipeline(form())).toBe("unavailable");
    expect(await pipeline()).toBeNull();
  });
});
