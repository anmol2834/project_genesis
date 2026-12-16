import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeCategoryUploadView } from "@/components/workspace/KnowledgeCategoryUploadView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Upload Category Knowledge",
  description:
    "Upload spreadsheets, documents, promo coupons, or structured rules into the selected workspace knowledge category.",
};

export default function KnowledgeCategoryUploadPage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading category uploader…" />}
    >
      <KnowledgeCategoryUploadView />
    </React.Suspense>
  );
}
