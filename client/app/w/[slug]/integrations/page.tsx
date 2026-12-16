import * as React from "react";
import type { Metadata } from "next";
import { IntegrationsCenterView } from "@/components/workspace/IntegrationsCenterView";
import { WorkspaceRouteSkeleton } from "@/components/workspace/WorkspaceRouteSkeleton";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Integrations",
  description:
    "Connect CRM, marketing, messaging, calendar, and productivity integrations to your ProxiPilot workspace.",
};

export default function WorkspaceIntegrationsPage() {
  return (
    <React.Suspense
      fallback={<WorkspaceRouteSkeleton label="Loading Integrations…" />}
    >
      <IntegrationsCenterView />
    </React.Suspense>
  );
}
