import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import { getRuntimeConfig } from "@/config/env";
import type { Database } from "@/db/types";
import { loginPath, type LoginReason } from "@/domain/workspaces";
import { authUnavailable } from "./errors";
import { isSessionCookie, sessionCookieOptions } from "./cookies";

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  let response = NextResponse.next({ request });
  // Actions verify the owner themselves. Never redirect an action body, or confuse worker credentials with user cookies.
  if (path === "/login" || path.startsWith("/api/") || (request.method !== "GET" && request.method !== "HEAD")) {
    return privateResponse(response);
  }

  const login = (reason: LoginReason) => {
    const redirect = NextResponse.redirect(new URL(loginPath(reason, path), request.url), 303);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return privateResponse(redirect);
  };

  try {
    const config = getRuntimeConfig();
    if (!config.supabaseUrl || !config.supabasePublishableKey) return login("unavailable");
    const hadSession = request.cookies.getAll().some(({ name }) => isSessionCookie(name));
    if (!hadSession) return login("required");

    const supabase = createServerClient<Database>(config.supabaseUrl, config.supabasePublishableKey, {
      cookieOptions: sessionCookieOptions(config),
      global: { fetch: (url, options) => fetch(url, { ...options, cache: "no-store" }) },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    });

    const { data, error } = await supabase.auth.getUser();
    if (error && authUnavailable(error)) return login("unavailable");
    if (error || !data.user) return login("expired");
    return privateResponse(response);
  } catch {
    return login("unavailable");
  }
}
