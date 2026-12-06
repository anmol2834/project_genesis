import * as React from "react";
import type { Metadata } from "next";
import { SignupClientView } from "@/components/auth/SignupClientView";

export const metadata: Metadata = {
  title: "Create workspace",
  description:
    "Create your company-isolated proxipilot workspace and automate verified B2B quotations and company knowledge search.",
};

export default function SignupPage() {
  // useSearchParams() reads the request, so it streams behind a boundary.
  return (
    <React.Suspense fallback={null}>
      <SignupClientView />
    </React.Suspense>
  );
}
