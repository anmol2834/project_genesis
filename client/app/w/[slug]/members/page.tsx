import * as React from "react";
import type { Metadata } from "next";
import { MembersCenterView } from "@/components/workspace/MembersCenterView";

// Rendered only inside the access gate in app/w/[slug]/layout.tsx, which renders a
// sign-in redirect or "Workspace unavailable" instead of this page when the
// session or membership does not check out, so it can't be validated for
// instant navigation while prerendering.
export const instant = false;

export const metadata: Metadata = {
  title: "Members & Accessibility",
  description:
    "Manage workspace members, single-use team invitations, role permissions, and access activity.",
};

export default function WorkspaceMembersPage() {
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
          Loading Members &amp; Accessibility…
        </div>
      }
    >
      <MembersCenterView />
    </React.Suspense>
  );
}
