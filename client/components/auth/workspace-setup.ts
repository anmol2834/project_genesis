import { createWorkspace, fetchMyWorkspaces } from "@/lib/api/client";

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
 * Finishes sign-up without a second form: opens the user's workspace if they
 * already belong to one (server-side memberships, never local state), and
 * otherwise creates the organization they named at sign-up. Returns the path
 * to open.
 */
export async function openOrCreateWorkspace(input: { company: string; displayName?: string }): Promise<string> {
  const mine = await fetchMyWorkspaces();
  const existing = mine.workspaces.find((w) => w.id === mine.lastWorkspaceId) ?? mine.workspaces[0];
  if (existing) return `/w/${existing.slug}`;
  const { workspace } = await createWorkspace({
    name: input.company.trim(),
    idempotencyKey: onboardingAttemptKey(),
    displayName: input.displayName?.trim() || undefined,
  });
  clearOnboardingAttempt();
  return `/w/${workspace.slug}`;
}
