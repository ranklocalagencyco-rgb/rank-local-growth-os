import { callSheet, proposalInputs, readSalesBoard, workList } from "@/pipeline/sales";
import { parseControl } from "@/pipeline/controls";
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

describe("sales priorities and evidence", () => {
  const scope = uuid(2);
  function salesFixture() {
    const snapshot = sample();
    const card = snapshot.cards[0];
    const key = { prospect: card.prospect_id, draft: draftId(card.interest.research), anchor: card.interest.review };
    const details = { due: "2026-11-08", budget: "", timing: "", decision: "Owner", transcript: "Private transcript", problem: "Missed calls" };
    const handoff = { ...key, kind: "handoff", due: "2026-11-08T09:00:00Z", details };
    const won = { ...key, kind: "won", due: null, details: {} };
    const proposalCard = { ...card, outcome: "proposal", goal: result.goal, notes: result.notes, next_step: result.next };
    const board = { snapshot: { ...snapshot, cards: [proposalCard] }, held: false, won: 1, lost: 0, actions: [handoff, won] };
    return { board, handoff, won, key };
  }
  it("keeps an overdue next action visible after winning until the owner completes it", () => {
    const { board, won } = salesFixture();
    const active = readSalesBoard(board, scope, now, 90);
    expect(active.metrics.won).toBe(1);
    expect(workList(active.rows, now)).toMatchObject([{ title: "Review scope", status: "Due" }]);
    expect(workList(active.rows, new Date("2026-11-08T08:59:59Z"))[0].status).toBe("Scheduled");
    board.actions.push({ ...won, kind: "done" });
    expect(workList(readSalesBoard(board, scope, now, 90).rows, now)).toEqual([]);
  });
  it("uses evidence in the call sheet and only confirmed fields for proposals", () => {
    const { board } = salesFixture();
    const [row] = readSalesBoard(board, scope, now, 90).rows;
    expect(callSheet(row)).toContain("dedicated contact page");
    expect(callSheet(row)).toContain("Bangkok");
    expect(callSheet(row)).not.toContain(result.notes);
    expect(proposalInputs(row)).toMatchObject({ problem_summary: ["Missed calls"], commercial_notes: [],
      risks: [], agreed_goals: ["More calls"], commercial_approval_required: true });
    expect(JSON.stringify([proposalInputs(row),callSheet(row)])).not.toContain("Private transcript");
  });
  it("orders overdue work before calls and does not assume a missed call took place", () => {
    const { board } = salesFixture();
    const [row] = readSalesBoard(board, scope, now, 90).rows;
    const call = { ...row, prospectId: uuid(40), start: "2026-11-08T10:00:00Z", result: null, handoff: undefined, closed: undefined };
    expect(workList([call, row], now).map(i => i.title)).toEqual(["Review scope","Check the call outcome"]);
    expect(proposalInputs(call)).toBeNull();
    expect(callSheet({ ...call, start: null })).toBeNull();
  });
  it("rejects contradictory states, invalid fields and mismatched or stale actions", () => {
    const { board, won, handoff } = salesFixture();
    for (const change of [
      { held: true }, { lost: 1 }, { actions: [won] }, { actions: [handoff,won,{ ...won,kind: "lost" }] },
      { actions: [{ ...handoff, due: "2026-11-08T09:01:00Z" }] }, { actions: [{ ...handoff, draft: uuid(55) }] },
      { actions: [{ ...handoff, details: { ...handoff.details, scope: "x".repeat(401) } }] },
      { actions: [{ ...handoff, details: { ...handoff.details, price: "binding" } }] },
    ]) expect(() => readSalesBoard({ ...board, ...change },scope,now,90)).toThrow();
    const answer = { ...won, kind: "answer", anchor: uuid(55), details: { body: "Stale" } };
    expect(() => readSalesBoard({ ...board, snapshot: sample(), actions: [answer] },scope,now,90)).toThrow();
  });
  it("shows only anonymous counts while held and hides expired research", () => {
    const { board } = salesFixture();
    const snapshot = { ...board.snapshot, cards: [{ prospect_id: uuid(1) }] };
    expect(readSalesBoard({ ...board, snapshot, held: true, actions: [] },scope,now,90)).toMatchObject({
      rows: [], held: true, paused: 1, metrics: { won: 1 },
    });
    expect(readSalesBoard(board,scope,new Date("2027-05-01"),90).rows).toEqual([]);
  });
  it("accepts older handoffs and checks summer time in London", () => {
    const { board, handoff } = salesFixture();
    const details = { budget: "", timing: "", decision: "", transcript: "", due: "2027-07-01" };
    const summer = { ...handoff, details, due: "2027-07-01T08:00:00Z" };
    expect(readSalesBoard({ ...board, actions: [summer], won: 0 },scope,now,90).rows[0].handoff?.details).toEqual(details);
    const fields = new FormData();
    for (const [key,value] of Object.entries({ ...details, kind: "handoff", anchor: ids.reviewId })) fields.set(key,value);
    expect(parseControl(fields)?.kind).toBe("handoff");
    fields.set("risks","x".repeat(401));
    expect(parseControl(fields)).toBeNull();
  });
  it.each([{ minutes: 7 }, { meeting: null }, { notes: "unexpected" }])("rejects incomplete meeting data %j", change => {
    const data = sample();
    expect(() => readBoard({ ...data, cards: [{ ...data.cards[0], ...change }] },scope,now,90)).toThrow();
  });
});
