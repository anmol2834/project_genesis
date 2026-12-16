import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Billing & Plan | Workspace Settings",
  description:
    "View your active workspace plan, current statement, billing contact, GST rules, and invoice history.",
};

export default function WorkspaceSettingsBillingPage() {
  return <SettingsCenterView section="billing" />;
}
