import type { Metadata } from "next";
import { InviteClientView } from "@/components/auth/InviteClientView";

export const metadata: Metadata = {
  title: "Workspace invitation",
  // Invitation pages must never be indexed or leak via referrers.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function InvitePage() {
  return <InviteClientView />;
}
