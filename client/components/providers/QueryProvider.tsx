"use client";

import * as React from "react";
import { RealtimeProvider } from "@neon/realtime-react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { fetchSessionStatus, onApiAuthError } from "@/lib/api/client";
import { getBrowserRealtimeClient } from "@/lib/neon/realtime-client";
import { getBrowserQueryClient } from "@/lib/query/query-client";

/** Paths that are reachable while signed out; no redirect loop from these. */
const PUBLIC_PREFIXES = ["/login", "/signup", "/forgot-password", "/invite"];

function isPublicPath(pathname: string): boolean {
  return pathname === "/" || PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Keeps the client cache honest about who is signed in:
 *  - an expired or revoked session (any 401) clears every cached query and sends
 *    the user to sign in again, preserving the current page as the return path;
 *  - losing access to the current workspace clears the cache and re-resolves
 *    where the user may go;
 *  - when the tab becomes visible again, the signed-in user is re-checked, and a
 *    different account (signed in from another tab) clears the cache and reloads.
 */
function useSessionWatcher(queryClient: QueryClient) {
  const knownUserId = React.useRef<string | null | undefined>(undefined);

  React.useEffect(() => {
    let redirecting = false;
    const leave = (target: string) => {
      if (redirecting) return;
      redirecting = true;
      queryClient.clear();
      window.location.assign(target);
    };

    const unsubscribe = onApiAuthError((error) => {
      const { pathname, search, hash } = window.location;
      if (isPublicPath(pathname)) return;
      if (error.status === 401) {
        const returnTo = `${pathname}${search}${hash}`;
        leave(`/login?error=session_expired&returnTo=${encodeURIComponent(returnTo)}`);
      } else if (error.code === "workspace_not_found" && pathname.startsWith("/w/")) {
        leave("/workspaces");
      }
    });

    const recheck = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const session = await fetchSessionStatus();
        const current = session.authenticated ? (session.user?.id ?? null) : null;
        const previous = knownUserId.current;
        knownUserId.current = current;
        if (previous !== undefined && previous !== current) {
          queryClient.clear();
          if (!isPublicPath(window.location.pathname)) window.location.reload();
        }
      } catch {
        // API unreachable: keep the current view; requests will surface the error.
      }
    };

    void recheck();
    document.addEventListener("visibilitychange", recheck);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [queryClient]);
}

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(() => getBrowserQueryClient());
  const [realtimeClient] = React.useState(() => getBrowserRealtimeClient());
  useSessionWatcher(queryClient);

  if (realtimeClient) {
    return (
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={realtimeClient}>{children}</RealtimeProvider>
      </QueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
