import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeCategoryUploadView } from "@/components/workspace/KnowledgeCategoryUploadView";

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
