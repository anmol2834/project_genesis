import * as React from "react";
import type { Metadata } from "next";
import { RfqQuotesCenterView } from "@/components/workspace/RfqQuotesCenterView";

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
      fallback={
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-secondary)",
            fontSize: "0.9rem",
          }}
        >
          Loading RFQ &amp; Draft Quotes…
        </div>
      }
    >
      <RfqQuotesCenterView />
    </React.Suspense>
  );
}
