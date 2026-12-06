import * as React from "react";
import type { Metadata } from "next";
import { IntegrationsCenterView } from "@/components/workspace/IntegrationsCenterView";

export const metadata: Metadata = {
  title: "Integrations",
  description:
    "Connect CRM, marketing, messaging, calendar, and productivity integrations to your ProxiPilot workspace.",
};

export default function WorkspaceIntegrationsPage() {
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
          Loading Integrations…
        </div>
      }
    >
      <IntegrationsCenterView />
    </React.Suspense>
  );
}
