import * as React from "react";
import type { Metadata } from "next";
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

export default function WorkspaceRoutePage() {
  return (
    <React.Suspense fallback={<WorkspaceLoadingFallback />}>
      <WorkspaceClientView />
    </React.Suspense>
  );
}
