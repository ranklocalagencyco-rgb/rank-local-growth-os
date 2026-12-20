import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { readHealth, readOperations } from "@/pipeline/operations";
import { mailEnabled } from "./mail-writes";

// Only bound optional reads. A timeout must never stand in for owner or switch verification.
async function readPanel<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      resolve(null); // Keep the page usable even if the transport ignores cancellation.
      controller.abort();
    }, 2000);
  });
  try {
    return await Promise.race([read(controller.signal), deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function operations() {
  const owner = await requireOwner("/operations");
  if (!mailEnabled()) return null;
  return readPanel(async signal => {
    const days = getRuntimeConfig().qualificationFreshnessDays;
    const {data,error} = await owner.client.rpc("owner_operations", {
      p_workspace_id:owner.workspaceId, p_owner_id:owner.userId, p_freshness_days:days,
    }).abortSignal(signal);
    return error ? null : readOperations(data,owner.workspaceId,new Date(),days);
  });
}

export async function jobHealth() {
  const owner = await requireOwner("/operations");
  if (!mailEnabled()) return null;
  return readPanel(async signal => {
    const {data,error} = await owner.client.rpc("owner_health", {
      p_workspace_id:owner.workspaceId, p_owner_id:owner.userId,
    }).abortSignal(signal);
    return error ? null : readHealth(data,owner.workspaceId);
  });
}
