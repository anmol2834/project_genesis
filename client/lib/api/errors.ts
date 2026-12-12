import { ApiClientError } from "./client";

/**
 * One place that turns an API failure into a message a person can act on.
 *
 * Only the server's own human message (`message`) and a known reason code are
 * ever shown. Raw payloads, stack traces, request ids and tokens are not.
 */
const BY_CODE: Record<string, string> = {
  session_expired: "Your session has ended. Sign in again to continue.",
  csrf_invalid: "This page is out of date. Refresh and try again.",
  capability_denied: "Your role doesn't allow this action. Ask an owner or admin.",
  insufficient_role: "Your role doesn't allow this action. Ask an owner or admin.",
  workspace_not_found: "You no longer have access to this workspace.",
  version_conflict: "Someone else changed this just now. We've loaded the latest version; please check it and try again.",
  version_superseded: "A newer version is already published. Reload to see it.",
  last_owner: "A workspace needs at least one owner. Transfer ownership first.",
  self_role_change: "You can't change your own role.",
  self_transfer: "You already own this workspace.",
  invalid_role: "That role can't be assigned here.",
  member_not_found: "That person is no longer a member of this workspace.",
  file_too_large: "This file is larger than the upload limit.",
};

const BY_STATUS: Record<number, string> = {
  400: "Some details aren't valid. Check them and try again.",
  401: "Your session has ended. Sign in again to continue.",
  403: "Your role doesn't allow this action. Ask an owner or admin.",
  404: "This item no longer exists. It may have been deleted.",
  409: "This changed while you were working. Reload and try again.",
  413: "This file is larger than the upload limit.",
  422: "Some details aren't valid. Check them and try again.",
};

/** Server messages that are safe to show as-is (short, single line, no markup). */
function safeServerMessage(message: string): string | null {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 200 || /[<>{}\n]/.test(trimmed)) return null;
  if (/^Request failed with status/.test(trimmed)) return null;
  return trimmed;
}

function retryAfterSeconds(error: ApiClientError): number | null {
  const payload = error.payload as { retryAfter?: unknown; retryAfterSeconds?: unknown } | null;
  const raw = payload?.retryAfterSeconds ?? payload?.retryAfter;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
}

export function describeApiError(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (error instanceof ApiClientError) {
    if (error.code && BY_CODE[error.code]) return BY_CODE[error.code];
    if (error.status === 429) {
      const wait = retryAfterSeconds(error);
      return wait ? `Too many requests. Try again in ${wait} seconds.` : "Too many requests. Wait a moment and try again.";
    }
    if (error.status >= 500) return "The service is having trouble right now. Your data is safe; please try again shortly.";
    // 4xx: prefer the server's specific explanation when it's safe to show.
    return safeServerMessage(error.message) ?? BY_STATUS[error.status] ?? fallback;
  }
  if (error instanceof TypeError) {
    // fetch() rejects with TypeError when the network is down or the request was blocked.
    return "Can't reach ProxiPilot. Check your connection and try again.";
  }
  return fallback;
}

/** True when retrying the same request can't succeed (auth, permission, validation). */
export function isPermanentApiError(error: unknown): boolean {
  return error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}
