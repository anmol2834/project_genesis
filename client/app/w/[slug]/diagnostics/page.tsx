import * as React from "react";
import type { Metadata } from "next";
import { DiagnosticsClientView } from "@/components/workspace/DiagnosticsClientView";

export const metadata: Metadata = {
  title: "Workspace Diagnostics",
  description:
    "Operational connectivity diagnostic route for ProxiPilot API proxy, TanStack Query cache freshness, and SSE streaming.",
};

export default function WorkspaceDiagnosticsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">
          Loading workspace diagnostics…
        </div>
      }
    >
      <DiagnosticsClientView />
    </React.Suspense>
  );
}
