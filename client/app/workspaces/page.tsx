import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthStatusView } from "@/components/auth/AuthStatusView";
import type { WorkspaceSummary } from "@/lib/api/client";
import { loginRedirectPath, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Choose a workspace" };
export const instant = false;

const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Member" } as const;

async function WorkspaceChooser() {
  const result = await serverApi<{ workspaces: WorkspaceSummary[] }>("/api/v1/me/workspaces");
  if (!result.ok) {
    if (result.status === 401) redirect(loginRedirectPath("/workspaces"));
    redirect("/app");
  }
  const { workspaces } = result.data;
  if (workspaces.length === 0) redirect("/onboarding");
  return (
    <AuthStatusView
      heading="Choose a workspace"
      tone="info"
      message="Your account belongs to more than one organization. Each workspace keeps its data separate."
      actions={[
        ...workspaces.map((w, index) => ({
          label: `${w.name} · ${ROLE_LABEL[w.role]}`,
          href: `/w/${w.slug}`,
          primary: index === 0,
        })),
        { label: "Create another organization", href: "/onboarding" },
      ]}
    />
  );
}

export default function WorkspacesPage() {
  return (
    <React.Suspense fallback={null}>
      <WorkspaceChooser />
    </React.Suspense>
  );
}
