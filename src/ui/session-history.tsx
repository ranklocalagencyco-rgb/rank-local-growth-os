"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { isCurrentOwnerSession } from "../../app/login/actions";

/** A restored browser or router snapshot must not redisplay private data after logout. */
export function SessionHistory({ stamp, children }: { stamp: string | null; children: React.ReactNode }) {
  const onLogin = usePathname() === "/login";
  const active = onLogin ? null : stamp;

  useEffect(() => {
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("growth-os-access");
    let disposed = false;
    let leaving = false;
    const hide = () => { document.body.hidden = true; };
    const reload = () => {
      if (leaving || disposed) return;
      leaving = true;
      hide();
      // Always navigate with GET. A previous form submission must never be replayed.
      window.location.replace(window.location.href);
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) reload(); };
    const check = async () => {
      if (!active || leaving || disposed) return;
      hide();
      if (document.hidden) return;
      try {
        if (await isCurrentOwnerSession(active)) {
          if (!disposed && !leaving && !document.hidden) document.body.hidden = false;
          return;
        }
      } catch {
        // Require a fresh document when access cannot be confirmed.
      }
      reload();
    };
    const changed = (event: MessageEvent) => { if (event.data !== active) void check(); };
    channel?.addEventListener("message", changed);
    channel?.postMessage(active);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    window.addEventListener("popstate", reload, true);
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      channel?.close();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("popstate", reload, true);
      document.removeEventListener("visibilitychange", check);
      if (!leaving) document.body.hidden = false;
    };
  }, [active]);

  // The App Router may retain the previous layout when redirecting to login.
  return onLogin ? null : children;
}
