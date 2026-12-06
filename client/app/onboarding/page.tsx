import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OnboardingClientView } from "@/components/auth/OnboardingClientView";
import type { AuthSessionResponse } from "@/lib/api/client";
import { loginRedirectPath, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Set up your organization" };
export const instant = false;

async function OnboardingGate() {
  const session = await serverApi<AuthSessionResponse>("/api/v1/auth/session");
  if (!session.ok) {
    redirect("/login?error=auth_unavailable");
  }
  if (!session.data.authenticated || !session.data.user) {
    redirect(loginRedirectPath("/onboarding"));
  }
  return <OnboardingClientView user={session.data.user} />;
}

export default function OnboardingPage() {
  return (
    <React.Suspense fallback={null}>
      <OnboardingGate />
    </React.Suspense>
  );
}
