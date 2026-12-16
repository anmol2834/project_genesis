import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Workspace Settings",
  description:
    "Configure workspace identity, business operations model, security, usage, billing, and data controls.",
};

export default function WorkspaceSettingsPage() {
  return <SettingsCenterView section="general" />;
}
