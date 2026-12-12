import * as React from "react";
import type { Metadata } from "next";
import { ScheduleCenterView } from "@/components/workspace/ScheduleCenterView";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Schedule",
  description:
    "Plan, organize, and align upcoming buyer meetings, team standups, and shipping dispatches with reminders.",
};

export default function WorkspaceSchedulePage() {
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
          Loading Schedule…
        </div>
      }
    >
      <ScheduleCenterView />
    </React.Suspense>
  );
}
