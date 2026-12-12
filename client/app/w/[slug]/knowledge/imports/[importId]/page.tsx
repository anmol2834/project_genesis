import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeImportReviewView } from "@/components/workspace/KnowledgeImportReviewView";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Import Review",
  description:
    "Inspect spreadsheet sheets, disambiguate column meanings, review original cell evidence, and publish verified knowledge versions.",
};

export default function KnowledgeImportReviewPage() {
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
          Loading Import Review Workbench…
        </div>
      }
    >
      <KnowledgeImportReviewView />
    </React.Suspense>
  );
}
