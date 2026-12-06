import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthStatusView } from "@/components/auth/AuthStatusView";
import type { PendingInvitation, WorkspaceSummary } from "@/lib/api/client";
import { loginRedirectPath, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Opening your workspace" };
export const instant = false;

/**
 * Post-login router: 0 memberships → onboarding (or a pending invite),
 * 1 → that workspace, several → last used (re-checked) or the chooser.
 */
async function ResolveWorkspace() {
  const result = await serverApi<{ workspaces: WorkspaceSummary[]; lastWorkspaceId: string | null }>(
    "/api/v1/me/workspaces",
  );
  if (!result.ok) {
    if (result.status === 401) redirect(loginRedirectPath("/app"));
    return (
      <AuthStatusView
        heading="We can't reach your workspace"
        message="Sign-in or the workspace service is temporarily unavailable. Please try again in a moment."
        actions={[{ label: "Try again", href: "/app", primary: true }]}
      />
    );
  }

  const { workspaces, lastWorkspaceId } = result.data;
  if (workspaces.length === 0) {
    const invites = await serverApi<PendingInvitation[]>("/api/v1/me/invitations");
    redirect(invites.ok && invites.data.length > 0 ? "/onboarding?invites=1" : "/onboarding");
  }
  if (workspaces.length === 1) {
    redirect(`/w/${workspaces[0].slug}`);
  }
  // lastWorkspaceId is only returned while the membership still exists.
  const last = workspaces.find((w) => w.id === lastWorkspaceId);
  redirect(last ? `/w/${last.slug}` : "/workspaces");
}

export default function AppResolverPage() {
  return (
    <React.Suspense
      fallback={
        <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center", color: "var(--text-secondary)" }}>
          Opening your workspace…
        </div>
      }
    >
      <ResolveWorkspace />
    </React.Suspense>
  );
}
