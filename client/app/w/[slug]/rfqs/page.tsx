import * as React from "react";
import type { Metadata } from "next";
import { RfqQuotesCenterView } from "@/components/workspace/RfqQuotesCenterView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered inside the protected workspace gate in app/w/[slug]/layout.tsx.
export const instant = false;

export const metadata: Metadata = {
  title: "RFQ & Draft Quotes",
  description:
    "Isolated RFQ document vault, verified quote reviews, draft quotations, and approval workflow with exact multi-signal search.",
};

export default function WorkspaceRfqsPage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading RFQ & Draft Quotes…" />}
    >
      <RfqQuotesCenterView />
    </React.Suspense>
  );
}
