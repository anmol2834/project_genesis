import type { StaticImageData } from "next/image";
import avatarSalesRepImg from "@/public/images/hero/avatar-sales-rep.jpg";
import thumbQuoteDocImg from "@/public/images/hero/thumb-quote-doc.jpg";
import thumbSkuItemImg from "@/public/images/hero/thumb-sku-item.jpg";
import thumbInboxDigestImg from "@/public/images/hero/thumb-inbox-digest.jpg";
import rfqIntakeImg from "@/public/images/hero/rfq-intake.jpg";

export interface NavItem {
  label: string;
  href: string;
}

export const HERO_NAV_ITEMS: NavItem[] = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Use cases", href: "#use-cases" },
  { label: "Features", href: "#features" },
  { label: "Pricing", href: "#pricing" },
  { label: "FAQ", href: "#faq" },
];

export const HERO_TRUST_ITEMS: string[] = [
  "Prompt-driven AI",
  "Company data reasoning",
  "Hours done in minutes",
];

export type PilotScenarioId = "rfqQuote" | "directIssue" | "teamOps";

export interface PilotReasoningStep {
  source: string;
  detail: string;
}

export interface FormattedBullet {
  label: string;
  text: string;
}

export interface PilotQuoteLine {
  label: string;
  value: string;
  tone?: "default" | "discount" | "tax";
}

export interface PilotTaskItem {
  team: string;
  summary: string;
  status: string;
}

export interface PilotScenario {
  id: PilotScenarioId;
  attachmentLabel: string;
  prompt: string;
  reasoningTitle: string;
  reasoningSteps: PilotReasoningStep[];
  replyIntro: string;
  replyBullets: FormattedBullet[];
  quoteNumber: string;
  quoteBadge: string;
  cardThumb: StaticImageData;
  cardThumbAlt: string;
  buyerName: string;
  skuName: string;
  skuQty: string;
  quoteLines: PilotQuoteLine[];
  totalPayable: string;
  pdfFootNote: string;
  autopilotTasks: PilotTaskItem[];
}

export const PILOT_SCENARIOS: Record<PilotScenarioId, PilotScenario> = {
  rfqQuote: {
    id: "rfqQuote",
    attachmentLabel: "RFQ PDF attached",
    prompt:
      "Create a formal quote from the attached RFQ PDF with their active contract rates & GST",
    reasoningTitle: "Thought for 1.4s across 4 company databases",
    reasoningSteps: [
      {
        source: "Customers DB",
        detail: "Verified Narmada Eng. (Pune) · Tier 1",
      },
      {
        source: "Catalogue",
        detail: "Matched 25 × AC-2000 @ ₹1,200/unit",
      },
      {
        source: "Pricing & Policy",
        detail: "5% off + 18% GST · >₹30k triggers approval",
      },
    ],
    replyIntro: "Quote #QT-4092 ready for Narmada Engineering:",
    replyBullets: [
      {
        label: "Matched SKUs",
        text: "25 × AC-2000 @ ₹1,200/unit (Tier-1 rate)",
      },
      {
        label: "Tax & Totals",
        text: "5% off (-₹1,500) + 18% GST (₹5,130) = ₹33,630",
      },
      {
        label: "Next Action",
        text: "Staged PDF #QT-4092 & queued >₹30k approval",
      },
    ],
    quoteNumber: "QT-4092",
    quoteBadge: "PDF Ready",
    cardThumb: thumbSkuItemImg,
    cardThumbAlt: "CNC industrial rotary actuator AC-2000 product thumbnail",
    buyerName: "Narmada Engineering · Pune",
    skuName: "AC-2000 Servo Unit",
    skuQty: "25 units × ₹1,200",
    quoteLines: [
      { label: "Subtotal", value: "₹30,000" },
      { label: "Tier-1 Disc (5%)", value: "-₹1,500", tone: "discount" },
      { label: "Tax (18% GST)", value: "₹5,130", tone: "tax" },
    ],
    totalPayable: "₹33,630",
    pdfFootNote: "Exact decimal · Checksum verified",
    autopilotTasks: [
      {
        team: "Sales",
        summary: "Drafted customer reply email",
        status: "Ready",
      },
      {
        team: "Finance",
        summary: "Routed >₹30k approval gate",
        status: "Queued",
      },
      {
        team: "Support",
        summary: "Attached 48h dispatch SLA",
        status: "Synced",
      },
    ],
  },
  directIssue: {
    id: "directIssue",
    attachmentLabel: "Excel BOM attached",
    prompt:
      "Import this client Excel BOM, match every item to our price list, and generate the quote PDF",
    reasoningTitle: "Thought for 1.2s across ERP, prices & stock",
    reasoningSteps: [
      {
        source: "Sheet Parser",
        detail: "Extracted 14 line items from workbook",
      },
      {
        source: "Catalogue Match",
        detail: "13 exact SKU matches · 1 spec alternative",
      },
      {
        source: "Commercial Policy",
        detail: "Applied volume tier & 18% GST · Direct issue",
      },
    ],
    replyIntro: "Workbook parsed — Quote #QT-4098 built for Apex Foundry:",
    replyBullets: [
      {
        label: "SKU Resolution",
        text: "14/14 BOM lines mapped to verified catalogue",
      },
      {
        label: "Pricing & Tax",
        text: "₹1,18,500 taxable + ₹21,330 GST = ₹1,39,830",
      },
      {
        label: "Issue Ready",
        text: "Locked immutable PDF #QT-4098 for instant send",
      },
    ],
    quoteNumber: "QT-4098",
    quoteBadge: "Issued PDF",
    cardThumb: rfqIntakeImg,
    cardThumbAlt: "Engineering BOM quotation sheet thumbnail",
    buyerName: "Apex Foundry · Mumbai",
    skuName: "14 Industrial BOM Lines",
    skuQty: "100% SKU matched",
    quoteLines: [
      { label: "Subtotal", value: "₹1,25,000" },
      { label: "Volume Disc", value: "-₹6,500", tone: "discount" },
      { label: "Tax (18% GST)", value: "₹21,330", tone: "tax" },
    ],
    totalPayable: "₹1,39,830",
    pdfFootNote: "All 14 SKUs price-verified",
    autopilotTasks: [
      {
        team: "Quote PDF",
        summary: "Locked immutable PDF #QT-4098",
        status: "Done",
      },
      {
        team: "CRM Sync",
        summary: "Logged revision to deal timeline",
        status: "Done",
      },
      {
        team: "Inventory",
        summary: "Confirmed stock across 14 SKUs",
        status: "Locked",
      },
    ],
  },
  teamOps: {
    id: "teamOps",
    attachmentLabel: "Shared inbox synced",
    prompt:
      "Summarize today's pending RFQs, update overdue quotes with new prices, and draft client follow-ups",
    reasoningTitle: "Thought for 1.5s across inbox, CRM & price lists",
    reasoningSteps: [
      {
        source: "Shared Inbox",
        detail: "Scanned 18 unread RFQ & support threads",
      },
      {
        source: "Price Lists",
        detail: "Repriced 4 expiring quotes with Q4 rates",
      },
      {
        source: "Approval Queue",
        detail: "Flagged 2 high-value orders for sign-off",
      },
    ],
    replyIntro: "Processed 18 pending requests across Sales & Support:",
    replyBullets: [
      {
        label: "RFQs Drafted",
        text: "6 new quote drafts built from latest price lists",
      },
      {
        label: "Quote Renewals",
        text: "4 expiring quotes repriced to Q4 rates (₹2,84,000)",
      },
      {
        label: "Follow-ups",
        text: "Drafted 10 ready-to-send client & SLA replies",
      },
    ],
    quoteNumber: "BATCH-18",
    quoteBadge: "6 Quotes Ready",
    cardThumb: thumbInboxDigestImg,
    cardThumbAlt: "AI shared inbox and operations digest icon",
    buyerName: "Daily Inbox & Ops Digest",
    skuName: "6 New RFQs · 4 Renewals",
    skuQty: "18 client threads handled",
    quoteLines: [
      { label: "New RFQs Priced", value: "6 Drafts" },
      { label: "Expiring Repriced", value: "4 Renewed", tone: "discount" },
      { label: "Client Replies", value: "10 Drafted", tone: "tax" },
    ],
    totalPayable: "₹2,84,000",
    pdfFootNote: "Saved 4.2 hrs across Sales & Ops",
    autopilotTasks: [
      {
        team: "Sales",
        summary: "6 quote drafts & follow-ups ready",
        status: "Ready",
      },
      {
        team: "Support",
        summary: "Answered 8 delivery & spec tickets",
        status: "Sent",
      },
      {
        team: "Finance",
        summary: "2 high-value approvals queued",
        status: "Synced",
      },
    ],
  },
};

export const HERO_MEDIA: {
  salesAvatar: StaticImageData;
  pdfBadgeIcon: StaticImageData;
} = {
  salesAvatar: avatarSalesRepImg,
  pdfBadgeIcon: thumbQuoteDocImg,
};
