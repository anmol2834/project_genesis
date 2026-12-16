import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeCenterView } from "@/components/workspace/KnowledgeCenterView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Knowledge & Catalog",
  description:
    "Upload and organize company product catalogs, policies, coupons & offers, rate cards, FAQs, and GST/HSN datasets.",
};

export default function WorkspaceKnowledgePage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading Knowledge & Catalog Hub…" />}
    >
      <KnowledgeCenterView />
    </React.Suspense>
  );
}
