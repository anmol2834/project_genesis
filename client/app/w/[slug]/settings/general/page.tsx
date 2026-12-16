import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "General | Workspace Settings",
  description:
    "Manage workspace display name, business operations model, web address, and workspace ID.",
};

export default function WorkspaceSettingsGeneralPage() {
  return <SettingsCenterView section="general" />;
}
