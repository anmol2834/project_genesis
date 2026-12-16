import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Usage | Workspace Settings",
  description:
    "Inspect live indexed records, knowledge base categories, AI chat volume, and active team seats.",
};

export default function WorkspaceSettingsUsagePage() {
  return <SettingsCenterView section="usage" />;
}
