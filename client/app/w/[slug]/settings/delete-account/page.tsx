import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Delete Account | Workspace Settings",
  description:
    "Leave your current workspace or prepare an account closure reference.",
};

export default function WorkspaceSettingsDeleteAccountPage() {
  return <SettingsCenterView section="danger" />;
}
