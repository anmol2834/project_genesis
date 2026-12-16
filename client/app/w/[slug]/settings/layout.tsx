import * as React from "react";
import { SettingsShellLayout } from "@/components/workspace/SettingsShellLayout";

export default function WorkspaceSettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SettingsShellLayout>
      <React.Suspense
        fallback={
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "48px 16px",
              color: "var(--text-secondary)",
              fontSize: "0.9rem",
            }}
          >
            Loading section…
          </div>
        }
      >
        {children}
      </React.Suspense>
    </SettingsShellLayout>
  );
}
