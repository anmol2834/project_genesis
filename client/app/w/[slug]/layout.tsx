import * as React from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthStatusView } from "@/components/auth/AuthStatusView";
import { WorkspaceAccessProvider } from "@/components/workspace/WorkspaceAccessContext";
import { WorkspaceShellProvider } from "@/components/workspace/WorkspaceShellContext";
import { KnowledgeProvider } from "@/lib/knowledge/KnowledgeProvider";
import type { WorkspaceContext } from "@/lib/api/client";
import { currentPath, loginRedirectPath, serverApi } from "@/lib/api/server";

// Access is re-checked on every navigation; nothing here is prerendered or cached.
export const instant = false;

function WorkspaceLoading() {
  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--surface-hero)",
        color: "var(--text-secondary)",
        fontSize: "0.9rem",
      }}
    >
      Loading isolated workspace…
    </div>
  );
}

/**
 * Server-side gate for /w/[slug] and every nested page: session → canonical
 * workspace → current membership, resolved by the API before anything renders.
 */
async function WorkspaceGate({
  params,
  children,
}: {
  params: Promise<{ slug: string }>;
  children: React.ReactNode;
}) {
  await connection();
  const { slug } = await params;
  const result = await serverApi<WorkspaceContext>(
    `/api/v1/workspaces/by-slug/${encodeURIComponent(slug)}`,
  );

  if (!result.ok) {
    if (result.status === 401) {
      const here = await currentPath(`/w/${slug}`);
      redirect(loginRedirectPath(here, result.code === "session_expired" ? "session_expired" : undefined));
    }
    if (result.status === 404 || result.status === 403) {
      return (
        <AuthStatusView
          heading="Workspace unavailable"
          message="This workspace doesn't exist, or your account no longer has access to it. If you were removed, ask an owner or admin to invite you again."
          actions={[
            { label: "Go to my workspaces", href: "/app", primary: true },
            { label: "Sign in with a different account", href: "/login?switch=1" },
          ]}
        />
      );
    }
    return (
      <AuthStatusView
        heading="We can't reach your workspace"
        message="Sign-in or the workspace service is temporarily unavailable. Your data is safe; please try again in a moment."
        actions={[{ label: "Try again", href: `/w/${slug}`, primary: true }]}
      />
    );
  }

  return (
    <WorkspaceAccessProvider value={result.data}>
      <KnowledgeProvider>
        <WorkspaceShellProvider>{children}</WorkspaceShellProvider>
      </KnowledgeProvider>
    </WorkspaceAccessProvider>
  );
}

export default function WorkspaceSlugLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  return (
    <React.Suspense fallback={<WorkspaceLoading />}>
      <WorkspaceGate params={params}>{children}</WorkspaceGate>
    </React.Suspense>
  );
}
