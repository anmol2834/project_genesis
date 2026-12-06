import * as React from "react";
import type { Metadata } from "next";
import { LoginClientView } from "@/components/auth/LoginClientView";

export const metadata: Metadata = {
  title: "Sign in",
  description:
    "Sign in to your company-isolated proxipilot workspace for B2B quotations, rate verification, and knowledge search.",
};

export default function LoginPage() {
  // useSearchParams() reads the request, so it streams behind a boundary.
  return (
    <React.Suspense fallback={null}>
      <LoginClientView />
    </React.Suspense>
  );
}
