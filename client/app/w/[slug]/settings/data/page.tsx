import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Data Control | Workspace Settings",
  description:
    "Download workspace data summaries and manage uploaded spreadsheets, documents, and retention.",
};

export default function WorkspaceSettingsDataPage() {
  return <SettingsCenterView section="data" />;
}
