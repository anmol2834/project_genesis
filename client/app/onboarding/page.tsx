import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OnboardingClientView } from "@/components/auth/OnboardingClientView";
import type { AuthSessionResponse, WorkspaceSummary } from "@/lib/api/client";
import { loginRedirectPath, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Set up your organization" };
export const instant = false;

async function OnboardingGate({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await serverApi<AuthSessionResponse>("/api/v1/auth/session");
  if (!session.ok) {
    redirect("/login?error=auth_unavailable");
  }
  if (!session.data.authenticated || !session.data.user) {
    redirect(loginRedirectPath("/onboarding"));
  }
  // Coming straight from sign-up (e.g. "Sign up with Google" by someone who
  // already has a workspace): open it instead of offering to create another.
  // Membership comes from the server, never from browser storage.
  if ((await searchParams).from === "signup") {
    const mine = await serverApi<{ workspaces: WorkspaceSummary[]; lastWorkspaceId: string | null }>(
      "/api/v1/me/workspaces",
    );
    if (mine.ok) {
      const existing =
        mine.data.workspaces.find((w) => w.id === mine.data.lastWorkspaceId) ?? mine.data.workspaces[0];
      if (existing) redirect(`/w/${encodeURIComponent(existing.slug)}`);
    }
  }
  return <OnboardingClientView user={session.data.user} />;
}

export default function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <React.Suspense fallback={null}>
      <OnboardingGate searchParams={searchParams} />
    </React.Suspense>
  );
}
