import * as React from "react";
import type { Metadata } from "next";
import { TemplateGalleryView } from "@/components/workspace/TemplateGalleryView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

export const instant = false;

export const metadata: Metadata = {
  title: "Quotation Templates",
  description:
    "Browse 200 Product & Service quotation templates or design your own brand-matched layout in Template Studio.",
};

export default function WorkspaceTemplatesPage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading Quotation Templates…" />}
    >
      <TemplateGalleryView />
    </React.Suspense>
  );
}
