export type BillingCycle = "monthly" | "yearly";

export interface PlanFeatureItem {
  lead: string;
  rest: string;
  subNote?: string;
}

export interface WorkspaceTierPlan {
  id: "starter" | "growth" | "scale";
  name: string;
  tagline: string;
  isMostChosen?: boolean;
  badgeLabel?: string;
  footerCallout?: string;
  monthlyPrice: string;
  yearlyMonthlyEquivalent: string;
  monthlyStrikeThrough: string;
  ctaLabel: string;
  ctaHref: string;
  ctaPrimary?: boolean;
  listTitle: string;
  features: PlanFeatureItem[];
}

export const PROXIPILOT_PRICING_PLANS: readonly WorkspaceTierPlan[] = [
  {
    id: "starter",
    name: "Starter",
    tagline: "For small teams indexing core client agreements.",
    monthlyPrice: "2,499",
    yearlyMonthlyEquivalent: "1,999",
    monthlyStrikeThrough: "₹2,499",
    ctaLabel: "Start free trial",
    ctaHref: "#start-pilot",
    listTitle: "Includes",
    features: [
      { lead: "1 company workspace,", rest: "unlimited seats" },
      {
        lead: "500 indexed documents",
        rest: "& rate sheets",
        subNote: "per month, then ₹2 each",
      },
      { lead: "proxipilot chat", rest: "Q&A across PDF & XLSX" },
      { lead: "Page & cell", rest: "verified source citations" },
      { lead: "Draft summary", rest: "export for sales & support" },
    ],
  },
  {
    id: "growth",
    name: "Growth",
    tagline: "For sales & ops teams quoting daily.",
    isMostChosen: true,
    badgeLabel: "MOST CHOSEN",
    footerCallout: "Free onboarding from your existing Excel & PDF templates",
    monthlyPrice: "6,249",
    yearlyMonthlyEquivalent: "4,999",
    monthlyStrikeThrough: "₹6,249",
    ctaLabel: "Start free trial",
    ctaHref: "#start-pilot",
    ctaPrimary: true,
    listTitle: "Everything in Starter, plus",
    features: [
      { lead: "3 entity workspaces,", rest: "multi-tier pricing" },
      {
        lead: "5,000 indexed RFQs",
        rest: "& rate records",
        subNote: "per month, then ₹1 each",
      },
      { lead: "One-click Quote PDF", rest: "with GST & discounts" },
      { lead: "Spend-limit policy", rest: "approval routing" },
      { lead: "Sales & support ops", rest: "shared inbox workflows" },
    ],
  },
  {
    id: "scale",
    name: "Scale",
    tagline: "For multi-branch groups with finance governance.",
    monthlyPrice: "14,999",
    yearlyMonthlyEquivalent: "11,999",
    monthlyStrikeThrough: "₹14,999",
    ctaLabel: "Book a demo",
    ctaHref: "#contact-sales",
    listTitle: "Everything in Growth, plus",
    features: [
      { lead: "10+ workspaces", rest: "& branch-isolated rules" },
      {
        lead: "25,000 indexed records",
        rest: "& price history",
        subNote: "per month, custom volume available",
      },
      { lead: "Custom ERP", rest: "& API adapters" },
      { lead: "Named approvers", rest: "& audit ledger exports" },
      { lead: "SSO controls", rest: "& dedicated finance sandbox" },
    ],
  },
];
