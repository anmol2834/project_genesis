import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Security & Login | Workspace Settings",
  description:
    "Manage your password reset code verification, two-factor authentication (2FA), and active sign-in sessions.",
};

export default function WorkspaceSettingsSecurityPage() {
  return <SettingsCenterView section="security" />;
}
