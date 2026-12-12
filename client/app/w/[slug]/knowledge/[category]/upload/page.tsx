import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeCategoryUploadView } from "@/components/workspace/KnowledgeCategoryUploadView";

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
          Loading category uploader…
        </div>
      }
    >
      <KnowledgeCategoryUploadView />
    </React.Suspense>
  );
}
