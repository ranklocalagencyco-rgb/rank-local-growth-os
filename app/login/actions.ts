"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { authUnavailable } from "../../utils/supabase/errors";
import { readOwnerAccess, verifyOwner } from "@/auth/session";
import { loginPath, safeReturnPath, type LoginReason } from "@/domain/workspaces";
import { clearSessionCookies, createClient } from "../../utils/supabase/server";

const credentials = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(1024),
});

async function attemptSignIn(formData: FormData): Promise<LoginReason | null> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return "credentials";
  try {
    const client = await createClient();
    const { error, data } = await client.auth.signInWithPassword(parsed.data);
    if (error && authUnavailable(error)) return "unavailable";
    if (error || !data.session) return "credentials";

    const result = await verifyOwner(client);
    if (result.status === "owner") return null;

    // Auth success does not grant access to this application.
    await client.auth.signOut({ scope: "local" });
    return result.status;
  } catch {
    return "unavailable";
  }
}

export async function signIn(formData: FormData): Promise<never> {
  const next = safeReturnPath(formData.get("next"));
  const failure = await attemptSignIn(formData);
  if (failure) await clearSessionCookies();
  revalidatePath("/", "layout");
  redirect(failure ? loginPath(failure, next) : next);
}

export async function signOut(): Promise<never> {
  let revoked = false;
  try {
    const client = await createClient();
    revoked = !(await client.auth.signOut({ scope: "local" })).error;
  } catch {
    // Local sign-out still succeeds when Auth is unavailable.
  }
  await clearSessionCookies();
  revalidatePath("/", "layout");
  redirect(loginPath(revoked ? "signed-out" : "local-signout"));
}

// Used only to discard stale documents. Every business action verifies its own access independently.
export async function isCurrentOwnerSession(stamp: string): Promise<boolean> {
  const access = await readOwnerAccess();
  return access.status === "owner" && access.stamp === stamp;
}
