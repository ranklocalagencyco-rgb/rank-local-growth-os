import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { getRuntimeConfig } from "@/config/env";
import type { Database } from "@/db/types";
import { isSessionCookie, sessionCookieOptions } from "./cookies";

export async function createClient() {
  const cookieStore = await cookies();
  const config = getRuntimeConfig();
  if (!config.supabaseUrl || !config.supabasePublishableKey) {
    throw new Error("Authentication unavailable");
  }

  return createServerClient<Database>(config.supabaseUrl, config.supabasePublishableKey, {
    cookieOptions: sessionCookieOptions(config),
    global: { fetch: (url, options) => fetch(url, { ...options, cache: "no-store" }) },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // In a Server Component only middleware may persist a refreshed cookie.
        }
      },
    },
  });
}

/** Always clear this application's session, including chunks, even if Auth could not revoke it remotely. */
export async function clearSessionCookies() {
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (isSessionCookie(name)) store.delete(name);
  }
}
