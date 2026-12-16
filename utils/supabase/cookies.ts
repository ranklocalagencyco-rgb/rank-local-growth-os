import type { RuntimeConfig } from "@/config/env";

// Password sign-in and refresh are server operations. Browser JavaScript needs no tokens.
export const cookieName = "rl-growth-os-auth";

export function sessionCookieOptions(config: Pick<RuntimeConfig, "nodeEnv" | "appEnv">) {
  return {
    name: cookieName,
    path: "/",
    sameSite: "lax" as const,
    httpOnly: true,
    secure: config.appEnv !== "local" || config.nodeEnv === "production",
  };
}

export function isSessionCookie(name: string) {
  return name === cookieName || name.startsWith(cookieName + ".");
}
