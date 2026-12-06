import * as React from "react";
import type { Metadata } from "next";
import { ScheduleCenterView } from "@/components/workspace/ScheduleCenterView";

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
