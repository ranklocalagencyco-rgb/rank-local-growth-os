import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { readHealth, readOperations } from "@/pipeline/operations";
import { mailEnabled } from "./mail-writes";

export async function operations() {
  const owner = await requireOwner("/operations");
  if (!mailEnabled()) return null;
  try {
    const days = getRuntimeConfig().qualificationFreshnessDays;
    const {data,error} = await owner.client.rpc("owner_operations", {
      p_workspace_id:owner.workspaceId, p_owner_id:owner.userId, p_freshness_days:days,
    });
    return error ? null : readOperations(data,owner.workspaceId,new Date(),days);
  } catch { return null; }
}

export async function jobHealth() {
  const owner = await requireOwner("/operations");
  if (!mailEnabled()) return null;
  try {
    const {data,error} = await owner.client.rpc("owner_health", {
      p_workspace_id:owner.workspaceId, p_owner_id:owner.userId,
    });
    return error ? null : readHealth(data,owner.workspaceId);
  } catch { return null; }
}
