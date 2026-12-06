import * as React from "react";
import type { Metadata } from "next";
import { WorkspaceClientView } from "@/components/workspace/WorkspaceClientView";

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
