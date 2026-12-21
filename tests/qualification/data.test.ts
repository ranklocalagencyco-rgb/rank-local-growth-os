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

describe("adding a verified business email", () => {
  const blank = { ...row, has_email: false, review: null };
  const entry = { ...proof, contactRoute: "both", primaryEmail: " Office+UK@Example.Invalid " };

  it("binds the address to dated owner evidence and a repeatable scoped request", async () => {
    mock.rpc.mockImplementation(async (name) => name === "qualification_snapshot" ? page(blank) : { data: "saved" });
    for (const primaryEmail of [entry.primaryEmail, "office+uk@example.invalid"]) {
      expect(await recordQualification("verify", form({ ...entry, primaryEmail, workspaceId: uuid(17), userId: uuid(18) }))).toBe("verified");
    }
    expect(mock.rpc.mock.calls[1]).toEqual(mock.rpc.mock.calls[3]);
    expect(mock.rpc.mock.calls[1]).toEqual(["record_email_verification", expect.objectContaining({
      p_workspace_id: owner.workspaceId, p_owner_id: owner.userId, p_prospect_id: row.id, p_revision: row.revision,
      p_email: "office+uk@example.invalid", p_freshness_days: 90,
      p_values: { ...proof, sourceReference: "REF-100", contactRoute: "both", companyNumber: "", establishedTrading: "unknown" },
    })]);
  });

  it("prevents a real address from occupying the only email slot in the mail sandbox", async () => {
    vi.stubEnv("MAIL_FIXTURES", "on");
    mock.rpc.mockResolvedValueOnce(page(blank));
    expect(await recordQualification("verify", form({ ...entry, primaryEmail: "test@example.com" }))).toBe("fictional");
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });

  it("requires unambiguous input, a supported route and a current owner source", async () => {
    mock.rpc.mockResolvedValue(page(blank));
    for (const primaryEmail of ["a..b@example.invalid", "a@example", "@domain.invalid", "a@-x.invalid", "a@b.invalid\r\nBcc:x",
      "a".repeat(65) + "@example.invalid", "a@" + "b".repeat(64) + ".invalid"]) {
      expect(await recordQualification("verify", form({ ...entry, primaryEmail }))).toBe("emailInvalid");
    }
    for (const change of [{ sourceType: "companies_house" }, { observedOn: "2025-12-01" }, { contactRoute: "phone" }]) {
      expect(await recordQualification("verify", form({ ...entry, ...change }))).toBe("emailInvalid");
    }
    const ambiguous = form(entry);
    ambiguous.append("primaryEmail", "");
    expect(await recordQualification("verify", ambiguous)).toBe("emailInvalid");
    expect(await recordQualification("verify", form({ ...entry, primaryEmail: "" }))).toBe("invalid");
    expect(mock.rpc.mock.calls.every(([name]) => name === "qualification_snapshot")).toBe(true);
  });

  it("does not write an existing, duplicate, excluded, foreign or stale record", async () => {
    for (const record of [row, { ...blank, duplicate: true }, { ...blank, suppressed: true }, { ...blank, status: "archived" },
      { ...blank, pipeline_stage: "won" }]) {
      mock.rpc.mockResolvedValueOnce(page(record));
      expect(await recordQualification("verify", form(entry))).toBe("blocked");
    }
    mock.rpc.mockResolvedValueOnce(page({ ...blank, workspace_id: uuid(4) })).mockResolvedValueOnce(page(blank));
    expect(await recordQualification("verify", form(entry))).toBe("unavailable");
    expect(await recordQualification("verify", form({ ...entry, revision: "old" }))).toBe("stale");
    expect(mock.rpc.mock.calls.every(([name]) => name === "qualification_snapshot")).toBe(true);
  });

  it("returns only known outcomes without disclosing addresses or backend errors", async () => {
    for (const [data, result] of [["conflict", "conflict"], ["stale", "stale"], ["closed", "blocked"], ["unexpected", "blocked"]]) {
      mock.rpc.mockResolvedValueOnce(page(blank)).mockResolvedValueOnce({ data });
      expect(await recordQualification("verify", form(entry))).toBe(result);
    }
    mock.rpc.mockResolvedValueOnce(page(blank)).mockResolvedValueOnce({ data: "saved", error: { message: entry.primaryEmail } });
    expect(await recordQualification("verify", form(entry))).toBe("unavailable");
  });
});
