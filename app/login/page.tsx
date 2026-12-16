import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { readOwnerAccess } from "@/auth/session";
import { safeReturnPath, type LoginReason } from "@/domain/workspaces";
import { FormSubmit } from "@/ui/form-submit";
import { SignOutForm } from "@/ui/navigation";
import { isSessionCookie } from "../../utils/supabase/cookies";
import { signIn } from "./actions";

const messages: Record<LoginReason, string> = {
  required: "Use your approved owner account to continue.",
  credentials: "We could not sign you in. Check your email and password and try again.",
  denied: "This account has no access to the workspace. Use an approved owner account or contact the administrator.",
  expired: "Your session ended. Sign in again. Any unsaved form will need to be submitted again.",
  unavailable: "Workspace access is temporarily unavailable. Try again later or contact the administrator.",
  "signed-out": "You have signed out.",
  "local-signout": "You have signed out on this device. We could not confirm remote session revocation.",
};

type LoginProps = { searchParams: Promise<{ next?: string; reason?: string }> };

export default async function LoginPage({ searchParams }: LoginProps) {
  const { next, reason } = await searchParams;
  const destination = safeReturnPath(next);
  const access = await readOwnerAccess();
  // Keep middleware errors stable if Auth recovers between a failed request and this page.
  if (access.status === "owner" && reason !== "unavailable" && reason !== "expired") redirect(destination);
  const hasSession = (await cookies()).getAll().some(({ name }) => isSessionCookie(name));
  const status = access.status === "owner" ? reason === "expired" ? "expired" : "unavailable"
    : access.status === "required" && typeof reason === "string" && Object.hasOwn(messages, reason)
      ? reason as LoginReason : access.status;
  const alert = status !== "signed-out" && status !== "required";

  return (
    <main className="login-shell">
      <div className="login-panel">
        <div className="brand">Rank Local <span>Growth OS</span></div>
        <h1>Sign in</h1>
        <p id="sign-in-message" className={alert ? "notice danger" : undefined} role={alert ? "alert" : "status"}>
          {messages[status]}
        </p>
        <form action={signIn} aria-describedby="sign-in-message">
          <input type="hidden" name="next" value={destination} />
          <label htmlFor="email">Email address</label>
          <input type="email" id="email" name="email" autoComplete="username" maxLength={254} required />
          <label htmlFor="password">Password</label>
          <input type="password" id="password" name="password" autoComplete="current-password" maxLength={1024} required />
          <FormSubmit label="Sign in" pendingLabel="Signing in…" />
        </form>
        {hasSession && <SignOutForm />}
      </div>
    </main>
  );
}
