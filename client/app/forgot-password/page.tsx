import * as React from "react";
import type { Metadata } from "next";
import { ForgotPasswordClientView } from "@/components/auth/ForgotPasswordClientView";

export const metadata: Metadata = {
  title: "Reset password",
  description: "Reset the password for your proxipilot account.",
};

export default function ForgotPasswordPage() {
  return (
    <React.Suspense fallback={null}>
      <ForgotPasswordClientView />
    </React.Suspense>
  );
}
