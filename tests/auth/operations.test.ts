import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as health } from "../../app/api/health/route";
import { GET, POST } from "../../app/api/jobs/run/route";
import { runJobBatch } from "@/jobs/app-registry";
import { updateSession } from "../../utils/supabase/middleware";
import { cookieName, isSessionCookie, sessionCookieOptions } from "../../utils/supabase/cookies";

const auth = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@/jobs/app-registry", () => ({ runJobBatch: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth }) }));

const machine = "synthetic-machine-credential";
const userCookie = cookieName + "=synthetic";
const url = "https://test.invalid/api/jobs/run?limit=100&budgetMs=90000";
const summary = { claimed: 0, completed: 0, continued: 0, failed: 0, deadLettered: 0, purgedCandidates: 0 };

beforeEach(() => {
  vi.stubEnv("JOB_RUNNER_SECRET", machine);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic");
  vi.mocked(runJobBatch).mockResolvedValue({ ...summary, errors: [{ jobId: "internal", type: "test", message: "private" }] });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe.each([["GET", GET], ["POST", POST]] as const)("machine-only %s", (method, handle) => {
  function request(authorization: string) {
    return new NextRequest(url, { method, headers: { authorization, cookie: userCookie, "x-worker-id": "test" } });
  }

  it("never runs jobs on the web tier even with a correct bearer", async () => {
    for (const mode of ["web", "private-node", "integrated"]) {
      vi.stubEnv("JOB_RUNTIME", mode);
      if (mode === "integrated") vi.stubGlobal("WebSocketPair", class {});
      const response = await handle(request("Bearer " + machine));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(runJobBatch).not.toHaveBeenCalled();
  });

  it("rejects cookie-only, malformed and wrong credentials without claiming work", async () => {
    for (const header of ["", machine, "Bearer other", "Bearer " + "a".repeat(machine.length), "Bearer " + "é".repeat(machine.length)]) {
      const response = await handle(request(header));
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(runJobBatch).not.toHaveBeenCalled();
  });

  it("denies missing or invalid configuration without revealing its details", async () => {
    for (const value of ["", "short"]) {
      vi.stubEnv("JOB_RUNNER_SECRET", value);
      const response = await handle(request("Bearer " + machine));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "Unavailable" });
    }
    expect(runJobBatch).not.toHaveBeenCalled();
  });

  it("accepts only a machine credential, bounds work and never checks a browser identity", async () => {
    const response = await handle(request("Bearer " + machine));
    expect(await response.json()).toEqual({ ok: true, ...summary });
    expect(runJobBatch).toHaveBeenCalledExactlyOnceWith({ workerId: "test", limit: 25, timeBudgetMs: 55_000 });
    expect(auth.getUser).not.toHaveBeenCalled();
  });

  it("withholds backend failures", async () => {
    vi.mocked(runJobBatch).mockRejectedValueOnce(new Error("private error"));
    const response = await handle(request("Bearer " + machine));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Unavailable" });
  });
});

describe("browser and operations separation", () => {
  it("returns public liveness only", async () => {
    const response = health();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("keeps cookies server-only and scopes logout to this app", () => {
    expect(sessionCookieOptions({ appEnv: "production", nodeEnv: "production" })).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(isSessionCookie(cookieName + ".1")).toBe(true);
    expect(isSessionCookie(cookieName + "-other-app")).toBe(false);
  });

  it("sends signed-out pages to login without their original query, with private cache controls", async () => {
    const response = await updateSession(new NextRequest("https://test.invalid/prospects?private=detail"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://test.invalid/login?reason=required&next=%2Fprospects");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(auth.getUser).not.toHaveBeenCalled();
  });

  it("distinguishes invalid authentication from a temporary outage, with no redirect on login", async () => {
    const url = "https://test.invalid/campaigns";
    const headers = { cookie: userCookie };
    auth.getUser.mockResolvedValueOnce({ error: { status: 401 } }).mockResolvedValueOnce({ error: { status: 503 } });
    for (const reason of ["expired", "unavailable"]) {
      const response = await updateSession(new NextRequest(url, { headers }));
      expect(response.headers.get("location")).toContain("reason=" + reason);
    }
    const login = await updateSession(new NextRequest("https://test.invalid/login?reason=unavailable", { headers }));
    expect(login.headers.has("location")).toBe(false);
  });

  it("keeps a valid session private, leaves action bodies intact and passes machine routes independently", async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: { id: "synthetic" } } });
    const headers = { cookie: userCookie };
    for (const request of [
      new NextRequest("https://test.invalid/prospects", { headers }),
      new NextRequest("https://test.invalid/prospects", { method: "POST" }),
      new NextRequest(url, { headers }),
    ]) {
      const response = await updateSession(request);
      expect(response.headers.has("location")).toBe(false);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(auth.getUser).toHaveBeenCalledOnce();
  });
});
