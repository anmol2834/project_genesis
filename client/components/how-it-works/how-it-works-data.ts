export type HowItWorksScenarioId =
  | "salesQuote"
  | "supportSla"
  | "clientTerms"
  | "opsEscalation";

export interface VectorSearchChunk {
  source: string;
  similarity: string;
  tag: string;
}

export interface ChatReplyBullet {
  label: string;
  text: string;
}

export interface ChatReplyMetric {
  label: string;
  value: string;
  highlight?: boolean;
}

export interface PdfDownloadAttachment {
  fileName: string;
  fileMeta: string;
  documentTitle: string;
  documentLines: string[];
}

export interface HowItWorksScenario {
  id: HowItWorksScenarioId;
  shortLabel: string;
  promptText: string;
  attachmentLabel: string;
  vectorSources: VectorSearchChunk[];
  searchDuration: string;
  replyIntro: string;
  replyBullets: ChatReplyBullet[];
  replyMetrics?: ChatReplyMetric[];
  replyOutro?: string;
  pdfAttachment?: PdfDownloadAttachment;
  citations: string[];
}

export const HOW_IT_WORKS_SCENARIO_ORDER: HowItWorksScenarioId[] = [
  "salesQuote",
  "supportSla",
  "clientTerms",
  "opsEscalation",
];

export const HOW_IT_WORKS_SCENARIOS: Record<
  HowItWorksScenarioId,
  HowItWorksScenario
> = {
  salesQuote: {
    id: "salesQuote",
    shortLabel: "1. Quote PDF",
    promptText:
      "Generate a formal quotation PDF for 25 units of AC-2000 for Narmada Engineering using their Pune Tier-1 rate, GST & dispatch SLA.",
    attachmentLabel: "Attach RFQ file",
    vectorSources: [
      {
        source: "Customers_Contracts.pdf",
        similarity: "98% match",
        tag: "Pune Tier-1 · 5% off",
      },
      {
        source: "SKU_Rate_Sheet_Q4.xlsx",
        similarity: "97% match",
        tag: "AC-2000 @ ₹1,200",
      },
      {
        source: "Approval_&_SLA_Rules.pdf",
        similarity: "95% match",
        tag: "18% GST · 48h Dispatch",
      },
    ],
    searchDuration: "0.9s",
    replyIntro:
      "I’ve prepared Quotation #QT-4092 for Narmada Engineering (Pune) from your company contract and pricing records:",
    replyBullets: [
      {
        label: "Matched Unit Rate",
        text: "25 × AC-2000 Servo Unit at the contracted Tier-1 price of ₹1,200/unit.",
      },
      {
        label: "Discount & GST",
        text: "Applied 5% Tier-1 discount (-₹1,500) and 18% exclusive GST (+₹5,130).",
      },
      {
        label: "Stock, SLA & Policy",
        text: "140 units ready at Chakan depot (48h dispatch SLA). Total crosses ₹30,000, so Finance approval is queued for Ananya Rao.",
      },
    ],
    replyMetrics: [
      { label: "Subtotal", value: "₹30,000" },
      { label: "Tier-1 Disc (5%)", value: "-₹1,500" },
      { label: "18% GST", value: "+₹5,130" },
      { label: "Total Payable", value: "₹33,630", highlight: true },
    ],
    pdfAttachment: {
      fileName: "Quote_QT-4092_Narmada_Engineering.pdf",
      fileMeta: "PDF Document · 142 KB · Ready to download",
      documentTitle: "proxipilot verified quotation - #QT-4092",
      documentLines: [
        "Customer: Narmada Engineering (Pune - Tier 1)",
        "Item: 25 x AC-2000 Servo Unit @ INR 1,200/unit",
        "Subtotal: INR 30,000",
        "Tier-1 Agreed Discount (5%): -INR 1,500",
        "Taxable Value: INR 28,500",
        "GST (18% Exclusive): +INR 5,130",
        "Total Payable: INR 33,630",
        "Payment Terms: Net 30 days | Dispatch SLA: 48h Chakan Depot",
        "Governance Note: Exceeds INR 30,000 limit - Pending Ananya Rao approval",
      ],
    },
    citations: ["Contracts DB", "Rate Sheet Q4", "Approval Policy"],
  },

  supportSla: {
    id: "supportSla",
    shortLabel: "2. Support & SLA",
    promptText:
      "Customer Aarna is asking why review updates are taking 4 days and when invoice payment is due. Draft a verified support reply.",
    attachmentLabel: "Attach support ticket",
    vectorSources: [
      {
        source: "Delivery_&_SLA_Schedule.pdf",
        similarity: "99% match",
        tag: "Clause 1.4 · 5 business days",
      },
      {
        source: "Client_Agreement_Aarna.pdf",
        similarity: "96% match",
        tag: "Clause 4.2 · 30 days net",
      },
      {
        source: "Workspace_Ticket_Log.csv",
        similarity: "94% match",
        tag: "Ticket #A-114 · Day 4 of 5",
      },
    ],
    searchDuration: "0.8s",
    replyIntro:
      "Here is the exact SLA status from your support & agreement files, along with a customer-ready reply:",
    replyBullets: [
      {
        label: "Turnaround SLA Status",
        text: "On track — Ticket #A-114 is on Day 4 of the contracted 5-business-day turnaround window (Clause 1.4). Final files ship tomorrow at 4:00 PM IST.",
      },
      {
        label: "Agreed Payment Terms",
        text: "Per Clause 4.2 of Client_Agreement_Aarna.pdf, invoices are due 30 days from the invoice issue date.",
      },
      {
        label: "Customer-Ready Email",
        text: "“Hi Aarna team — We’re currently in Day 4 of our 5-business-day SLA window and your updated files will be shared tomorrow by 4 PM IST. Your invoice continues on net 30-day terms.”",
      },
    ],
    citations: ["SLA Schedule p.1", "Client Agreement p.2", "Ticket #A-114"],
  },

  clientTerms: {
    id: "clientTerms",
    shortLabel: "3. Rates & Docs",
    promptText:
      "Check all agreed commercial terms, Q4 UX sprint hourly rate, and proposal validity stored in our company workspace for Aarna.",
    attachmentLabel: "Attach company docs",
    vectorSources: [
      {
        source: "Studio_Rate_Sheet_Q4.xlsx",
        similarity: "98% match",
        tag: "Row 6 · ₹3,200/hr",
      },
      {
        source: "Client_Agreement_Aarna.pdf",
        similarity: "97% match",
        tag: "Net 30 days payment",
      },
      {
        source: "Quotation_Template_v3.docx",
        similarity: "95% match",
        tag: "21 calendar days valid",
      },
    ],
    searchDuration: "0.7s",
    replyIntro:
      "Pulled all active commercial rules across Tara Studio’s uploaded knowledge base:",
    replyBullets: [
      {
        label: "Q4 Sprint Hourly Rate",
        text: "₹3,200/hr for UX & Interface Sprints under Aarna tier (valid through 31 Dec 2026).",
      },
      {
        label: "Billing & Settlement",
        text: "Invoices are billed on milestone sign-off with a 30-day settlement period.",
      },
      {
        label: "Proposal Validity & Numbering",
        text: "Quoted rates remain locked for 21 calendar days; official quote numbers generate upon final issue.",
      },
    ],
    citations: ["Rate Sheet Row 6", "Agreement Clause 4.2", "Template v3"],
  },

  opsEscalation: {
    id: "opsEscalation",
    shortLabel: "4. Sales & Ops",
    promptText:
      "Kiran Logistics sent RFQ #108 for Thursday delivery in Pune. Check their account, margin health & dispatch readiness.",
    attachmentLabel: "Attach RFQ thread",
    vectorSources: [
      {
        source: "Customers_Master.csv",
        similarity: "99% match",
        tag: "2 Pune branches found",
      },
      {
        source: "Margin_Guardrails.pdf",
        similarity: "95% match",
        tag: "28.4% margin > 22% floor",
      },
      {
        source: "Thursday_Dispatch_Board.csv",
        similarity: "93% match",
        tag: "Route #P-04 provisional hold",
      },
    ],
    searchDuration: "1.0s",
    replyIntro:
      "Checked CRM, margin guardrails, and logistics capacity before generating an invoice:",
    replyBullets: [
      {
        label: "Billing Branch Escalation",
        text: "Two active Pune branches match Kiran Logistics (Chakan Depot & Pimpri Plant) with different GSTINs — held blind pricing safely.",
      },
      {
        label: "Margin Health Check",
        text: "Projected margin stands at 28.4%, safely above the company’s 22% minimum floor.",
      },
      {
        label: "Team Action Queued",
        text: "Reserved provisional Thursday Route #P-04 truck space and tagged Rohan Kulkarni to confirm the branch in one click.",
      },
    ],
    citations: ["Customers Master", "Margin Rules", "Route #P-04"],
  },
};
