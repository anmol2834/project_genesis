import * as React from "react";
import type { Metadata } from "next";
import { DiagnosticsClientView } from "@/components/workspace/DiagnosticsClientView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Workspace Diagnostics",
  description:
    "Operational connectivity diagnostic route for ProxiPilot API proxy, TanStack Query cache freshness, and SSE streaming.",
};

export default function WorkspaceDiagnosticsPage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading workspace diagnostics…" />}
    >
      <DiagnosticsClientView />
    </React.Suspense>
  );
}
