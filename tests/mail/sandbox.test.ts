import { awaitingPositiveReview } from "@/mail/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyFixture, fixtures, parseMailForm, stopsSequence } from "@/mail/sandbox";
import { pipeline, recordPipeline } from "@/data/pipeline-writes";
import { mailbox, mailEnabled, recordMail } from "@/data/mail-writes";

const mocks = vi.hoisted(() => ({ owner: vi.fn(), research: vi.fn(), rpc: vi.fn() }));
vi.mock("@/auth/session", () => ({ requireOwner: mocks.owner }));
vi.mock("@/data/research", () => ({ getResearch: mocks.research }));

const prospectId = "cccc3333-3333-4333-8333-333333333333";
const draftId = "bbbb2222-2222-4222-8222-222222222222";
const parentId = "aaaa1111-1111-4111-8111-111111111111";
function form(fields: Record<string, string> = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ kind: "first", prospectId, draftId, ...fields })) f.append(k, v);
  return f;
}

describe("fictional inbox", () => {
  it.each([
    [fixtures.interested, "positive"], [fixtures.cost, "pricing"], [fixtures.details, "question"],
    [fixtures.decline, "negative"], [fixtures.timing, "later"], [fixtures.unclear, "ambiguous"],
    [fixtures.away, "system"], [fixtures.failed, "bounce"], [fixtures.remove, "unsubscribe"],
    [fixtures.privacy, "complaint"], ["Yes, please unsubscribe", "unsubscribe"],
    ["Don't contact us.", "unsubscribe"], ["DON’T   CONTACT ME", "unsubscribe"],
    ["Please stop emailing", "unsubscribe"], ["Stop!", "unsubscribe"],
  ])("routes %s to %s", (text, intent) => {
    const detected = classifyFixture(text);
    expect(detected).toBe(intent);
    expect(stopsSequence("reply", detected)).toBe(intent !== "system");
  });

  it("rejects duplicate fields, wrong shapes, client identity and arbitrary text", () => {
    const duplicate = form();
    duplicate.append("draftId", draftId);
    expect(parseMailForm(duplicate)).toBeNull();
    for (const invalid of [form({ workspaceId: draftId }), form({ owner: draftId }), form({ kind: "follow" }),
      form({ kind: "reply", parentId, fixture: "free text" }), form({ kind: "review", parentId, intent: "system" }),
      form({ kind: "send" }), form({ recipient: "test@example.invalid" }), form({ parentId })]) {
      expect(parseMailForm(invalid)).toBeNull();
    }
  });
});

describe("owner-only simulation", () => {
  beforeEach(() => {
    vi.stubEnv("MAIL_FIXTURES", "on");
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("SEND_MODE", "disabled");
    vi.stubEnv("APP_URL", "http://localhost:3000");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    mocks.rpc.mockReset().mockResolvedValue({ data: "saved" });
    mocks.owner.mockReset().mockResolvedValue({ workspaceId: "alpha", userId: "owner", client: { rpc: mocks.rpc } });
    mocks.research.mockReset().mockResolvedValue({ status: "approved_internal", id: draftId });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("rejects an incomplete staging target before any simulation", async () => {
    vi.stubEnv("APP_ENV", "staging");
    expect(() => mailEnabled()).toThrow("Isolated staging target required");
    await expect(recordMail(form())).rejects.toThrow("Isolated staging target required");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(["web", "private-node"])("blocks mail and meetings on valid staging %s even with fixtures on", async (runtime) => {
    vi.stubEnv("APP_ENV", "staging");
    vi.stubEnv("JOB_RUNTIME", runtime);
    vi.stubEnv("STAGING_SUPABASE_REF", "s".repeat(20));
    vi.stubEnv("PRODUCTION_SUPABASE_REF", "p".repeat(20));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://" + "s".repeat(20) + ".supabase.co");
    vi.stubEnv("AUDIT_FIXTURE_ORIGIN", "https://sample.example");
    vi.stubEnv("PERFORMANCE_PROVIDER", "none");
    expect(mailEnabled()).toBe(false);
    expect(await mailbox()).toBeNull();
    expect(await recordMail(form())).toBe("blocked");
    expect(await pipeline()).toBeNull();
    expect(await recordPipeline(form({ kind: "open", reviewId: parentId }))).toBe("blocked");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["MAIL_FIXTURES", "off"], ["APP_ENV", "production"],
    ["SEND_MODE", "sandbox"], ["SEND_MODE", "live"], ["APP_URL", "https://app.example.invalid"],
    ["NEXT_PUBLIC_SUPABASE_URL", "http://localhost.example.invalid"], ["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1@remote.invalid"],
  ])("blocks %s=%s", async (key, val) => {
    vi.stubEnv(key, val);
    expect(mailEnabled()).toBe(false);
    expect(await recordMail(form())).toBe("blocked");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("requires an approved current draft before each touch", async () => {
    mocks.research.mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "approved_internal", id: parentId });
    expect(await recordMail(form())).toBe("blocked");
    expect(await recordMail(form({ kind: "follow", parentId }))).toBe("blocked");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await recordMail(form())).toBe("saved");
    expect(mocks.rpc).toHaveBeenCalledWith("record_sandbox_mail", expect.objectContaining({
      p_owner_id: "owner", p_workspace_id: "alpha", p_draft_id: draftId, p_kind: "first",
    }));
  });
  it("keeps late objections available even if the draft is now unavailable", async () => {
    await recordMail(form({ kind: "reply", parentId, fixture: "remove" }));
    expect(mocks.research).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith("record_sandbox_mail", expect.objectContaining({
      p_parent_id: parentId, p_intent: "unsubscribe", p_fixture: "remove",
    }));
  });
  it("reports uncertainty safely and never retries automatically", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("private diagnostic"));
    expect(await recordMail(form())).toBe("unavailable");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("never shows a truncated history as a complete inbox", async () => {
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [], count: 1, error: null }) };
    mocks.owner.mockResolvedValueOnce({ workspaceId: "alpha", client: { from: () => query } });
    expect(await mailbox()).toBeNull();
    expect(query.select).toHaveBeenCalledWith(expect.any(String), { count: "exact" });
    expect(query.eq).toHaveBeenCalledWith("workspace_id", "alpha");
  });
  it("requires identity before any operation", async () => {
    mocks.owner.mockRejectedValueOnce(new Error("expired"));
    await expect(recordMail(form())).rejects.toThrow("expired");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("positive queue", () => {
  const positive = {id:"1",kind:"reply",parent_id:"first",intent:"positive"} as const;
  it("keeps a positive reply visible through an automatic response", () => {
    expect(awaitingPositiveReview([positive,{...positive,id:"2",intent:"system"}])).toBe(true);
  });
  it.each(["negative","later","unsubscribe","complaint","bounce"] as const)("removes superseded interest on %s", intent => {
    expect(awaitingPositiveReview([positive,{...positive,id:"2",intent}])).toBe(false);
  });
  it("honours manual stops and reviews while allowing a fresh positive reply", () => {
    const reviewed = {...positive,id:"2",kind:"review",parent_id:"1"} as const;
    expect(awaitingPositiveReview([positive,reviewed])).toBe(false);
    expect(awaitingPositiveReview([positive,reviewed,{...positive,id:"3"}])).toBe(true);
    expect(awaitingPositiveReview([positive,{...positive,kind:"stop",intent:null}])).toBe(false);
  });
});
