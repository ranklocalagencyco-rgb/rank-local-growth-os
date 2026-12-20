import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { getRuntimeConfig, isWebWorker } from "@/config/env";
import { getServerSecrets } from "@/config/server-env";
import { runJobBatch } from "@/jobs/app-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function authorised(request: NextRequest, secret: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const provided = Buffer.from(header.slice(7));
  const expected = Buffer.from(secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function bounded(value: string | null, fallback: number, min: number, max: number) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Math.max(min, Math.min(number, max)) : fallback;
}

// This is a machine operation across the queue. An owner cookie never authorises it.
async function handle(request: NextRequest): Promise<NextResponse> {
  try {
    if (isWebWorker() || getRuntimeConfig().jobRuntime !== "integrated") return reply({ error: "Unavailable" }, 503);
    const secret = getServerSecrets().jobRunnerSecret;
    if (!secret) return reply({ error: "Unavailable" }, 503);
    if (!authorised(request, secret)) return reply({ error: "Unauthorized" }, 401);

    const { searchParams } = new URL(request.url);
    const limit = bounded(searchParams.get("limit"), 5, 1, 25);
    const timeBudgetMs = bounded(searchParams.get("budgetMs"), 45_000, 1_000, 55_000);
    const id = request.headers.get("x-worker-id") ?? "";
    const workerId = /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : "http-" + process.pid;
    const result = await runJobBatch({ workerId, limit, timeBudgetMs });
    if (!result) return reply({ error: "Unavailable" }, 503);
    const { claimed, completed, continued, failed, deadLettered, purgedCandidates } = result;
    return reply({ ok: true, claimed, completed, continued, failed, deadLettered, purgedCandidates });
  } catch {
    return reply({ error: "Unavailable" }, 503);
  }
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
