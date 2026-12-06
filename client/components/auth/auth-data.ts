export interface AuthShowcaseMode {
  id: string;
  tabLabel: string;
  actionTag: string;
  primaryMetricLabel: string;
  primaryMetricValue: string;
  secondaryMetricLabel: string;
  secondaryMetricValue: string;
  axisLabels: [string, string, string, string];
  primaryPath: string;
  areaPath: string;
  secondaryPath: string;
  endpointY: number;
}

export const LOGIN_SHOWCASE_MODES: readonly AuthShowcaseMode[] = [
  {
    id: "quotes",
    tabLabel: "Quotes",
    actionTag: "RFQ → PDF",
    primaryMetricLabel: "Quote turnaround",
    primaryMetricValue: "-78%",
    secondaryMetricLabel: "Manual edits",
    secondaryMetricValue: "-64%",
    axisLabels: ["Week 1", "Week 2", "Week 3", "Week 4"],
    primaryPath: "M 0 18 Q 88 22 175 18 T 320 56",
    areaPath: "M 0 18 Q 88 22 175 18 T 320 56 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 38 Q 95 44 175 46 T 320 68",
    endpointY: 56,
  },
  {
    id: "knowledge",
    tabLabel: "Knowledge",
    actionTag: "Vector DB",
    primaryMetricLabel: "Cited answers",
    primaryMetricValue: "100%",
    secondaryMetricLabel: "Rate accuracy",
    secondaryMetricValue: "Exact",
    axisLabels: ["Briefs", "Rate sheets", "SLAs", "Contracts"],
    primaryPath: "M 0 54 Q 90 48 180 28 T 320 12",
    areaPath: "M 0 54 Q 90 48 180 28 T 320 12 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 64 Q 100 58 190 46 T 320 34",
    endpointY: 12,
  },
  {
    id: "approvals",
    tabLabel: "Approvals",
    actionTag: "> ₹30k Gate",
    primaryMetricLabel: "Policy checks",
    primaryMetricValue: "Enforced",
    secondaryMetricLabel: "Blind guesses",
    secondaryMetricValue: "0",
    axisLabels: ["Intake", "Verify", "Approve", "Issue"],
    primaryPath: "M 0 48 Q 85 40 165 26 T 320 14",
    areaPath: "M 0 48 Q 85 40 165 26 T 320 14 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 58 Q 100 56 190 52 T 320 44",
    endpointY: 14,
  },
];

export const SIGNUP_SHOWCASE_MODES: readonly AuthShowcaseMode[] = [
  {
    id: "index-files",
    tabLabel: "Index files",
    actionTag: "PDF · XLSX",
    primaryMetricLabel: "Setup time",
    primaryMetricValue: "< 5 min",
    secondaryMetricLabel: "Source index",
    secondaryMetricValue: "Isolated",
    axisLabels: ["Upload", "Parse", "Cite", "Search"],
    primaryPath: "M 0 56 Q 82 50 172 24 T 320 12",
    areaPath: "M 0 56 Q 82 50 172 24 T 320 12 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 66 Q 94 60 185 44 T 320 32",
    endpointY: 12,
  },
  {
    id: "set-rules",
    tabLabel: "Set rules",
    actionTag: "> ₹30k Gate",
    primaryMetricLabel: "Rate priority",
    primaryMetricValue: "Latest SLA",
    secondaryMetricLabel: "Hallucinations",
    secondaryMetricValue: "0%",
    axisLabels: ["Dates", "Limits", "Margins", "Sign-off"],
    primaryPath: "M 0 44 Q 90 36 178 24 T 320 14",
    areaPath: "M 0 44 Q 90 36 178 24 T 320 14 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 60 Q 105 56 195 50 T 320 42",
    endpointY: 14,
  },
  {
    id: "go-live",
    tabLabel: "Go live",
    actionTag: "Team Sync",
    primaryMetricLabel: "First quote",
    primaryMetricValue: "18 sec",
    secondaryMetricLabel: "Seats included",
    secondaryMetricValue: "Unlimited",
    axisLabels: ["Draft", "Review", "Approve", "Send PDF"],
    primaryPath: "M 0 22 Q 92 26 176 22 T 320 58",
    areaPath: "M 0 22 Q 92 26 176 22 T 320 58 L 320 76 L 0 76 Z",
    secondaryPath: "M 0 42 Q 95 48 182 50 T 320 68",
    endpointY: 58,
  },
];

export function toWorkspaceSlug(companyName: string): string {
  return companyName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  toneClass: "weak" | "fair" | "good" | "strong" | "idle";
}

export function evaluatePasswordStrength(
  value: string
): PasswordStrengthResult {
  if (!value) {
    return { score: 0, label: "Use 8+ characters", toneClass: "idle" };
  }

  let points = 0;
  if (value.length >= 8) points += 1;
  if (/[A-Z]/.test(value) && /[a-z]/.test(value)) points += 1;
  if (/\d/.test(value)) points += 1;
  if (/[^A-Za-z0-9]/.test(value) || value.length >= 12) points += 1;

  if (points <= 1) {
    return { score: 1, label: "Weak", toneClass: "weak" };
  }
  if (points === 2) {
    return { score: 2, label: "Fair", toneClass: "fair" };
  }
  if (points === 3) {
    return { score: 3, label: "Good", toneClass: "good" };
  }
  return { score: 4, label: "Strong", toneClass: "strong" };
}
