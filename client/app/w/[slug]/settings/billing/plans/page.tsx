import type { Metadata } from "next";
import { SettingsCenterView } from "@/components/workspace/SettingsCenterView";

export const instant = false;

export const metadata: Metadata = {
  title: "Plans & Upgrade | Billing & Plan",
  description:
    "Compare Starter, Growth, and Scale subscription tiers with monthly and yearly pricing.",
};

export default function WorkspaceSettingsBillingPlansPage() {
  return <SettingsCenterView section="billing-plans" />;
}
