import { fetchMyWorkspaces } from "@/lib/api/client";

// Per-tab idempotency key: retries, double clicks and reloads of the same
// set-up attempt resolve to the same workspace on the server. Not a secret.
const ATTEMPT_KEY = "pp.onboarding-attempt";

export function onboardingAttemptKey(): string {
  try {
    const existing = window.sessionStorage.getItem(ATTEMPT_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(ATTEMPT_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export function clearOnboardingAttempt(): void {
  try {
    window.sessionStorage.removeItem(ATTEMPT_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Where a freshly signed-in user should land: their workspace if they already
 * belong to one (server-side memberships, never local state), otherwise the
 * "Create your workspace" step, which collects the organization details and
 * its business type.
 */
export async function postSignInPath(): Promise<string> {
  try {
    const mine = await fetchMyWorkspaces();
    const existing = mine.workspaces.find((w) => w.id === mine.lastWorkspaceId) ?? mine.workspaces[0];
    if (existing) return `/w/${existing.slug}`;
  } catch {
    /* fall through: onboarding re-checks and explains any problem */
  }
  return "/onboarding";
}
