import type { TraceStepItem } from "../ai-elements/chain-of-thought";
import type { AgentToolCallItem } from "../ai-elements/tool";
import type { SourceCitationRef } from "../ai-elements/sources";
import type { PlanTaskItem } from "../ai-elements/plan";
import type { FileTreeNode } from "../ai-elements/artifacts";

export interface QuoteLineItem {
  id: string;
  sku: string;
  name: string;
  sourceRef: string;
  qty: number;
  unitPriceInr: number;
  discountPct: number;
}

export interface ProductLookupMatch {
  sku: string;
  productName: string;
  category: string;
  unitPriceInr: number;
  stockStatus: string;
  hsnCode: string;
  specs: string;
  excelSource: string;
  matchedFromRows: string;
}

export interface FormattedEmailDraft {
  id: string;
  to: string;
  subject: string;
  toneLabel: string;
  bodyLines: readonly string[];
}

export interface ScheduleReminderItem {
  id: string;
  title: string;
  kind: "Meeting" | "Shipping" | "Follow-up";
  dateTimeLabel: string;
  participantOrClient: string;
  alarms: {
    googleCalendar: boolean;
    clockAlarm: boolean;
    emailReminder: boolean;
  };
  status: "Scheduled" | "Active";
}

export type IntegrationGroupKey =
  | "sales-marketing"
  | "communication-collaboration";

export type IntegrationBrandKey =
  | "hubspot"
  | "mailchimp"
  | "klaviyo"
  | "slack"
  | "teams"
  | "google-workspace"
  | "zoom"
  | "notion"
  | "trello"
  | "custom";

export interface WorkspaceIntegrationItem {
  id: string;
  name: string;
  groupKey: IntegrationGroupKey;
  brandKey: IntegrationBrandKey;
  category: string;
  description: string;
  connected: boolean;
  detailLabel: string;
  webhookUrl?: string;
}

export const INTEGRATION_GROUPS: ReadonlyArray<{
  key: IntegrationGroupKey;
  title: string;
  subtitle: string;
}> = [
  {
    key: "sales-marketing",
    title: "Sales & Marketing Tools",
    subtitle: "Enhancing the efficiency and effectiveness of your sales and marketing activities",
  },
  {
    key: "communication-collaboration",
    title: "Communication & Collaboration",
    subtitle: "Enhancing the efficiency and effectiveness of team interactions and workflows",
  },
];

export interface WorkspaceMessage {
  id: string;
  role: "user" | "assistant";
  timestamp: string;
  text: string;
  streamPhase?: "thinking" | "tooling" | "text" | "done";
  pinned?: boolean;
  citation?: string;
  hasQuoteCard?: boolean;
  productMatches?: readonly ProductLookupMatch[];
  emailDraft?: FormattedEmailDraft;
  scheduleItem?: ScheduleReminderItem;
  reasoning?: {
    durationLabel: string;
    steps: readonly string[];
  };
  chainOfThought?: readonly TraceStepItem[];
  toolCalls?: readonly AgentToolCallItem[];
  plan?: {
    title: string;
    subtitle?: string;
    items: readonly PlanTaskItem[];
  };
  sources?: readonly SourceCitationRef[];
  fileTree?: {
    folderName: string;
    files: readonly FileTreeNode[];
  };
  codeArtifact?: {
    title: string;
    code: string;
  };
  confirmation?: {
    title: string;
    description: string;
    status: "pending" | "approved" | "rejected";
  };
  suggestions?: readonly string[];
  feedback?: "up" | "down" | null;
  hasCheckpoint?: boolean;
}

export interface WorkspaceToolItem {
  id: string;
  label: string;
  iconKey: "search" | "calendar" | "shield-check" | "bell" | "percent";
  promptSeed: string;
}

export type KnowledgeCategorySlug =
  | "company-info"
  | "products-services"
  | "policies-sla"
  | "coupons-offers"
  | "faqs-playbooks"
  | "tax-billing"
  | "brand-collateral"
  | "custom-datasets";

export const REQUIRED_KNOWLEDGE_CATEGORIES: readonly KnowledgeCategorySlug[] = [
  "company-info",
  "products-services",
];

export interface KnowledgeCategoryMeta {
  slug: KnowledgeCategorySlug;
  label: string;
  shortLabel: string;
  description: string;
  acceptedFormats: string;
  acceptInputAttr: string;
  acceptedExtensions: readonly string[];
  isTabular: boolean;
  manualOnly?: boolean;
  accentColor: string;
  required?: boolean;
  sampleCsvHeader: string;
  sampleCsvRows: readonly string[];
}

export const COMPANY_INDUSTRIES = [
  "Industrial Manufacturing & Automation",
  "Electrical, Electronics & Semiconductors",
  "Automotive, EV & Auto Components",
  "Aerospace, Defense & Precision Engineering",
  "Construction, EPC, Infrastructure & Real Estate",
  "Chemicals, Petrochemicals & Plastics",
  "Pharmaceuticals, Healthcare & Medical Devices",
  "Agriculture, Food Processing & Cold Chain",
  "Textiles, Apparel & Footwear",
  "Metallurgy, Steel, Mining & Heavy Machinery",
  "Renewable Energy, Solar, Power & Utilities",
  "B2B Wholesale, Trading & Distribution",
  "Logistics, Freight, Warehousing & Supply Chain",
  "IT Services, SaaS, Cloud & Cybersecurity",
  "AI, Data Analytics & Enterprise Software",
  "Telecom, Networking & Hardware Systems",
  "Printing, Packaging & Paper Products",
  "Hospitality, Catering & Facility Management",
  "Education, EdTech & Corporate Training",
  "Financial Services, FinTech & Insurance",
  "Marketing, Media & Creative Agencies",
  "Legal, Accounting & Professional Consulting",
  "Retail, E-Commerce & D2C Brands",
  "Environmental, Water Treatment & Waste Tech",
  "Government, Defense & Public Sector Supply",
  "Other / Multi-Industry Enterprise",
] as const;

export const KNOWLEDGE_CATEGORIES: readonly KnowledgeCategoryMeta[] = [
  {
    slug: "company-info",
    label: "Company Info",
    shortLabel: "Company Info",
    description: "Legal company name, website, industry, office address, contacts, business hours & overview",
    acceptedFormats: "Manual Entry Only",
    acceptInputAttr: "",
    acceptedExtensions: [],
    isTabular: false,
    manualOnly: true,
    accentColor: "#3b82f6",
    required: true,
    sampleCsvHeader: "field_name,value,section,visibility,notes",
    sampleCsvRows: [
      '"Legal Name","Anmol Enterprise Pvt Ltd","Identity","Quotes & Emails","Printed on official headers"',
      '"Company Website","https://anmolenterprise.com","Identity","Public & Emails","Official website URL"',
      '"Industry","Industrial Manufacturing & Automation","Identity","Internal & AI","Guides AI technical terminology"',
      '"Registered Office","Plot 42, MIDC Industrial Estate, Pune 411026","Contacts","Public","Primary headquarters & billing address"',
      '"Official Sales Email","sales@anmolenterprise.com","Contacts","Public","Primary RFQ & quote reply email"',
      '"Primary Phone","(+91) 98200 11223","Contacts","Public","Direct buyer & WhatsApp desk"',
      '"Business Hours","Mon–Fri 09:30 AM–06:30 PM · Sat 10:00 AM–02:00 PM","Schedule","Public & AI","Operating hours for scheduling"',
      '"Overview","Manufacturer of IP66 industrial actuators, torque valves, and automated assembly kits across India & MENA.","AI Context","Public & Proposals","Core business bio & USPs"',
    ],
  },
  {
    slug: "products-services",
    label: "Products & Services",
    shortLabel: "Products & Pricing",
    description: "SKU masters, pricing & rate cards, service packages & stock sheets",
    acceptedFormats: "Tabular Only: XLSX, XLS, CSV",
    acceptInputAttr: ".xlsx,.xls,.csv",
    acceptedExtensions: [".xlsx", ".xls", ".csv"],
    isTabular: true,
    accentColor: "#6366f1",
    required: true,
    sampleCsvHeader: "sku,product_name,category,hsn_code,unit_price_inr,tier_discount_pct,stock_qty,specs",
    sampleCsvRows: [
      'ACT-48V-IND,"Industrial Actuator 48V Flange",Actuators,8501.31,8400,5,240,"IP66 · 140Nm Peak"',
      'MNT-KIT-09,"Anti-Vibration Bracket Kit",Mounting,7326.90,1450,0,420,"304 Stainless Steel"',
    ],
  },
  {
    slug: "policies-sla",
    label: "Policies & SLAs",
    shortLabel: "Policies",
    description: "Warranty, return/refund rules, NDAs, dispatch SLAs & compliance",
    acceptedFormats: "PDF, DOCX, MD, TXT",
    acceptInputAttr: ".pdf,.docx,.doc,.md,.txt",
    acceptedExtensions: [".pdf", ".docx", ".doc", ".md", ".txt"],
    isTabular: false,
    accentColor: "#0ea5e9",
    sampleCsvHeader: "policy_id,title,effective_date,summary,approval_required",
    sampleCsvRows: [
      'POL-RET-01,"Standard 14-Day Industrial Return Policy",2026-01-01,"Unused sealed spares eligible within 14 days",false',
      'POL-APP-30K,"High-Value Quote Sign-off Gate",2026-01-01,"Quotes above ₹30,000 require Manager approval before PDF",true',
    ],
  },
  {
    slug: "coupons-offers",
    label: "Coupons & Offers",
    shortLabel: "Coupons",
    description: "Promo codes, seasonal rebates, bundle schemes & min-order offers",
    acceptedFormats: "Tabular Only: XLSX, XLS, CSV",
    acceptInputAttr: ".xlsx,.xls,.csv",
    acceptedExtensions: [".xlsx", ".xls", ".csv"],
    isTabular: true,
    accentColor: "#f97316",
    sampleCsvHeader: "coupon_code,offer_title,discount_type,discount_value,min_order_inr,valid_until,eligibility",
    sampleCsvRows: [
      'Q4PARTNER5,"Partner Volume Rebate 5%",percent,5,50000,2026-12-31,"Verified B2B channel buyers"',
      'BULK2500,"Flat ₹2,500 Freight Waiver",flat_inr,2500,35000,2026-12-31,"All prepaid orders"',
    ],
  },
  {
    slug: "faqs-playbooks",
    label: "FAQs & Sales Playbooks",
    shortLabel: "FAQs",
    description: "Client Q&A pairs, objection handling & troubleshooting scripts",
    acceptedFormats: "PDF, DOCX, CSV, XLSX, MD, TXT",
    acceptInputAttr: ".pdf,.docx,.doc,.csv,.xlsx,.xls,.md,.txt",
    acceptedExtensions: [".pdf", ".docx", ".doc", ".csv", ".xlsx", ".xls", ".md", ".txt"],
    isTabular: false,
    accentColor: "#ec4899",
    sampleCsvHeader: "question,approved_answer,audience,category_tag",
    sampleCsvRows: [
      '"What is the warranty on 48V Flanged Actuators?","24-month OEM replacement warranty covering coil & gearbox seals.","Buyers","Warranty"',
      '"Do you support custom IP68 sealing?","Yes, 10-day custom build surcharge ₹1,150/unit.","Enterprise RFQ","Specs"',
    ],
  },
  {
    slug: "tax-billing",
    label: "Tax, HSN & Billing",
    shortLabel: "Tax & Billing",
    description: "HSN/SAC GST slabs, 0% LUT export rules & billing matrices",
    acceptedFormats: "Tabular Only: XLSX, XLS, CSV",
    acceptInputAttr: ".xlsx,.xls,.csv",
    acceptedExtensions: [".xlsx", ".xls", ".csv"],
    isTabular: true,
    accentColor: "#8b5cf6",
    sampleCsvHeader: "hsn_code,description,gst_pct,lut_eligible,notes",
    sampleCsvRows: [
      '8501.31,"DC Motors & Electric Actuators",18,true,"Standard GST 18% domestic; 0% under valid LUT export"',
      '8481.80,"Industrial Control Valves",12,true,"Concessional project rate when certificate attached"',
    ],
  },
  {
    slug: "brand-collateral",
    label: "Brand & Templates",
    shortLabel: "Brand Kit",
    description: "Company profile, letterhead tone, quote cover blocks & brochures",
    acceptedFormats: "PDF, DOCX, MD, TXT",
    acceptInputAttr: ".pdf,.docx,.doc,.md,.txt",
    acceptedExtensions: [".pdf", ".docx", ".doc", ".md", ".txt"],
    isTabular: false,
    accentColor: "#eab308",
    sampleCsvHeader: "asset_name,channel,tone,usage_rule",
    sampleCsvRows: [
      '"Executive Quote Cover Note","PDF & Email","Crisp consultative B2B","Auto-prepend to formal enterprise RFQs"',
    ],
  },
  {
    slug: "custom-datasets",
    label: "Custom Company Data",
    shortLabel: "Custom Data",
    description: "Vendor lists, warehouse locations, branches, SOPs & internal sheets",
    acceptedFormats: "XLSX, CSV, PDF, DOCX, JSON, MD, TXT",
    acceptInputAttr: ".xlsx,.xls,.csv,.pdf,.docx,.doc,.json,.md,.txt",
    acceptedExtensions: [".xlsx", ".xls", ".csv", ".pdf", ".docx", ".doc", ".json", ".md", ".txt"],
    isTabular: false,
    accentColor: "#14b8a6",
    sampleCsvHeader: "record_id,title,department,content",
    sampleCsvRows: [
      'WH-MUM-01,"Mumbai Bhiwandi Hub Cutoff","Logistics","Same-day dispatch for approved orders before 3:30 PM IST"',
    ],
  },
];

export function inferKnowledgeCategory(fileName: string): KnowledgeCategorySlug {
  const lower = fileName.toLowerCase();
  if (/(company|about|profile|gstin|cin|office|address|signatory|bank|overview)/.test(lower)) {
    return "company-info";
  }
  if (/(coupon|promo|offer|discount|scheme|rebate|voucher)/.test(lower)) {
    return "coupons-offers";
  }
  if (/(catalog|product|sku|inventory|stock|service|item|rate|price|pricing|tier|tariff|freight)/.test(lower)) {
    return "products-services";
  }
  if (/(policy|policies|sla|terms|warranty|nda|compliance|approval)/.test(lower)) {
    return "policies-sla";
  }
  if (/(faq|playbook|script|qna|support|guide)/.test(lower)) {
    return "faqs-playbooks";
  }
  if (/(tax|gst|hsn|sac|lut|bank|invoice|billing|msme)/.test(lower)) {
    return "tax-billing";
  }
  if (/(brand|brochure|template|letterhead|profile|deck)/.test(lower)) {
    return "brand-collateral";
  }
  return "custom-datasets";
}

export interface KnowledgeDocItem {
  id: string;
  fileName: string;
  docType: "PDF" | "XLSX" | "DOCX" | "CSV" | "JSON" | "SNIPPET";
  category: string;
  categorySlug?: KnowledgeCategorySlug;
  pagesOrRows: string;
  updatedAt: string;
  status: "Indexed" | "Verified" | "Processing";
  summary?: string;
  chunksCount?: number;
  priorityPinned?: boolean;
  tags?: readonly string[];
  previewRows?: readonly string[];
}

export interface QuoteProjectItem {
  id: string;
  quoteNumber: string;
  clientName: string;
  valueInr: number;
  status: "Final Issued" | "Draft · Needs Approval" | "Draft";
  owner: string;
  updatedAt: string;
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  preview: string;
  timestamp: string;
}

export const SIDEBAR_WORKFLOWS: readonly WorkspaceToolItem[] = [
  {
    id: "company-product-qa",
    label: "Product & Company Q&A",
    iconKey: "search",
    promptSeed:
      "Find high-torque 48V actuator for heavy conveyor from our Excel catalogue with full specs and approved price.",
  },
  {
    id: "schedule-meeting-shipping",
    label: "Schedule",
    iconKey: "calendar",
    promptSeed:
      "Schedule shipping dispatch and buyer review call tomorrow at 11:00 AM with Google Calendar, clock, and email alarms.",
  },
  {
    id: "approval-queue",
    label: "Human Approval Queue",
    iconKey: "shield-check",
    promptSeed:
      "Show pending quotation drafts awaiting human sign-off before final issuance.",
  },
  {
    id: "follow-up-reminders",
    label: "Follow-up Reminders",
    iconKey: "bell",
    promptSeed:
      "Set a 48-hour follow-up reminder via Email and Clock alarm for unconfirmed client drafts.",
  },
  {
    id: "tax-gst-rules",
    label: "Tax & GST",
    iconKey: "percent",
    promptSeed:
      "Review HSN tax classifications, 18% GST vs 12% GST vs 0% LUT export rules, and margin breakup.",
  },
];

export const INITIAL_QUOTE_LINES: readonly QuoteLineItem[] = [
  {
    id: "line-1",
    sku: "ACT-48V-IND",
    name: "Industrial Actuator 48V Flange",
    sourceRef: "Master_Catalog_142k.xlsx · Row 48,912",
    qty: 4,
    unitPriceInr: 8400,
    discountPct: 5,
  },
  {
    id: "line-2",
    sku: "MNT-KIT-09",
    name: "Heavy-Duty Mounting Bracket Kit",
    sourceRef: "Q4_Approved_Rate_Card.xlsx · B22",
    qty: 4,
    unitPriceInr: 1450,
    discountPct: 0,
  },
  {
    id: "line-3",
    sku: "SRV-ONBOARD",
    name: "On-Site Calibration & SLA Check",
    sourceRef: "Enterprise_Master_SLA_2026.pdf · p.4",
    qty: 1,
    unitPriceInr: 4500,
    discountPct: 0,
  },
];

export const INITIAL_KNOWLEDGE_DOCS: readonly KnowledgeDocItem[] = [
  {
    id: "doc-1",
    fileName: "Master_Product_Catalog_142k.xlsx",
    docType: "XLSX",
    category: "Products & Services",
    categorySlug: "products-services",
    pagesOrRows: "1,42,800 SKU rows",
    updatedAt: "Today, 1:40 PM",
    status: "Indexed",
    summary: "Complete multi-plant industrial actuators, mounting hardware, HSN codes & stock availability.",
    chunksCount: 4820,
    priorityPinned: true,
    tags: ["SKU Master", "1.42L Rows", "HSN Tagged"],
    previewRows: [
      "Row 48,912 · ACT-48V-IND · Industrial Actuator 48V Flange · ₹8,400 · In Stock (240)",
      "Row 48,919 · MNT-KIT-09 · Precision Bracket Kit · ₹1,450 · In Stock (420)",
    ],
  },
  {
    id: "doc-2",
    fileName: "Q4_Approved_Rate_Card.xlsx",
    docType: "XLSX",
    category: "Products & Services",
    categorySlug: "products-services",
    pagesOrRows: "340 contract SKUs",
    updatedAt: "Today, 11:20 AM",
    status: "Verified",
    summary: "Partner volume tiers, contract floor pricing, and regional freight rate rules.",
    chunksCount: 184,
    priorityPinned: true,
    tags: ["Floor Pricing", "Volume Tiers"],
    previewRows: [
      "Row B22 · Partner Tier A · 5% automatic rebate on 4+ actuators",
      "Row C09 · OEM Annual Contract · Net 30 Days billing",
    ],
  },
  {
    id: "doc-3",
    fileName: "Enterprise_Master_SLA_2026.pdf",
    docType: "PDF",
    category: "Policies & SLAs",
    categorySlug: "policies-sla",
    pagesOrRows: "18 pages · Cited",
    updatedAt: "Yesterday",
    status: "Verified",
    summary: "Dispatch SLAs, 24-month OEM warranty terms, and standard commercial indemnity clauses.",
    chunksCount: 92,
    priorityPinned: true,
    tags: ["Warranty 24m", "SLA 4 Days"],
    previewRows: [
      "Page 4 §2.1 · Standard delivery window 4 business days from confirmed PO",
      "Page 9 §5.3 · Sealed unit warranty covers coil & gearbox for 24 months",
    ],
  },
  {
    id: "doc-4",
    fileName: "Active_Seasonal_Coupons_&_Offers.csv",
    docType: "CSV",
    category: "Coupons & Offers",
    categorySlug: "coupons-offers",
    pagesOrRows: "18 live promo rules",
    updatedAt: "Today, 10:05 AM",
    status: "Verified",
    summary: "Active B2B discount coupons, freight waivers, and minimum-order bundle promotions.",
    chunksCount: 36,
    priorityPinned: true,
    tags: ["Q4PARTNER5", "BULK2500", "Promo Rules"],
    previewRows: [
      "Q4PARTNER5 · 5% Partner Volume Rebate · Min Order ₹50,000 · Valid till 31 Dec",
      "BULK2500 · Flat ₹2,500 Freight Waiver · Min Order ₹35,000 · Prepaid B2B",
    ],
  },
  {
    id: "doc-5",
    fileName: "Spend_Policy_Approval_Matrix.pdf",
    docType: "PDF",
    category: "Policies & SLAs",
    categorySlug: "policies-sla",
    pagesOrRows: "Draft first · Gate > ₹30k",
    updatedAt: "3 days ago",
    status: "Verified",
    summary: "Mandatory human sign-off rules for quotes above ₹30,000 and discretionary discounts.",
    chunksCount: 44,
    priorityPinned: false,
    tags: ["Approval Gate", "Governance"],
    previewRows: [
      "Section 1.2 · Quotes exceeding ₹30,000 require Approver confirmation prior to Final PDF",
    ],
  },
  {
    id: "doc-6",
    fileName: "GST_HSN_Export_LUT_Matrix_2026.csv",
    docType: "CSV",
    category: "Tax, HSN & Billing",
    categorySlug: "tax-billing",
    pagesOrRows: "112 HSN mappings",
    updatedAt: "4 days ago",
    status: "Verified",
    summary: "Authoritative HSN/SAC GST percentages (18%, 12%, 5%) and 0% LUT export compliance.",
    chunksCount: 68,
    priorityPinned: false,
    tags: ["HSN 8501", "18% / 12% GST", "0% LUT"],
    previewRows: [
      "HSN 8501.31 · Electric Actuators · 18% GST Domestic / 0% Under Bond LUT",
      "HSN 7326.90 · Steel Mounting Kits · 18% GST",
    ],
  },
  {
    id: "doc-7",
    fileName: "Buyer_Objections_&_Tech_FAQ.docx",
    docType: "DOCX",
    category: "FAQs & Playbooks",
    categorySlug: "faqs-playbooks",
    pagesOrRows: "64 Q&A pairs",
    updatedAt: "Last week",
    status: "Indexed",
    summary: "Verified sales responses for lead times, IP68 upgrades, and certification queries.",
    chunksCount: 128,
    priorityPinned: false,
    tags: ["Sales Playbook", "Tech Specs"],
    previewRows: [
      "Q: Custom IP68 waterproof potting available? · A: Yes, +₹1,150/unit with 10-day lead time",
    ],
  },
];

export const INITIAL_QUOTE_PROJECTS: readonly QuoteProjectItem[] = [
  {
    id: "proj-1",
    quoteNumber: "DRF-2026-1042",
    clientName: "Bharat Heavy Systems Pvt. Ltd.",
    valueInr: 49820,
    status: "Draft · Needs Approval",
    owner: "You",
    updatedAt: "Just now",
  },
  {
    id: "proj-2",
    quoteNumber: "QT-2026-1039",
    clientName: "Tara Design Studio",
    valueInr: 24800,
    status: "Final Issued",
    owner: "Sales Ops",
    updatedAt: "2 hours ago",
  },
  {
    id: "proj-3",
    quoteNumber: "DRF-2026-1035",
    clientName: "Saha Field Infrastructure",
    valueInr: 86250,
    status: "Draft",
    owner: "You",
    updatedAt: "Yesterday",
  },
];

export const INITIAL_SCHEDULES: readonly ScheduleReminderItem[] = [
  {
    id: "sch-1",
    title: "Dispatch 4× Actuator Units (Bharat Heavy)",
    kind: "Shipping",
    dateTimeLabel: "Today · 4:00 PM",
    participantOrClient: "Bharat Heavy Logistics Gate-3",
    alarms: { googleCalendar: true, clockAlarm: true, emailReminder: true },
    status: "Scheduled",
  },
  {
    id: "sch-2",
    title: "Buyer Call: Q4 SLA Rate Review",
    kind: "Meeting",
    dateTimeLabel: "Today · 4:00 PM",
    participantOrClient: "priya.nair@tara-studio.in",
    alarms: { googleCalendar: true, clockAlarm: true, emailReminder: false },
    status: "Scheduled",
  },
  {
    id: "sch-3",
    title: "Follow-up on DRF-2026-1042 Approval",
    kind: "Follow-up",
    dateTimeLabel: "Today · 4:00 PM",
    participantOrClient: "arjun.mehta@bharatheavy.in",
    alarms: { googleCalendar: false, clockAlarm: true, emailReminder: true },
    status: "Active",
  },
  {
    id: "sch-4",
    title: "Site Inspection Checklist Follow-up",
    kind: "Follow-up",
    dateTimeLabel: "Tomorrow · 10:30 AM",
    participantOrClient: "ops@sahafield.in",
    alarms: { googleCalendar: true, clockAlarm: true, emailReminder: true },
    status: "Active",
  },
  {
    id: "sch-5",
    title: "Quarterly Price Card Expiry Alert",
    kind: "Follow-up",
    dateTimeLabel: "Fri · 11:00 AM",
    participantOrClient: "Finance & Sales Ops",
    alarms: { googleCalendar: true, clockAlarm: false, emailReminder: true },
    status: "Active",
  },
];

export const INITIAL_INTEGRATIONS: readonly WorkspaceIntegrationItem[] = [
  {
    id: "int-hubspot",
    name: "HubSpot",
    groupKey: "sales-marketing",
    brandKey: "hubspot",
    category: "CRM & Sales",
    description:
      "Offers tools for lead generation, email marketing, and customer service.",
    connected: true,
    detailLabel: "Syncing leads & quotes",
    webhookUrl: "https://api.hubapi.com/crm/v3/objects/deals",
  },
  {
    id: "int-mailchimp",
    name: "Mailchimp",
    groupKey: "sales-marketing",
    brandKey: "mailchimp",
    category: "Email Campaigns",
    description:
      "Email marketing tool offering audience segmentation & campaign outreach.",
    connected: true,
    detailLabel: "Audience lists active",
    webhookUrl: "https://us1.api.mailchimp.com/3.0/campaigns",
  },
  {
    id: "int-klaviyo",
    name: "Klaviyo",
    groupKey: "sales-marketing",
    brandKey: "klaviyo",
    category: "Lifecycle Automation",
    description:
      "Email and SMS marketing platform with behavioral segmentation and automated personalization.",
    connected: true,
    detailLabel: "Flows & SMS active",
    webhookUrl: "https://a.klaviyo.com/api/events",
  },
  {
    id: "int-slack",
    name: "Slack",
    groupKey: "communication-collaboration",
    brandKey: "slack",
    category: "Team Messaging",
    description:
      "Real-time team messaging platform for communication, collaboration, and workflow coordination.",
    connected: true,
    detailLabel: "Posting approvals to #quotes",
    webhookUrl: "https://hooks.slack.com/services/workspace/approvals",
  },
  {
    id: "int-teams",
    name: "Microsoft Teams",
    groupKey: "communication-collaboration",
    brandKey: "teams",
    category: "Unified Comms",
    description:
      "Unified workspace supporting meetings, messaging, collaboration, scheduling, and sharing.",
    connected: true,
    detailLabel: "Calendar & alerts synced",
    webhookUrl: "https://graph.microsoft.com/v1.0/teams/channels",
  },
  {
    id: "int-google-workspace",
    name: "Google Workspace",
    groupKey: "communication-collaboration",
    brandKey: "google-workspace",
    category: "Productivity & Docs",
    description:
      "Integrated tools for communication, document collaboration, storage, productivity, and teamwork.",
    connected: true,
    detailLabel: "Drive, Gmail & Calendar active",
    webhookUrl: "https://www.googleapis.com/calendar/v3/calendars/primary",
  },
  {
    id: "int-zoom",
    name: "Zoom",
    groupKey: "communication-collaboration",
    brandKey: "zoom",
    category: "Video Conferencing",
    description:
      "Video communication platform enabling meetings, webinars, messaging, collaboration, and remote calls.",
    connected: false,
    detailLabel: "Not connected",
    webhookUrl: "https://api.zoom.us/v2/users/me/meetings",
  },
  {
    id: "int-notion",
    name: "Notion",
    groupKey: "communication-collaboration",
    brandKey: "notion",
    category: "Knowledge & Wiki",
    description:
      "All-in-one workspace for collaboration, documentation, project organization, and team portals.",
    connected: false,
    detailLabel: "Not connected",
    webhookUrl: "https://api.notion.com/v1/pages",
  },
  {
    id: "int-trello",
    name: "Trello",
    groupKey: "communication-collaboration",
    brandKey: "trello",
    category: "Task Boards",
    description:
      "Board-based collaboration tool for organizing tasks, projects, teamwork, and workflow visualization.",
    connected: false,
    detailLabel: "Not connected",
    webhookUrl: "https://api.trello.com/1/boards",
  },
];

export const CHAT_HISTORY_SEED: readonly ChatThreadSummary[] = [
  {
    id: "thread-1",
    title: "Bharat Heavy RFQ → Draft Quote",
    preview: "Draft ready · Awaiting human approval",
    timestamp: "Today, 2:03 PM",
  },
  {
    id: "thread-2",
    title: "Find 48V High-Torque Actuator",
    preview: "Matched in 1.42L row Excel catalog",
    timestamp: "Yesterday",
  },
  {
    id: "thread-3",
    title: "Schedule Dispatch & Alarms",
    preview: "Google Calendar + Clock + Email reminder",
    timestamp: "2 days ago",
  },
];

export const MODEL_OPTIONS = [
  { id: "proxipilot-2.4", label: "proxipilot 2.4", badge: "Cited" },
  { id: "proxipilot-fast", label: "proxipilot Fast", badge: "Search" },
  { id: "proxipilot-audit", label: "proxipilot Audit", badge: "Strict" },
] as const;

export const OUTPUT_FORMATS = [
  "Auto (Smart Output)",
  "Quote Draft → PDF",
  "Formatted Email",
  "Calendar + Alarms",
] as const;

export const PRICING_SOURCES = [
  { id: "full-index", region: "IN", label: "Company Docs + 1.42L SKUs" },
  { id: "latest-sla", region: "IN", label: "Latest Approved SLA" },
  { id: "strict-verified", region: "IN", label: "Strict Verified Only" },
] as const;

export const APPROVAL_RULES = [
  "Draft First · Gate > ₹30,000",
  "Always Human Approval First",
  "Manager Sign-off Required",
] as const;

export const TAX_MODES = [
  {
    id: "gst-18",
    label: "18% GST",
    sub: "Standard industrial machinery & services · HSN 8501",
    rate: 0.18,
  },
  {
    id: "gst-12",
    label: "12% GST",
    sub: "Concessional industrial components · HSN 8481",
    rate: 0.12,
  },
  {
    id: "export-0",
    label: "0% LUT",
    sub: "Zero-rated Export / SEZ supply under Letter of Undertaking",
    rate: 0,
  },
] as const;

export const CITATION_MODES = [
  "Page + Excel Row Proof",
  "Inline Audit Trail",
  "Compact Source Tag",
] as const;

export const SAMPLE_RFQS = [
  "BharatHeavy_Motor_RFQ.pdf",
  "Master_Catalog_142k.xlsx",
  "Client_Site_Checklist.docx",
] as const;

export function slugToCompanyName(slug: string): string {
  const cleaned = decodeURIComponent(slug || "proxipilot-workspace")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!cleaned) return "proxipilot workspace";
  return cleaned
    .split(" ")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

export function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function buildAssistantReply(
  prompt: string,
  companyName: string,
  userName: string,
  pricingSourceLabel: string,
  approvalRule: string
): Omit<WorkspaceMessage, "id" | "role" | "timestamp"> {
  const lower = prompt.toLowerCase().trim();
  const firstName = userName.split(/\s+/)[0] || "there";

  const isGreeting =
    /^(hi|hii|hiii|hello|helo|hey|heyy|namaste|hlo|yo|kaisa\s*hai|kaise\s*ho|kya\s*haal|sab\s*badhiya|how\s*are\s*you|howdy|good\s*(morning|evening|afternoon))\b/.test(
      lower
    );

  if (isGreeting) {
    return {
      text: `Hey ${firstName}! Welcome inside ${companyName}'s AI workspace. Ask anything about company policies, search lakhs of Excel product rows by description, draft formatted client emails, generate RFQ drafts for approval, or schedule shipments & calls with Calendar, Clock, and Email alarms.`,
      reasoning: {
        durationLabel: "0.4s",
        steps: [
          `Connected to ${companyName}'s isolated workspace (${pricingSourceLabel}).`,
          "Loaded Knowledge Index, Email Drafter, Draft→Quote Pipeline, and Alarm Scheduler.",
        ],
      },
      sources: [
        {
          id: "src-greet-1",
          label: "Master_Product_Catalog_142k.xlsx",
          location: "1,42,800 SKUs indexed",
          excerpt: "Instant lexical & semantic lookup across full catalogue.",
        },
        {
          id: "src-greet-2",
          label: "Enterprise_Master_SLA_2026.pdf",
          location: "Company Rules",
          excerpt: `Governance active: ${approvalRule}.`,
        },
      ],
      suggestions: [
        "Find 48V conveyor actuator in Excel catalog",
        "Analyze RFQ → Draft for approval",
        "Draft formatted buyer email",
        "Schedule shipping tomorrow with alarms",
      ],
    };
  }

  // 1. Scheduling / Meetings / Shipping / Alarms / Follow-up Reminders
  if (
    lower.includes("schedule") ||
    lower.includes("meeting") ||
    lower.includes("shipping") ||
    lower.includes("dispatch") ||
    lower.includes("alarm") ||
    lower.includes("calendar") ||
    lower.includes("reminder") ||
    lower.includes("remind") ||
    lower.includes("follow-up") ||
    lower.includes("followup")
  ) {
    const isShipping = lower.includes("ship") || lower.includes("dispatch");
    const kind: "Meeting" | "Shipping" | "Follow-up" = isShipping
      ? "Shipping"
      : lower.includes("follow") || lower.includes("remind")
        ? "Follow-up"
        : "Meeting";

    const scheduleItem: ScheduleReminderItem = {
      id: `sch-${Date.now()}`,
      title: isShipping
        ? `Scheduled Dispatch · ${companyName} Order`
        : kind === "Follow-up"
          ? "Client Quote & Terms Follow-up"
          : `Client Review Call · ${companyName}`,
      kind,
      dateTimeLabel: lower.includes("tomorrow")
        ? "Tomorrow · 11:00 AM IST"
        : "Next Business Day · 10:30 AM IST",
      participantOrClient: isShipping
        ? "Warehouse Bay 2 · Carrier Dispatch"
        : "procurement@bharatheavy.in",
      alarms: {
        googleCalendar: true,
        clockAlarm: true,
        emailReminder: true,
      },
      status: "Scheduled",
    };

    return {
      text: `Scheduled "${scheduleItem.title}" and armed multi-channel reminders across Google Calendar, Clock Alarm, and Email alerts. It's now live under your Tasks & Reminders view.`,
      scheduleItem,
      reasoning: {
        durationLabel: "0.6s",
        steps: [
          "Parsed requested date/time and operation type cleanly.",
          "Enabled Google Calendar sync, 15-min Clock chime alarm, and Email reminder.",
        ],
      },
      toolCalls: [
        {
          id: "tool-sch-1",
          toolName: "schedule_event_and_alarms",
          status: "completed",
          inputSummary: `type="${kind}", channels=["Google Calendar","Clock","Email"]`,
          outputSummary: `scheduled="${scheduleItem.dateTimeLabel}", alarmsArmed=3`,
        },
      ],
      suggestions: [
        "Draft confirmation email for this schedule",
        "View Tasks & Reminders in sidebar",
      ],
    };
  }

  // 2. Email Drafting
  if (lower.includes("email") || lower.includes("mail") || lower.includes("reply") || lower.includes("letter")) {
    const emailDraft: FormattedEmailDraft = {
      id: `mail-${Date.now()}`,
      to: "procurement@bharatheavy.in",
      subject: `Quotation Terms, Delivery Schedule & Next Steps — ${companyName}`,
      toneLabel: "Formal B2B Format",
      bodyLines: [
        "Dear Rajesh & Procurement Team,",
        `Thank you for sharing your requirements with ${companyName}. Please find below our verified commercial summary backed by our current Q4 Master Agreement:`,
        "• Delivery Timeline: Dispatch scheduled within 4 business days of PO approval.",
        "• Applicable Tax: 18% GST (HSN 8501) · Validity: 15 calendar days.",
        "Kindly review the attached draft and confirm if you'd like us to lock your dispatch slot.",
        `Warm regards,\n${userName}\n${companyName}`,
      ],
    };

    return {
      text: `Drafted a clean, formatted business email grounded in ${companyName}'s verified SLA terms. You can copy it directly or dispatch via your connected Gmail integration.`,
      emailDraft,
      reasoning: {
        durationLabel: "0.7s",
        steps: [
          "Pulled verified dispatch window & GST clauses from SLA docs.",
          "Structured greeting, bullet summary, and signature cleanly.",
        ],
      },
      toolCalls: [
        {
          id: "tool-mail-1",
          toolName: "compose_formatted_email",
          status: "completed",
          inputSummary: `recipient="${emailDraft.to}", template="b2b_commercial_followup"`,
          outputSummary: "formatted=true, slaClausesVerified=2",
        },
      ],
      sources: [
        {
          id: "src-mail-1",
          label: "Enterprise_Master_SLA_2026.pdf",
          location: "Section 2 · Delivery & Validity",
          excerpt: "Standard dispatch 4 business days · Quote validity 15 days.",
        },
      ],
      suggestions: [
        "Schedule follow-up reminder in 48 hours",
        "Prepare Draft Quote for approval",
      ],
    };
  }

  // 3. Fuzzy / Indirect Product Lookup across Lakhs of Excel Rows
  if (
    lower.includes("product") ||
    lower.includes("catalog") ||
    lower.includes("catalogue") ||
    lower.includes("sku") ||
    lower.includes("actuator") ||
    lower.includes("motor") ||
    lower.includes("conveyor") ||
    lower.includes("find ") ||
    lower.includes("search ") ||
    lower.includes("detail") ||
    lower.includes("excel") ||
    lower.includes("lakh")
  ) {
    const productMatches: readonly ProductLookupMatch[] = [
      {
        sku: "ACT-48V-IND",
        productName: "Heavy-Duty 48V High-Torque Flange Actuator",
        category: "Industrial Motion & Drives",
        unitPriceInr: 8400,
        stockStatus: "In Stock · 180 units ready",
        hsnCode: "8501.31",
        specs: "48V DC · 140 Nm peak torque · IP66 sealed · ISO Flange Mount",
        excelSource: "Master_Product_Catalog_142k.xlsx · Row 48,912",
        matchedFromRows: "1,42,800 rows scanned in 42ms",
      },
      {
        sku: "MNT-KIT-09",
        productName: "Precision Anti-Vibration Conveyor Bracket Kit",
        category: "Mounting Hardware",
        unitPriceInr: 1450,
        stockStatus: "In Stock · 420 kits ready",
        hsnCode: "7326.90",
        specs: "304 Stainless Steel · Compatible with ACT-48V-IND flange pattern",
        excelSource: "Master_Product_Catalog_142k.xlsx · Row 48,919",
        matchedFromRows: "1,42,800 rows scanned in 42ms",
      },
    ];

    return {
      text: `Matched exact products from your 1.42 lakh+ row Excel catalog using your description — full specs, stock status, HSN, and verified pricing below:`,
      productMatches,
      reasoning: {
        durationLabel: "0.5s",
        steps: [
          "Converted indirect product description into voltage, torque & mount attributes.",
          "Scanned 1,42,800 Excel SKU rows via hybrid lexical + semantic index.",
          "Cross-checked unit pricing against Q4_Approved_Rate_Card.xlsx.",
        ],
      },
      chainOfThought: [
        {
          id: "cat-1",
          label: "Indexed 1,42,800 catalogue rows",
          detail: "Master_Product_Catalog_142k.xlsx scanned in 42ms",
          status: "complete",
        },
        {
          id: "cat-2",
          label: "Matched exact + compatible hardware",
          detail: "Returned ACT-48V-IND (Row 48,912) & MNT-KIT-09 (Row 48,919)",
          status: "complete",
        },
      ],
      toolCalls: [
        {
          id: "tool-cat-1",
          toolName: "search_product_catalogue",
          status: "completed",
          inputSummary: `query="${prompt.slice(0, 44)}", rows="1,42,800"`,
          outputSummary: "matches=2, exactRows=[48912, 48919], latencyMs=42",
        },
      ],
      sources: [
        {
          id: "src-cat-1",
          label: "Master_Product_Catalog_142k.xlsx",
          location: "Rows 48,912–48,919",
          excerpt: "48V High-Torque Flange Actuator + compatible bracket kit specs.",
        },
      ],
      suggestions: [
        "Prepare Draft Quote with these items",
        "Draft product spec email to client",
      ],
    };
  }

  // 4. Files / Folder Tree
  if (lower.includes("file") || lower.includes("folder") || lower.includes("tree")) {
    return {
      text: `Here is the live knowledge index inside ${companyName}'s isolated boundary (manuals, policies, and your 1.42L+ SKU spreadsheets):`,
      reasoning: {
        durationLabel: "0.5s",
        steps: [`Listed active documents and catalogues for ${companyName}.`],
      },
      fileTree: {
        folderName: `${companyName} · Knowledge & Catalog Index`,
        files: [
          {
            name: "Master_Product_Catalog_142k.xlsx",
            type: "xlsx",
            meta: "1.42L SKUs",
          },
          {
            name: "Q4_Approved_Rate_Card.xlsx",
            type: "xlsx",
            meta: "Contract rates",
          },
          {
            name: "Enterprise_Master_SLA_2026.pdf",
            type: "pdf",
            meta: "Company SLA",
          },
          {
            name: "Spend_Policy_Approval_Matrix.pdf",
            type: "pdf",
            meta: "Approval rules",
          },
        ],
      },
      suggestions: [
        "Find a 48V actuator from Excel catalog",
        "Draft formatted buyer email",
      ],
    };
  }

  // 5. Approval / Draft -> Quote Flow (Draft First -> Human Approval -> Final Quotation)
  if (
    lower.includes("quote") ||
    lower.includes("rfq") ||
    lower.includes("draft") ||
    lower.includes("approv") ||
    lower.includes("boq") ||
    lower.includes("pdf") ||
    lower.includes("30k") ||
    lower.includes("conflict")
  ) {
    return {
      text: `Analyzed the RFQ against ${companyName}'s catalogue and SLA policies. Following your ${approvalRule} workflow, I prepared the priced **Draft first** below for human review & approval before generating the final Quotation PDF:`,
      citation: "Q4_Approved_Rate_Card.xlsx · Cells B14–B22",
      hasQuoteCard: true,
      reasoning: {
        durationLabel: "1.0s",
        steps: [
          "Extracted requested SKUs & quantities from RFQ.",
          "Resolved approved Q4 unit rates & checked historical conflicts.",
          `Built Draft DRF-2026-1042 first under "${approvalRule}" before final PDF issue.`,
        ],
      },
      plan: {
        title: "RFQ → Human Approval → Final Quote Flow",
        subtitle: "Draft is always verified & approved before final PDF issue",
        items: [
          { id: "p-1", title: "1. Parse RFQ & match catalogue items", done: true },
          { id: "p-2", title: "2. Generate priced Draft (DRF-2026-1042)", done: true },
          { id: "p-3", title: "3. Human approval gate before Final Quote PDF", done: false },
        ],
      },
      toolCalls: [
        {
          id: "q-tool-1",
          toolName: "create_verified_quote_draft",
          status: "requires-approval",
          inputSummary: `tenant="${companyName}", policy="${approvalRule}"`,
          outputSummary: "draftId=DRF-2026-1042, awaitingHumanApproval=true",
        },
      ],
      confirmation: {
        title: "Human Approval Required Before Issuing Quote",
        description: `Review Draft DRF-2026-1042 pricing below. Click Approve & Issue to lock and generate the official Final Quotation PDF.`,
        status: "pending",
      },
      sources: [
        {
          id: "q-src-1",
          label: "Master_Product_Catalog_142k.xlsx",
          location: "Row 48,912",
          excerpt: "ACT-48V-IND verified unit rate ₹8,400.",
        },
        {
          id: "q-src-2",
          label: "Spend_Policy_Approval_Matrix.pdf",
          location: "Page 2",
          excerpt: "Human approval required prior to releasing quotes above ₹30,000.",
        },
      ],
      suggestions: [
        "Draft buyer email to accompany this draft",
        "Schedule follow-up alarm in 2 days",
      ],
    };
  }

  // 6. General Company Q&A (Policies, Operations, Everything About Company Docs)
  return {
    text: `Checked ${companyName}'s complete company knowledge base (${pricingSourceLabel}). Under your current policies: quotes follow Draft → Human Approval (${approvalRule}), standard B2B dispatch takes 4 business days, and all 1.42L+ catalogue SKUs stay verified at query time.`,
    citation: "Enterprise_Master_SLA_2026.pdf · Page 4",
    reasoning: {
      durationLabel: "0.6s",
      steps: [
        `Queried ${companyName}'s company handbooks, SLAs & pricing sheets.`,
        "Synthesized concise answer grounded in verified internal records.",
      ],
    },
    toolCalls: [
      {
        id: "gen-tool-1",
        toolName: "search_company_knowledge",
        status: "completed",
        inputSummary: `query="${prompt.slice(0, 48)}", company="${companyName}"`,
        outputSummary: "matchedDocs=2, verified=true",
      },
    ],
    sources: [
      {
        id: "gen-src-1",
        label: "Enterprise_Master_SLA_2026.pdf",
        location: "Page 4",
        excerpt: "Dispatch window, SLA turnaround & escalation rules.",
      },
    ],
    suggestions: [
      "Search a product in 1.42L Excel catalog",
      "Draft a formatted client email",
      "Schedule shipping with Calendar & Clock alarms",
    ],
  };
}
