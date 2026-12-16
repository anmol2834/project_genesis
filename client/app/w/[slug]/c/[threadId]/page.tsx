import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { WorkspaceClientView } from "@/components/workspace/WorkspaceClientView";

// Rendered inside the workspace gate in app/w/[slug]/layout.tsx.
export const instant = false;

export const metadata: Metadata = {
  title: "Conversation | Workspace",
  description:
    "Company-isolated ProxiPilot conversation thread with persisted evidence, RFQ verification, and quotation workflow.",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ThreadLoadingFallback() {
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
      Loading isolated conversation…
    </div>
  );
}

async function WorkspaceThreadGate({
  params,
}: {
  params: Promise<{ slug: string; threadId: string }>;
}) {
  const { slug, threadId } = await params;
  if (!UUID_RE.test(threadId)) {
    redirect(`/w/${encodeURIComponent(slug)}`);
  }
  return <WorkspaceClientView key={threadId} routeThreadId={threadId} />;
}

export default function WorkspaceThreadPage({
  params,
}: {
  params: Promise<{ slug: string; threadId: string }>;
}) {
  return (
    <React.Suspense fallback={<ThreadLoadingFallback />}>
      <WorkspaceThreadGate params={params} />
    </React.Suspense>
  );
}
