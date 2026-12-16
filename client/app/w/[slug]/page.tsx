import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { WorkspaceClientView } from "@/components/workspace/WorkspaceClientView";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Workspace",
  description:
    "Company-isolated proxipilot workspace for B2B quotation drafting, RFQ parsing, rate verification, and approval routing.",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function WorkspaceLoadingFallback() {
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

async function WorkspaceRootGate({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const legacyThread = typeof query.threadId === "string" ? query.threadId.trim() : "";
  if (UUID_RE.test(legacyThread)) {
    redirect(`/w/${encodeURIComponent(slug)}/c/${encodeURIComponent(legacyThread)}`);
  }
  return <WorkspaceClientView />;
}

export default function WorkspaceRoutePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <React.Suspense fallback={<WorkspaceLoadingFallback />}>
      <WorkspaceRootGate params={params} searchParams={searchParams} />
    </React.Suspense>
  );
}
