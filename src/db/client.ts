import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { getRuntimeConfig } from "@/config/env";
import { getServerSecrets } from "@/config/server-env";
import type { Database } from "@/db/types";

/** Privileged. Only the owner guard and the separate machine worker construct this client. */
export function getSupabaseAdminClient(): SupabaseClient<Database> | null {
  const { supabaseUrl } = getRuntimeConfig();
  const { supabaseServiceRoleKey } = getServerSecrets();
  if (!supabaseUrl || !supabaseServiceRoleKey) return null;

  return createClient<Database>(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: (url, options) => fetch(url, { ...options, cache: "no-store" }) },
  });
}
