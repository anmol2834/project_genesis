import * as React from "react";
import type { Metadata } from "next";
import { KnowledgeCategoryDetailView } from "@/components/workspace/KnowledgeCategoryDetailView";

export const metadata: Metadata = {
  title: "Category Knowledge Explorer",
  description:
    "Browse and inspect indexed company files, rules, and offers inside the selected workspace knowledge category.",
};

export default function KnowledgeCategoryPage() {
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
          Loading category data…
        </div>
      }
    >
      <KnowledgeCategoryDetailView />
    </React.Suspense>
  );
}
