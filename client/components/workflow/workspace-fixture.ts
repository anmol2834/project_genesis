export type KnowledgeFileId =
  | "agreement"
  | "ratesheet"
  | "template"
  | "addendum";

export interface KnowledgeFile {
  id: KnowledgeFileId;
  fileName: string;
  kindLabel: string;
  pageLabel: string;
  question: string;
  answerPrefix: string;
  answerHighlight: string;
  answerSuffix: string;
  clausePrefix: string;
  clauseHighlight: string;
  clauseSuffix: string;
  clauseNumber: string;
  contextBefore: string;
  contextAfter: string;
}

export const TARA_STUDIO_FILES: Record<KnowledgeFileId, KnowledgeFile> = {
  agreement: {
    id: "agreement",
    fileName: "Client agreement.pdf",
    kindLabel: "Signed agreement · 4 pages",
    pageLabel: "page 2",
    question: "What payment terms did we agree with Aarna?",
    answerPrefix: "Aarna has ",
    answerHighlight: "30 days",
    answerSuffix: " to pay from the invoice date.",
    clauseNumber: "Clause 4.2",
    contextBefore:
      "4.1 Billing schedule — Retainer milestones are invoiced on delivery sign-off.",
    clausePrefix: "4.2 Invoices — Payment is due within ",
    clauseHighlight: "30 days",
    clauseSuffix: " of the invoice date.",
    contextAfter:
      "4.3 Disputed line items must be flagged in writing within 10 business days.",
  },
  ratesheet: {
    id: "ratesheet",
    fileName: "Studio rate sheet.xlsx",
    kindLabel: "Approved rates · Q4",
    pageLabel: "Sheet 1, row 6",
    question: "Which hourly rate applies to Aarna’s UX design sprints?",
    answerPrefix: "Aarna’s studio sprint rate is ",
    answerHighlight: "₹3,200/hr",
    answerSuffix: " under the active Q4 rate card.",
    clauseNumber: "Row 6 · Col C",
    contextBefore:
      "Row 5 · Discovery workshop facilitation — ₹2,800/hr (Standard tier)",
    clausePrefix: "Row 6 · UX & Interface Sprint (Aarna tier) — ",
    clauseHighlight: "₹3,200/hr",
    clauseSuffix: " · Valid thru 31 Dec 2026",
    contextAfter:
      "Row 7 · Front-end engineering support — ₹3,600/hr (Requires lead sign-off)",
  },
  template: {
    id: "template",
    fileName: "Quotation template.docx",
    kindLabel: "Company layout · v3",
    pageLabel: "page 1",
    question: "How long do Tara Studio quotations stay valid?",
    answerPrefix: "Standard Tara Studio quotes remain valid for ",
    answerHighlight: "21 calendar days",
    answerSuffix: " from the issue date.",
    clauseNumber: "Section 2 · Terms",
    contextBefore:
      "Tax Policy: Exclusive 18% GST calculated after line-item discounts.",
    clausePrefix: "Offer Validity: Quoted pricing remains locked for ",
    clauseHighlight: "21 calendar days",
    clauseSuffix: " unless withdrawn earlier in writing.",
    contextAfter:
      "Footer Note: Official quote numbers are assigned only upon approved issue.",
  },
  addendum: {
    id: "addendum",
    fileName: "Delivery & SLA schedule.pdf",
    kindLabel: "Uploaded addendum · 2 pages",
    pageLabel: "page 1",
    question: "What turnaround SLA did we promise for Aarna’s review cycles?",
    answerPrefix: "Deliverable revisions are returned within ",
    answerHighlight: "5 business days",
    answerSuffix: " after Aarna shares consolidated feedback.",
    clauseNumber: "Clause 1.4",
    contextBefore:
      "1.3 Review checkpoints occur every Tuesday inside the agreed client window.",
    clausePrefix: "1.4 Turnaround SLA — Tara Studio delivers updated files within ",
    clauseHighlight: "5 business days",
    clauseSuffix: " of receiving consolidated client feedback.",
    contextAfter:
      "1.5 Urgent rush requests require separate capacity confirmation.",
  },
};

export const INITIAL_FILE_IDS: KnowledgeFileId[] = [
  "agreement",
  "ratesheet",
  "template",
];

// Section 2 ("What would you ask your workspace?")
export type WorkspaceTaskId = "answer" | "quotation" | "review" | "work";

export interface TaskOption {
  id: WorkspaceTaskId;
  label: string;
  organization: string;
  question: string;
  sourceFile: string;
}

export const WORKSPACE_TASKS: TaskOption[] = [
  {
    id: "answer",
    label: "Find an answer",
    organization: "Aarna · Scope of Work",
    question: "Which onboarding steps did we promise Aarna?",
    sourceFile: "Aarna_Scope_of_Work.pdf",
  },
  {
    id: "quotation",
    label: "Build a quotation",
    organization: "Narmada Engineering · Contract",
    question: "Draft a quote for 20 units using Narmada’s agreed rate.",
    sourceFile: "Narmada_Rate_Agreement.xlsx",
  },
  {
    id: "review",
    label: "Plan a review",
    organization: "Aarna · Project Brief",
    question: "Suggest a 30-minute review during Aarna’s agreed window.",
    sourceFile: "Aarna_Project_Brief.pdf",
  },
  {
    id: "work",
    label: "Review my work",
    organization: "Workspace Queue · Operations",
    question: "Which requests are waiting on me?",
    sourceFile: "Workspace Approval & Intake Ledger",
  },
];

export interface OnboardingStepItem {
  id: "workshop" | "portal";
  label: string;
  timing: string;
  clauseNumber: string;
  clauseBefore: string;
  clauseHighlight: string;
  clauseAfter: string;
}

export const AARNA_ONBOARDING_ITEMS: OnboardingStepItem[] = [
  {
    id: "workshop",
    label: "Host 48-hour kickoff workshop",
    timing: "Day 1–2",
    clauseNumber: "Scope § 2.1",
    clauseBefore: "Onboarding opens with a ",
    clauseHighlight: "48-hour kickoff workshop",
    clauseAfter: " to align workspace folders, permissions and brand rules.",
  },
  {
    id: "portal",
    label: "Provision client staging portal",
    timing: "Before Week 2",
    clauseNumber: "Scope § 2.4",
    clauseBefore: "Tara Studio will ",
    clauseHighlight: "provision staging portal access",
    clauseAfter: " prior to Week 2 milestone review.",
  },
];

export interface ReviewSlotOption {
  id: string;
  day: string;
  timeRange: string;
  note: string;
}

export const AARNA_REVIEW_SLOTS: ReviewSlotOption[] = [
  {
    id: "slot-1400",
    day: "Tuesday",
    timeRange: "2:00–2:30 pm IST",
    note: "Window open",
  },
  {
    id: "slot-1430",
    day: "Tuesday",
    timeRange: "2:30–3:00 pm IST",
    note: "Recommended",
  },
  {
    id: "slot-1500",
    day: "Tuesday",
    timeRange: "3:00–3:30 pm IST",
    note: "Available",
  },
  {
    id: "slot-1530",
    day: "Tuesday",
    timeRange: "3:30–4:00 pm IST",
    note: "Closing slot",
  },
];

export interface AssignedWorkItem {
  id: "branch" | "approval";
  account: string;
  reason: string;
  severity: "amber";
  detailTitle: string;
  detailBody: string;
  metaTag: string;
}

export const ASSIGNED_WORK_ITEMS: AssignedWorkItem[] = [
  {
    id: "branch",
    account: "Kiran Logistics · RFQ #108",
    reason: "Missing customer branch",
    severity: "amber",
    detailTitle: "Two Pune billing branches match Kiran Logistics",
    detailBody:
      "Confirm whether this request bills to Chakan Depot or Pimpri Plant before applying the branch-specific rate record.",
    metaTag: "Field needing input: billing_branch_id",
  },
  {
    id: "approval",
    account: "Narmada Engineering · Draft revision",
    reason: "Quotation awaiting approval",
    severity: "amber",
    detailTitle: "Revision increases total from ₹26,904 to ₹33,630",
    detailBody:
      "Adding five units moves the payable amount past the workspace’s ₹30,000 direct-issue limit. Finance sign-off is required.",
    metaTag: "Policy rule: total_inr > 30,000",
  },
];

// Section 3 ("Build a quote from the terms you agreed") — Narmada Engineering worked example
export interface QuotationTotals {
  units: number;
  unitRate: string;
  grossLine: string;
  discountLabel: string;
  discountAmount: string;
  taxableValue: string;
  taxLabel: string;
  taxAmount: string;
  payableTotal: string;
}

export const NARMADA_QUOTATION_STATES: Record<
  "initial" | "revised",
  QuotationTotals
> = {
  initial: {
    units: 20,
    unitRate: "₹1,200",
    grossLine: "₹24,000",
    discountLabel: "Agreed discount (5%)",
    discountAmount: "-₹1,200",
    taxableValue: "₹22,800",
    taxLabel: "Tax (18% exclusive)",
    taxAmount: "₹4,104",
    payableTotal: "₹26,904",
  },
  revised: {
    units: 25,
    unitRate: "₹1,200",
    grossLine: "₹30,000",
    discountLabel: "Agreed discount (5%)",
    discountAmount: "-₹1,500",
    taxableValue: "₹28,500",
    taxLabel: "Tax (18% exclusive)",
    taxAmount: "₹5,130",
    payableTotal: "₹33,630",
  },
};
