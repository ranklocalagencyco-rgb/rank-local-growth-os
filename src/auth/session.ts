import "server-only";

import { createHash } from "node:crypto";
import { redirect } from "next/navigation";
import { cache } from "react";

import { authUnavailable } from "../../utils/supabase/errors";
import { getServerSecrets } from "@/config/server-env";
import { getSupabaseAdminClient } from "@/db/client";
import { isRecordId, loginPath, ownerContext, type WorkspaceContext } from "@/domain/workspaces";
import type { DbClient } from "@/jobs/queue";
import { createClient } from "../../utils/supabase/server";

export type OwnerAccess =
  | { status: "owner"; stamp: string; owner: WorkspaceContext & { client: DbClient } }
  | { status: "required" | "expired" | "denied" | "unavailable" };

/** The server establishes identity before any privileged lookup. Neither form fields nor JWT metadata select a workspace. */
export async function verifyOwner(authClient: Awaited<ReturnType<typeof createClient>>): Promise<OwnerAccess> {
  try {
    const { workspaceId } = getServerSecrets();
    if (!workspaceId) return { status: "unavailable" };

    const { data, error } = await authClient.auth.getClaims();
    if (error) return { status: authUnavailable(error) ? "unavailable" : "expired" };
    if (!data) return { status: "required" };
    const { sub, session_id: sessionId, role, is_anonymous: anonymous } = data.claims;
    if (!isRecordId(sub) || !isRecordId(sessionId) || role !== "authenticated" || anonymous) return { status: "denied" };

    const identity = await authClient.auth.getUser();
    if (identity.error) return { status: authUnavailable(identity.error) ? "unavailable" : "expired" };
    const user = identity.data.user;
    if (!user || user.id !== sub || user.is_anonymous || !user.email_confirmed_at) return { status: "denied" };

    const client = getSupabaseAdminClient();
    if (!client) return { status: "unavailable" };
    const membership = await client.from("workspace_users").select("user_id,workspace_id,role,status")
      .eq("user_id", sub).eq("workspace_id", workspaceId).maybeSingle();
    if (membership.error) return { status: "unavailable" };
    const context = ownerContext(sub, workspaceId, membership.data);
    if (!context) return { status: "denied" };

    // A token can still have time left after logout. Recheck the exact session and membership together.
    const session = await client.rpc("is_active_owner_session", { p_user_id: sub, p_workspace_id: workspaceId, p_session_id: sessionId });
    if (session.error) return { status: "unavailable" };
    if (session.data !== true) return { status: "expired" };
    // A one-way comparison value for tab restoration. It grants no access and reveals no user ID or token.
    const stamp = createHash("sha256").update(workspaceId + ":" + sessionId).digest("hex");
    return { status: "owner", stamp, owner: { ...context, client } };
  } catch {
    return { status: "unavailable" };
  }
}

// React cache is limited to a single server render. Every new request and mutation must verify again.
export const readOwnerAccess = cache(async (): Promise<OwnerAccess> => {
  try {
    return await verifyOwner(await createClient());
  } catch {
    return { status: "unavailable" };
  }
});

export async function requireOwner(returnTo?: string) {
  const result = await readOwnerAccess();
  if (result.status !== "owner") redirect(loginPath(result.status, returnTo));
  return result.owner;
}
