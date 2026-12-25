"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchAuthConfig, type AuthConfigResponse } from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";

const RETRYABLE_INTERVAL_MS = 5_000;

function isClientHttpError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return Boolean(status && status >= 400 && status < 500);
}

export interface DerivedAuthConfig {
  data: AuthConfigResponse | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
  /**
   * True ONLY when the server explicitly confirmed password auth is disabled
   * and hosted OIDC is the sole sign-in path. Never flips true during loading
   * or transient API outages (prevents the single-field email-only flash).
   */
  isHostedOnly: boolean;
  /** Default to email + password form layout until the server says otherwise. */
  passwordMode: boolean;
  googleEnabled: boolean;
  /** True only when the server explicitly confirmed all sign-in methods are off. */
  authUnavailable: boolean;
  configUnreachable: boolean;
  rememberDays: number;
  passwordMinLength: number;
  passwordResetUrl: string | null;
}

export function useAuthConfig(): DerivedAuthConfig {
  const query = useQuery({
    queryKey: workspaceQueryKeys.authConfig(),
    queryFn: fetchAuthConfig,
    staleTime: 5 * 60_000,
    refetchOnReconnect: true,
    refetchOnWindowFocus: (q) => q.state.status === "error",
    refetchInterval: (q) => {
      if (q.state.status !== "error") return false;
      if (isClientHttpError(q.state.error)) return false;
      return RETRYABLE_INTERVAL_MS;
    },
    retry: (failureCount, error) => {
      if (isClientHttpError(error)) return false;
      return failureCount < 3;
    },
    retryDelay: (attempt) => Math.min(2_000, 400 * 2 ** attempt),
  });

  const data = query.data;
  const isHostedOnly = Boolean(data && data.oidcEnabled && !data.passwordEnabled);
  const passwordMode = data ? Boolean(data.passwordEnabled) : true;
  const googleEnabled = Boolean(data?.googleEnabled);
  const authUnavailable = Boolean(data && !data.oidcEnabled && !data.passwordEnabled);

  return {
    data,
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
    isHostedOnly,
    passwordMode,
    googleEnabled,
    authUnavailable,
    configUnreachable: query.isError,
    rememberDays: Math.round((data?.rememberMe.absoluteSeconds ?? 2_592_000) / 86_400),
    passwordMinLength: data?.passwordMinLength ?? 8,
    passwordResetUrl: data?.passwordResetUrl ?? null,
  };
}
