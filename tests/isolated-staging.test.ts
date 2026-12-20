import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRuntimeConfig } from "@/config/env";
import { parseServerSecrets } from "@/config/server-env";
import { runJobBatch } from "@/jobs/app-registry";
import { getSupabaseAdminClient } from "@/db/client";

vi.mock("@/db/client", () => ({ getSupabaseAdminClient: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const staging = {
  NODE_ENV: "test" as const,
  APP_ENV: "staging",
  JOB_RUNTIME: "private-node",
  STAGING_SUPABASE_REF: "s".repeat(20),
  PRODUCTION_SUPABASE_REF: "p".repeat(20),
  NEXT_PUBLIC_SUPABASE_URL: "https://" + "s".repeat(20) + ".supabase.co",
  PERFORMANCE_PROVIDER: "none",
  AUDIT_FIXTURE_ORIGIN: "https://sample.example",
};

describe("isolated staging", () => {
  it("allows a dedicated project on either side of the queue", () => {
    expect(parseRuntimeConfig(staging).jobRuntime).toBe("private-node");
    expect(parseRuntimeConfig({ ...staging, JOB_RUNTIME: "web", AUDIT_FIXTURE_ORIGIN: undefined }).sendMode).toBe("disabled");
  });
  it.each([
    { STAGING_SUPABASE_REF: "" }, { PRODUCTION_SUPABASE_REF: "" },
    { PRODUCTION_SUPABASE_REF: staging.STAGING_SUPABASE_REF },
    { NEXT_PUBLIC_SUPABASE_URL: "https://" + staging.PRODUCTION_SUPABASE_REF + ".supabase.co" },
    { NEXT_PUBLIC_SUPABASE_URL: staging.NEXT_PUBLIC_SUPABASE_URL + ".example" },
    { JOB_RUNTIME: undefined }, { JOB_RUNTIME: "integrated" }, { APP_ENV: "local" },
    { SEND_MODE: "sandbox" }, { SEND_MODE: "live" }, { PERFORMANCE_PROVIDER: undefined },
    { AUDIT_FIXTURE_ORIGIN: "" }, { AUDIT_FIXTURE_ORIGIN: "http://sample.example" },
    { AUDIT_FIXTURE_ORIGIN: "https://x@y.example" }, { AUDIT_FIXTURE_ORIGIN: "https://sample.example/path" },
  ])("refuses unsafe or incomplete inputs %#", (override) => {
    expect(() => parseRuntimeConfig({ ...staging, ...override })).toThrow();
  });
  it("allows only loopback in the separate local lab and never production", () => {
    const lab = { ...staging, STAGING_SUPABASE_REF: "", PRODUCTION_SUPABASE_REF: "", APP_ENV: "local", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:3000" };
    expect(parseRuntimeConfig(lab).appEnv).toBe("local");
    expect(() => parseRuntimeConfig({ ...lab, NEXT_PUBLIC_SUPABASE_URL: staging.NEXT_PUBLIC_SUPABASE_URL })).toThrow();
    expect(() => parseRuntimeConfig({ ...lab, APP_ENV: "production" })).toThrow();
  });
  it.each(["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "GOOGLE_PLACES_API_KEY", "PAGESPEED_API_KEY", "JOB_RUNNER_SECRET"])("refuses %s", (key) => {
    expect(() => parseServerSecrets({ ...staging, [key]: "synthetic-test-credential" })).toThrow();
  });
  it("stops web runtimes before any database or recovery work", async () => {
    vi.stubEnv("JOB_RUNTIME", "web");
    expect(await runJobBatch({ workerId: "test" })).toBeNull();
    vi.stubEnv("JOB_RUNTIME", "integrated");
    vi.stubGlobal("WebSocketPair", class {});
    expect(await runJobBatch({ workerId: "test" })).toBeNull();
    expect(getSupabaseAdminClient).not.toHaveBeenCalled();
  });
});

it("stops a private batch before claiming work if expiry maintenance fails", async () => {
  for (const [key, value] of Object.entries(staging)) vi.stubEnv(key, value);
  const rpc = vi.fn().mockResolvedValueOnce({ data: [], error: null })
    .mockResolvedValueOnce({ data: null, error: { message: "private diagnostic" } });
  vi.mocked(getSupabaseAdminClient).mockReturnValueOnce({ rpc } as unknown as ReturnType<typeof getSupabaseAdminClient>);
  await expect(runJobBatch({ workerId: "test" })).rejects.toThrow("Expiry maintenance unavailable");
  expect(rpc.mock.calls.map(([name]) => name)).toEqual(["pending_performance_recoveries", "purge_expired_discovery_content"]);
});
