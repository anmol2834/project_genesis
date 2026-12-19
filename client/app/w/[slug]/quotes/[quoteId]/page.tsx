import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { QuoteWorkspaceView } from "@/components/workspace/QuoteWorkspaceView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered inside the workspace gate in app/w/[slug]/layout.tsx.
export const instant = false;

export const metadata: Metadata = {
  title: "Quotation Workspace",
  description:
    "Live quotation editor, 20-template PDF preview, truthful Draft/Issued lifecycle controls, private notes, linked documents, and quote-scoped assistant.",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function QuoteWorkspaceGate({
  params,
}: {
  params: Promise<{ slug: string; quoteId: string }>;
}) {
  const { slug, quoteId } = await params;
  if (!UUID_RE.test(quoteId)) {
    redirect(`/w/${encodeURIComponent(slug)}/rfqs`);
  }
  return <QuoteWorkspaceView key={quoteId} quoteId={quoteId} />;
}

export default function QuoteWorkspacePage({
  params,
}: {
  params: Promise<{ slug: string; quoteId: string }>;
}) {
  return (
    <React.Suspense fallback={<WorkspaceRouteSkeleton label="Loading quotation workspace…" />}>
      <QuoteWorkspaceGate params={params} />
    </React.Suspense>
  );
}
