import { QueryClient } from "@tanstack/react-query";

/**
 * Resource-specific freshness windows (in ms).
 * Diagnostics return visits within `diagnosticJob` (15s) or `session` (60s)
 * reuse the cached QueryClient entry without issuing a duplicate network request.
 */
export const RESOURCE_STALE_TIMES = {
  health: 15_000,
  session: 60_000,
  diagnosticJob: 15_000,
  realtimeSeal: 120_000,
} as const;

/**
 * Private data is always keyed by the signed-in user AND the workspace, so a
 * different account (or another company in another tab) can never read a
 * cached entry that belongs to someone else. The cache is also cleared
 * whenever the signed-in user changes or signs out.
 */
export const workspaceQueryKeys = {
  scope: (userId: string, workspaceId: string) => ["u", userId, "workspace", workspaceId] as const,
  health: () => ["system", "health"] as const,
  session: () => ["auth", "session"] as const,
  authConfig: () => ["auth", "config"] as const,
  myWorkspaces: (userId: string) => ["u", userId, "me", "workspaces"] as const,
  myInvitations: (userId: string) => ["u", userId, "me", "invitations"] as const,
  members: (userId: string, workspaceId: string) =>
    ["u", userId, "workspace", workspaceId, "members"] as const,
  invitations: (userId: string, workspaceId: string) =>
    ["u", userId, "workspace", workspaceId, "invitations"] as const,
  auditEvents: (userId: string, workspaceId: string) =>
    ["u", userId, "workspace", workspaceId, "audit-events"] as const,
  diagnosticJobs: (userId: string, workspaceId: string) =>
    ["u", userId, "workspace", workspaceId, "diagnostics", "jobs"] as const,
  diagnosticJob: (userId: string, workspaceId: string, jobId: string) =>
    ["u", userId, "workspace", workspaceId, "diagnostics", "jobs", jobId] as const,
  realtimeSeal: (userId: string, workspaceId: string) =>
    ["u", userId, "workspace", workspaceId, "diagnostics", "realtime", "seal"] as const,
};

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        // Never retry auth/authorization failures; they will not heal by retrying.
        retry: (failureCount, error) => {
          const status = (error as { status?: number } | null)?.status;
          if (status && status >= 400 && status < 500) return false;
          return failureCount < 1;
        },
        refetchOnWindowFocus: false,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

export function getBrowserQueryClient(): QueryClient {
  if (typeof window === "undefined") {
    return makeQueryClient();
  }
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient();
  }
  return browserQueryClient;
}
