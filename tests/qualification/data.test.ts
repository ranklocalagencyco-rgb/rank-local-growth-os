import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getQualification, getQualificationQueue, QualificationUnavailable, recordQualification } from "@/data/qualification";
import { now, prospect, uuid, withScore } from "./fixture";

const mock = vi.hoisted(() => ({ owner: vi.fn(), rpc: vi.fn() }));
vi.mock("@/auth/session", () => ({ requireOwner: mock.owner }));

const row = prospect();
const owner = { client: { rpc: mock.rpc }, workspaceId: row.workspace_id, userId: uuid(99) };
function form(input: Record<string, string> = {}) {
  const values = new FormData();
  for (const [key, value] of Object.entries({ prospectId: row.id, revision: row.revision, ...input })) values.set(key, value);
  return values;
}

const proof = {
  entityType: "limited_company", tradingStatus: "active", clientStatus: "prospect", serviceFit: "website",
  territoryFit: "inside", contactRoute: "phone", sourceType: "operator", sourceReference: " REF-100 ", observedOn: "2026-11-08",
};
const page = (...records: unknown[]) => ({ data: records.map((snapshot) => ({ snapshot })), error: null });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("QUALIFICATION_FRESHNESS_DAYS", "90");
  mock.owner.mockReset().mockResolvedValue(owner);
  mock.rpc.mockReset().mockImplementation(async (name) => {
    if (name === "qualification_snapshot") return page(row);
    if (name === "record_qualification") return { data: "saved", error: null };
    throw new Error("Unexpected call");
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("owner-only qualification reads", () => {
  it("walks a backend cap smaller than the requested page size without dropping a tail beyond 1,000", async () => {
    const records = Array.from({ length: 1001 }, (_, i) => ({ ...row, id: uuid(i + 1), suppressed: i === 1000 }));
    mock.rpc.mockImplementation(async (name, args) => {
      expect(name).toBe("qualification_snapshot");
      expect(args).toMatchObject({ p_workspace_id: row.workspace_id, p_freshness_days: 90, p_score_version: "opportunity-score/v1" });
      return page(...records.filter((r) => !args.p_after || r.id > args.p_after).slice(0, 70));
    });
    const rows = await getQualificationQueue();
    expect(rows).toHaveLength(1001);
    expect(rows[1000].assessment.reason).toBe("suppressed");
    expect(mock.rpc).toHaveBeenCalledTimes(16);
  });

  it("rejects repeated pages, unavailable checks, mixed workspaces and missing safety flags", async () => {
    await expect(getQualificationQueue()).rejects.toThrow(QualificationUnavailable);
    for (const response of [page({ ...row, workspace_id: uuid(30) }), page({ ...row, suppressed: undefined }),
      page({ ...row, duplicate: null }), { data: [], error: { message: "private details" } }]) {
      mock.rpc.mockResolvedValueOnce(response);
      await expect(getQualificationQueue()).rejects.toThrow(QualificationUnavailable);
    }
    mock.rpc.mockResolvedValueOnce(page());
    await expect(getQualification(row.id)).resolves.toBeNull();
    await expect(getQualification(uuid(100))).rejects.toThrow(QualificationUnavailable);
  });
});

describe("review decisions", () => {
  it("sends validated owner evidence, defaults missing duration to unknown and normalises the reference", async () => {
    await expect(recordQualification("verify", form(proof))).resolves.toBe("verified");
    expect(mock.rpc).toHaveBeenLastCalledWith("record_qualification", expect.objectContaining({
      p_values: { ...proof, establishedTrading: "unknown", companyNumber: "", sourceReference: "REF-100" },
    }));
    await expect(recordQualification("verify", form({ ...proof, establishedTrading: "yes" }))).resolves.toBe("verified");
    expect(mock.rpc.mock.calls.at(-1)?.[1].p_values.establishedTrading).toBe("yes");
  });

  it("rejects stale revisions, foreign parents, ambiguous fields and invalid evidence without writes", async () => {
    await expect(recordQualification("score", form({ revision: "b".repeat(64) }))).resolves.toBe("stale");
    mock.rpc.mockResolvedValueOnce(page());
    await expect(recordQualification("score", form({ prospectId: uuid(7) }))).resolves.toBe("blocked");
    const duplicate = form(proof);
    duplicate.append("sourceType", "companies_house");
    await expect(recordQualification("verify", duplicate)).resolves.toBe("invalid");
    const invalid: Record<string, string>[] = [{ companyNumber: "87654321" }, { companyNumber: "x" }, { observedOn: "2026-11-09" },
      { observedOn: "2026-02-30" }, { tradingStatus: "invented" }, { sourceReference: "<private>" }, { sourceReference: "x@example.invalid" }];
    for (const change of invalid) {
      await expect(recordQualification("verify", form({ ...proof, ...change }))).resolves.toBe("invalid");
    }
    mock.rpc.mockResolvedValueOnce(page({ ...row, has_phone: false }));
    await expect(recordQualification("verify", form(proof))).resolves.toBe("invalid");
    expect(mock.rpc.mock.calls.every(([name]) => name === "qualification_snapshot")).toBe(true);
  });

  it("recomputes from the current server policy and verified workspace, never browser-supplied scores or identity", async () => {
    const submission = form({ total: "100", actorId: uuid(8), workspaceId: uuid(9), version: "forged", freshnessDays: "365" });
    await expect(recordQualification("score", submission)).resolves.toBe("scored");
    const mutation = mock.rpc.mock.calls[1];
    expect(mutation[0]).toBe("record_qualification");
    expect(mutation[1]).toMatchObject({
      p_owner_id: owner.userId, p_workspace_id: owner.workspaceId, p_prospect_id: row.id, p_operation: "score",
      p_revision: row.revision, p_values: { version: "opportunity-score/v1", total: 67, freshnessDays: 90 },
    });
    expect(mutation[1].p_values.contributions).toHaveLength(5);
    await recordQualification("score", form());
    expect(mock.rpc.mock.calls[3]).toEqual(mutation);
  });

  it("rechecks positive decisions and fails closed for an earlier suppression, expired ownership or a lost response", async () => {
    for (const operation of ["suppress", "verify", "score"] as const) {
      mock.rpc.mockResolvedValueOnce(page({ ...row, suppressed: true }));
      await expect(recordQualification(operation, form(proof))).resolves.toBe("blocked");
    }
    mock.rpc.mockResolvedValueOnce(page(withScore(row)));
    await expect(recordQualification("score", form())).resolves.toBe("unchanged");
    mock.rpc.mockResolvedValueOnce(page({ ...row, review: { ...row.review, source_type: "companies_house" } }));
    await expect(recordQualification("score", form())).resolves.toBe("blocked");
    expect(mock.rpc.mock.calls).toHaveLength(5);
    mock.rpc.mockResolvedValueOnce(page(row)).mockResolvedValueOnce({ data: "stale", error: null });
    await expect(recordQualification("score", form())).resolves.toBe("stale");
    mock.rpc.mockRejectedValueOnce(new Error("Sensitive server exception"));
    await expect(recordQualification("score", form())).resolves.toBe("unavailable");
    mock.owner.mockRejectedValueOnce(new Error("denied"));
    await expect(recordQualification("score", form())).rejects.toThrow("denied");
  });

  it("requires explicit confirmation and stores only an allowed suppression reason", async () => {
    await expect(recordQualification("suppress", form({ reason: "opt_out" }))).resolves.toBe("confirmation");
    await expect(recordQualification("suppress", form({ reason: "other", confirmSuppression: "yes" }))).resolves.toBe("confirmation");
    await expect(recordQualification("suppress", form({ reason: "do_not_contact", confirmSuppression: "yes", note: "private" }))).resolves.toBe("suppressed");
    expect(mock.rpc).toHaveBeenLastCalledWith("record_qualification", expect.objectContaining({ p_values: { reason: "do_not_contact" } }));
  });
});
