// Strictly isolated fixtures for Section 1 ("Same question. Different company answers.")
// and Section 2 ("What happens when the details get tricky?")

export type SampleWorkspaceId = "tara" | "saha" | "northline";

export type SourceDocFormat = "brief" | "spreadsheet" | "form";

export interface WorkspaceAnswerItem {
  id: string;
  label: string;
  inlineFragment: string;
  sourceRef: string;
  mobileExcerptTitle: string;
  mobileExcerptPrefix: string;
  mobileExcerptHighlight: string;
  mobileExcerptSuffix: string;
}

export interface BriefParagraph {
  id: string;
  clauseNum: string;
  prefix: string;
  highlightText: string;
  suffix: string;
  linkedItemId: string;
}

export interface SpreadsheetRow {
  rowNumber: number;
  cellA: string;
  cellB: string;
  cellC: string;
  linkedItemId: string | null;
}

export interface IntakeFormField {
  fieldCode: string;
  label: string;
  valuePrefix: string;
  highlightValue: string;
  valueSuffix: string;
  linkedItemId: string | null;
}

export interface SampleWorkspace {
  id: SampleWorkspaceId;
  companyName: string;
  businessType: string;
  uploadedSource: string;
  sourceKindLabel: string;
  format: SourceDocFormat;
  defaultSelectedItemId: string;
  answerLead: string;
  answerItems: WorkspaceAnswerItem[];
  briefMeta?: {
    docHeading: string;
    paragraphs: BriefParagraph[];
    signOffLine: string;
  };
  sheetMeta?: {
    sheetTab: string;
    columns: [string, string, string];
    rows: SpreadsheetRow[];
  };
  formMeta?: {
    formCode: string;
    formTitle: string;
    fields: IntakeFormField[];
    deliveryModes: string[];
  };
}

export const FIXED_WORKSPACE_QUESTION =
  "What do we need from a new client before we start?";

export const SAMPLE_WORKSPACE_ORDER: SampleWorkspaceId[] = [
  "tara",
  "saha",
  "northline",
];

export const SAMPLE_WORKSPACES: Record<SampleWorkspaceId, SampleWorkspace> = {
  tara: {
    id: "tara",
    companyName: "Tara Studio",
    businessType: "Design agency",
    uploadedSource: "Project kickoff brief.pdf",
    sourceKindLabel: "PDF · Signed client brief",
    format: "brief",
    defaultSelectedItemId: "tara-signed",
    answerLead:
      "A signed brief, brand assets and one person who can approve designs.",
    answerItems: [
      {
        id: "tara-signed",
        label: "A signed brief",
        inlineFragment: "A signed brief",
        sourceRef: "Section 1.1",
        mobileExcerptTitle: "Project kickoff brief.pdf · Section 1.1",
        mobileExcerptPrefix: "1.1 Scope Lock — Sprint kickoff starts only after ",
        mobileExcerptHighlight: "a signed brief",
        mobileExcerptSuffix:
          " is logged with project milestones and commercial sign-off.",
      },
      {
        id: "tara-assets",
        label: "Brand assets",
        inlineFragment: "brand assets",
        sourceRef: "Section 1.2",
        mobileExcerptTitle: "Project kickoff brief.pdf · Section 1.2",
        mobileExcerptPrefix: "1.2 Creative Kit — Before layout exploration, collect master ",
        mobileExcerptHighlight: "brand assets",
        mobileExcerptSuffix:
          " including vector logos, approved fonts and colour values.",
      },
      {
        id: "tara-approver",
        label: "One person who can approve designs",
        inlineFragment: "one person who can approve designs",
        sourceRef: "Section 1.3",
        mobileExcerptTitle: "Project kickoff brief.pdf · Section 1.3",
        mobileExcerptPrefix: "1.3 Decision Authority — Client teams nominate ",
        mobileExcerptHighlight: "one person who can approve designs",
        mobileExcerptSuffix:
          " to prevent conflicting revision sign-offs.",
      },
    ],
    briefMeta: {
      docHeading: "Client Onboarding Standard · Design Sprints",
      paragraphs: [
        {
          id: "p1",
          clauseNum: "1.1",
          prefix: "Scope Lock — Sprint kickoff starts only after ",
          highlightText: "a signed brief",
          suffix:
            " is logged with project milestones and commercial sign-off.",
          linkedItemId: "tara-signed",
        },
        {
          id: "p2",
          clauseNum: "1.2",
          prefix: "Creative Kit — Before layout exploration, collect master ",
          highlightText: "brand assets",
          suffix:
            " including vector logos, approved fonts and colour values.",
          linkedItemId: "tara-assets",
        },
        {
          id: "p3",
          clauseNum: "1.3",
          prefix: "Decision Authority — Client teams nominate ",
          highlightText: "one person who can approve designs",
          suffix:
            " to prevent conflicting revision sign-offs.",
          linkedItemId: "tara-approver",
        },
      ],
      signOffLine: "Signed off · Tara Studio Client Operations · Rev 2.4",
    },
  },

  saha: {
    id: "saha",
    companyName: "Saha Field Services",
    businessType: "Service business",
    uploadedSource: "Site visit checklist.xlsx",
    sourceKindLabel: "XLSX · Dispatch sheet",
    format: "spreadsheet",
    defaultSelectedItemId: "saha-address",
    answerLead:
      "The site address, an on-site contact and an agreed access window.",
    answerItems: [
      {
        id: "saha-address",
        label: "The site address",
        inlineFragment: "The site address",
        sourceRef: "Cell B2",
        mobileExcerptTitle: "Site visit checklist.xlsx · Cell B2",
        mobileExcerptPrefix: "Req ID REQ-01 · ",
        mobileExcerptHighlight: "The site address",
        mobileExcerptSuffix: " (street, gate entry & pin) — Required before dispatch",
      },
      {
        id: "saha-contact",
        label: "An on-site contact",
        inlineFragment: "an on-site contact",
        sourceRef: "Cell B3",
        mobileExcerptTitle: "Site visit checklist.xlsx · Cell B3",
        mobileExcerptPrefix: "Req ID REQ-02 · ",
        mobileExcerptHighlight: "An on-site contact",
        mobileExcerptSuffix:
          " (name & direct mobile) — Mandatory for gate escort",
      },
      {
        id: "saha-window",
        label: "An agreed access window",
        inlineFragment: "an agreed access window",
        sourceRef: "Cell B4",
        mobileExcerptTitle: "Site visit checklist.xlsx · Cell B4",
        mobileExcerptPrefix: "Req ID REQ-03 · ",
        mobileExcerptHighlight: "An agreed access window",
        mobileExcerptSuffix:
          " (confirmed 2-hour inspection slot) — Locked in schedule",
      },
    ],
    sheetMeta: {
      sheetTab: "Pre_Visit_Checklist",
      columns: ["Code", "Pre-Start Requirement", "Dispatch Rule"],
      rows: [
        {
          rowNumber: 2,
          cellA: "REQ-01",
          cellB: "The site address & entry gate pin",
          cellC: "Required before crew dispatch",
          linkedItemId: "saha-address",
        },
        {
          rowNumber: 3,
          cellA: "REQ-02",
          cellB: "An on-site contact (direct phone)",
          cellC: "Mandatory for plant security clearance",
          linkedItemId: "saha-contact",
        },
        {
          rowNumber: 4,
          cellA: "REQ-03",
          cellB: "An agreed access window (2-hr slot)",
          cellC: "Confirmed with facility lead",
          linkedItemId: "saha-window",
        },
        {
          rowNumber: 5,
          cellA: "REF-04",
          cellB: "PPE helmet requirement flag",
          cellC: "Applies inside heavy machinery bay",
          linkedItemId: null,
        },
      ],
    },
  },

  northline: {
    id: "northline",
    companyName: "Northline Learning",
    businessType: "Training organization",
    uploadedSource: "Programme intake form.pdf",
    sourceKindLabel: "PDF · Labeled intake form",
    format: "form",
    defaultSelectedItemId: "northline-count",
    answerLead:
      "The participant count, learning goals and preferred dates.",
    answerItems: [
      {
        id: "northline-count",
        label: "The participant count",
        inlineFragment: "The participant count",
        sourceRef: "Field 01",
        mobileExcerptTitle: "Programme intake form.pdf · Field 01",
        mobileExcerptPrefix: "Cohort Size — Confirm ",
        mobileExcerptHighlight: "the participant count",
        mobileExcerptSuffix: " (10 to 24 learners per trainer group).",
      },
      {
        id: "northline-goals",
        label: "Learning goals",
        inlineFragment: "learning goals",
        sourceRef: "Field 02",
        mobileExcerptTitle: "Programme intake form.pdf · Field 02",
        mobileExcerptPrefix: "Curriculum Scope — Record target ",
        mobileExcerptHighlight: "learning goals",
        mobileExcerptSuffix: " and team role level before workbook prep.",
      },
      {
        id: "northline-dates",
        label: "Preferred dates",
        inlineFragment: "preferred dates",
        sourceRef: "Field 03",
        mobileExcerptTitle: "Programme intake form.pdf · Field 03",
        mobileExcerptPrefix: "Scheduling — List two ",
        mobileExcerptHighlight: "preferred dates",
        mobileExcerptSuffix: " at least 10 days ahead of cohort launch.",
      },
    ],
    formMeta: {
      formCode: "FORM NL-08 · NEW CLIENT INTAKE",
      formTitle: "Cohort Readiness Fields (Mandatory Before Kickoff)",
      fields: [
        {
          fieldCode: "Field 01 · Cohort Headcount",
          label: "Attendance Confirmation",
          valuePrefix: "Record ",
          highlightValue: "the participant count",
          valueSuffix: " (max 24 attendees per session)",
          linkedItemId: "northline-count",
        },
        {
          fieldCode: "Field 02 · Outcome Brief",
          label: "Programme Objectives",
          valuePrefix: "Document core ",
          highlightValue: "learning goals",
          valueSuffix: " and skill gaps for trainer prep",
          linkedItemId: "northline-goals",
        },
        {
          fieldCode: "Field 03 · Session Calendar",
          label: "Schedule Availability",
          valuePrefix: "Provide two ",
          highlightValue: "preferred dates",
          valueSuffix: " inside your target delivery month",
          linkedItemId: "northline-dates",
        },
      ],
      deliveryModes: ["On-site classroom", "Live virtual lab"],
    },
  },
};

// Section 2 ("What happens when the details get tricky?") — #faq
export type FaqQuestionId = "conflict" | "missing" | "source" | "meeting";

export interface FaqQuestionItem {
  id: FaqQuestionId;
  question: string;
  shortTag: string;
  answer: string;
}

export const FAQ_QUESTIONS: FaqQuestionItem[] = [
  {
    id: "conflict",
    question: "Which price is used when two records disagree?",
    shortTag: "Rate priority",
    answer:
      "Current approved agreements take precedence over earlier quotations. proxipilot copies today’s eligible contract rate into the draft while keeping the previous quote visible as history.",
  },
  {
    id: "missing",
    question: "What if something is missing from my file?",
    shortTag: "Gap handling",
    answer:
      "proxipilot saves every verified field from your file and pauses at the missing detail instead of guessing. It places one targeted question right next to the blank field.",
  },
  {
    id: "source",
    question: "Can I check where an answer came from?",
    shortTag: "Source proof",
    answer:
      "Every answer includes a direct page or row citation linked back to the uploaded company file. Selecting the citation opens the exact passage with its supporting sentence highlighted.",
  },
  {
    id: "meeting",
    question: "Does a suggested meeting time book the meeting?",
    shortTag: "Review scheduling",
    answer:
      "No — proxipilot checks your agreed client window and surfaces a proposed 30-minute option without sending any calendar invite. Confirming or booking stays a manual step outside this workspace.",
  },
];
