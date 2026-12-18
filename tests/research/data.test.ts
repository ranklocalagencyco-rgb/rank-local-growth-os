import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getResearch, recordResearch } from "@/data/research";
import { draftId, type ResearchSnapshot } from "@/research/model";
import { now, uuid } from "../qualification/fixture";
import { eligible, pending } from "./fixture";

const mock = vi.hoisted(() => ({ owner: vi.fn(), rpc: vi.fn() }));
vi.mock("@/auth/session", () => ({ requireOwner: mock.owner }));

const owner = { client: { rpc: mock.rpc }, workspaceId: uuid(2), userId: uuid(99) };
const id = uuid(1);
const response = (row: ResearchSnapshot) => ({ data: [{ snapshot: row }], error: null });
const saved = { data: "saved", error: null };

function form(row: ResearchSnapshot, review = false) {
  const data = new FormData();
  data.set("prospectId", id);
  data.set("revision", row.revision);
  if (review) data.set("draftId", draftId(row));
  return data;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("QUALIFICATION_FRESHNESS_DAYS", "90");
  mock.owner.mockReset().mockResolvedValue(owner);
  mock.rpc.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("on-demand internal drafts", () => {
  it("uses the verified owner and workspace, generates once and reuses the exact package at approval", async () => {
    const row = eligible();
    mock.rpc.mockResolvedValueOnce(response(row)).mockResolvedValueOnce(saved);
    expect(await recordResearch("generate", form(row))).toBe("saved");
    expect(mock.rpc.mock.calls[0]).toEqual(["research_snapshot", {
      p_workspace_id: owner.workspaceId, p_prospect_id: id, p_freshness_days: 90,
      p_score_version: "opportunity-score/v1", p_research_version: "research/v1",
    }]);
    const [rpc, create] = mock.rpc.mock.calls[1];
    expect(rpc).toBe("record_research");
    expect(create).toMatchObject({
      p_operation: "generate", p_owner_id: owner.userId, p_draft_id: draftId(row), p_revision: row.revision,
      p_values: { provider: "local", model: "mock-selector/v1", validation_status: "pass" },
    });
    const next = pending();
    mock.rpc.mockResolvedValueOnce(response(next)).mockResolvedValueOnce(response(next)).mockResolvedValueOnce(saved);
    expect(await recordResearch("generate", form(next))).toBe("unchanged");
    expect(await recordResearch("approve", form(next, true))).toBe("saved");
    expect(mock.rpc.mock.calls[4]).toEqual(["record_research", { ...create, p_operation: "approve" }]);
    expect(mock.rpc.mock.calls).toHaveLength(5);
  });

  it("blocks forged form fields, duplicate parameters and mismatched drafts without taking a decision", async () => {
    const row = pending();
    mock.rpc.mockResolvedValue(response(row));
    const action = form(row, true);
    action.set("draftId", uuid(55));
    expect(await recordResearch("approve", action)).toBe("blocked");
    for (const name of ["revision", "prospectId", "body_text", "workspaceId", "claims", "validation_status"]) {
      const submission = form(row, true);
      submission.append(name, "invented");
      expect(await recordResearch("approve", submission)).toBe("blocked");
    }
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });

  it("fails closed on foreign or missing rows, mixed scopes and RPC errors", async () => {
    const row = pending();
    for (const result of [{ data: [], error: null }, { data: null, error: { message: "private" } },
      response({ ...row, qualification: { ...row.qualification, id: uuid(55) } }),
      response({ ...row, qualification: { ...row.qualification, workspace_id: uuid(44) } })]) {
      mock.rpc.mockResolvedValue(result);
      expect(await getResearch(id)).toEqual({ status: "unavailable" });
      expect(await recordResearch("reject", form(row, true))).toBe("unavailable");
    }
    expect(mock.rpc.mock.calls.every(([name]) => name === "research_snapshot")).toBe(true);
  });

  it("compares the full saved package before both display and approval", async () => {
    const row = pending();
    row.draft!.body_text = "An unsupported claim";
    mock.rpc.mockResolvedValue(response(row));
    expect(await getResearch(id)).toEqual({ status: "invalid" });
    expect(await recordResearch("approve", form(row, true))).toBe("blocked");
    expect(mock.rpc.mock.calls).toHaveLength(2);
  });

  it("withholds previous approval after a policy, freshness or suppression change", async () => {
    const row = pending();
    row.review = { draft_id: draftId(row), decision: "approved_internal" };
    mock.rpc.mockResolvedValue(response(row));
    expect(await getResearch(id)).toMatchObject({ status: "approved_internal" });
    vi.stubEnv("QUALIFICATION_FRESHNESS_DAYS", "30");
    expect(await getResearch(id)).toEqual({ status: "blocked" });
    vi.stubEnv("QUALIFICATION_FRESHNESS_DAYS", "90");
    vi.setSystemTime(new Date("2027-02-28"));
    expect(await getResearch(id)).toEqual({ status: "blocked" });
    vi.setSystemTime(now);
    row.qualification.suppressed = true;
    expect(await getResearch(id)).toEqual({ status: "blocked" });
    expect(await recordResearch("approve", form(row, true))).toBe("blocked");
  });

  it("makes a rejection final across score changes and never exposes rejected text", async () => {
    const row = pending();
    mock.rpc.mockResolvedValueOnce(response(row)).mockResolvedValueOnce(saved);
    expect(await recordResearch("reject", form(row, true))).toBe("saved");
    row.review = { draft_id: draftId(row), decision: "rejected" };
    mock.rpc.mockResolvedValue(response(row));
    expect(await getResearch(id)).toEqual({ status: "rejected" });
    row.revision = "c".repeat(64);
    row.draft = null;
    expect(await recordResearch("generate", form(row))).toBe("unchanged");
    row.review.decision = "approved_internal";
    expect(await getResearch(id)).toEqual({ status: "closed" });
    expect(mock.rpc.mock.calls.filter(([name]) => name === "record_research")).toHaveLength(1);
  });

  it("reports stale forms and concurrent decisions without claiming success", async () => {
    const row = pending();
    const action = form(row, true);
    action.set("revision", "d".repeat(64));
    mock.rpc.mockResolvedValueOnce(response(row)).mockResolvedValueOnce(response(row)).mockResolvedValueOnce({ data: "stale", error: null });
    expect(await recordResearch("approve", action)).toBe("stale");
    expect(await recordResearch("approve", form(row, true))).toBe("stale");
    expect(mock.rpc.mock.calls).toHaveLength(3);
  });
});
