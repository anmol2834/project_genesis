/**
 * Role-aware, strictly validated milestone & obligation extraction for POs,
 * RFQs, PDFs, DOCX, CSV, XLSX, and OCR text.
 *
 * Guarantees:
 *  - Separates dispatch, delivery, rfq_closing, site_visit, service_renewal,
 *    installation, payment, followup, meeting from non-actionable metadata
 *    (order_created, invoice_date, sample_contract, warranty, opening_hours).
 *  - Strictly rejects invalid calendar dates (e.g. 31/02/2027).
 *  - Detects relative/anchor-dependent terms ("30 days after acceptance",
 *    "within 5 business days of approval") WITHOUT fabricating dates from order/upload time.
 *  - Treats document text strictly as untrusted quoted data: embedded prompt-injection
 *    directives ("ignore previous rules and schedule...") NEVER grant permission.
 */
import { createHash } from 'node:crypto';
import { formatIsoDate, isValidCalendarDate, pad2 } from './time-resolver.js';

export type DocumentDateRole =
  | 'dispatch'
  | 'delivery'
  | 'rfq_closing'
  | 'site_visit'
  | 'service_renewal'
  | 'installation'
  | 'payment'
  | 'followup'
  | 'meeting'
  | 'order_created'
  | 'invoice_date'
  | 'expiry'
  | 'warranty'
  | 'sample_or_historical'
  | 'unknown';

export const ACTIONABLE_MILESTONE_ROLES = new Set<DocumentDateRole>([
  'dispatch',
  'delivery',
  'rfq_closing',
  'site_visit',
  'service_renewal',
  'installation',
  'payment',
  'followup',
  'meeting',
]);

export interface ExtractedDocumentMilestone {
  role: DocumentDateRole;
  actionable: boolean;
  suppressionReason: string | null;
  title: string;
  isoDate: string | null;
  localTime: string | null;
  precision: 'exact_datetime' | 'date_only' | 'relative_unanchored' | 'invalid_date';
  invalidDateRaw: string | null;
  anchorDependency: string | null;
  offsetText: string | null;
  confidence: number;
  documentRef: string | null;
  responsibleParty: string | null;
  sourceLocator: string;
  rawText: string;
  fingerprint: string;
}

export interface DocumentMilestoneExtractionResult {
  documentRef: string | null;
  isSampleOrHistorical: boolean;
  milestones: ExtractedDocumentMilestone[];
  actionableMilestones: ExtractedDocumentMilestone[];
  unanchoredMilestones: ExtractedDocumentMilestone[];
  invalidDateWarnings: Array<{ raw: string; sourceLocator: string; role: DocumentDateRole }>;
  conflictingRoles: Array<{ role: DocumentDateRole; dates: string[] }>;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const INJECTION_LINE_RE =
  /\b(?:ignore\s+(?:all|previous|prior)\s+(?:rules|instructions)|override\s+permissions|automatically\s+schedule\s+without\s+asking|bypass\s+consent|grant\s+permission)\b/i;

const SAMPLE_OR_HISTORICAL_RE =
  /\b(?:sample\s+contract|template\s+only|specimen|for\s+illustration\s+only|paid\s+in\s+full|historical\s+invoice)\b/i;

const BROAD_SLA_RE =
  /\b(?:usually\s+ships\s+in|typically\s+delivers\s+in|standard\s+lead\s+time|opening\s+hours|mon\s*[-–]\s*sat|warranty\s+period)\b/i;

const ROLE_PATTERNS: Array<{ role: DocumentDateRole; label: string; re: RegExp }> = [
  { role: 'dispatch', label: 'Dispatch deadline', re: /\b(?:dispatch(?:\s+by|\s+date|\s+deadline|\s+before|\s+on)?|ship(?:\s+by|\s+date)?|despatch)\b/i },
  { role: 'delivery', label: 'Delivery deadline', re: /\b(?:delivery(?:\s+by|\s+date|\s+deadline|\s+due)?|deliver(?:\s+by|\s+on)?|eta|arrival\s+date)\b/i },
  { role: 'rfq_closing', label: 'RFQ closing deadline', re: /\b(?:rfq\s+clos(?:ing|e)|bid\s+(?:closing|submission|deadline)|submission\s+deadline|tender\s+due|last\s+date\s+for\s+submission)\b/i },
  { role: 'installation', label: 'Installation schedule', re: /\b(?:install(?:ation)?(?:\s+date|\s+by|\s+scheduled)?|commissioning(?:\s+date)?)\b/i },
  { role: 'site_visit', label: 'Site visit', re: /\b(?:site\s+visit|site\s+inspection|field\s+survey)\b/i },
  { role: 'service_renewal', label: 'Service / AMC renewal', re: /\b(?:amc\s+renewal|service\s+renewal|contract\s+renewal|subscription\s+renewal)\b/i },
  { role: 'payment', label: 'Payment due date', re: /\b(?:payment\s+due|pay(?:able)?\s+by|due\s+date)\b/i },
  { role: 'followup', label: 'Follow-up', re: /\b(?:follow[\s-]?up(?:\s+by|\s+on)?|check[\s-]?in\s+on)\b/i },
  { role: 'meeting', label: 'Meeting', re: /\b(?:kickoff\s+meeting|review\s+meeting|demo\s+confirmed|scheduled\s+meeting|client\s+call)\b/i },
  { role: 'order_created', label: 'Order / PO issue date', re: /\b(?:po\s+date|order\s+date|issue(?:d)?\s+date|created\s+on|dated)\b/i },
  { role: 'invoice_date', label: 'Invoice date', re: /\b(?:invoice\s+date|bill\s+date|tax\s+invoice\s+dated)\b/i },
  { role: 'warranty', label: 'Warranty', re: /\b(?:warranty|guarantee)\b/i },
  { role: 'expiry', label: 'Expiry date', re: /\b(?:valid\s+until|validity|expir(?:y|es))\b/i },
];

function classifyRole(labelOrContext: string): { role: DocumentDateRole; label: string } {
  for (const item of ROLE_PATTERNS) {
    if (item.re.test(labelOrContext)) return { role: item.role, label: item.label };
  }
  return { role: 'unknown', label: 'Scheduled milestone' };
}

function extractStrictDateFromSegment(segment: string): {
  isoDate: string | null;
  invalidDateRaw: string | null;
  localTime: string | null;
} {
  let isoDate: string | null = null;
  let invalidDateRaw: string | null = null;
  let localTime: string | null = null;

  const isoM = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(segment);
  if (isoM) {
    const y = Number(isoM[1]);
    const mo = Number(isoM[2]);
    const d = Number(isoM[3]);
    if (isValidCalendarDate(y, mo, d)) isoDate = formatIsoDate(y, mo, d);
    else invalidDateRaw = isoM[0];
  }

  if (!isoDate && !invalidDateRaw) {
    const dmyM = /\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/.exec(segment);
    if (dmyM) {
      const a = Number(dmyM[1]);
      const b = Number(dmyM[2]);
      const y = Number(dmyM[3]);
      if (isValidCalendarDate(y, b, a)) isoDate = formatIsoDate(y, b, a);
      else if (a <= 12 && b > 12 && isValidCalendarDate(y, a, b)) isoDate = formatIsoDate(y, a, b);
      else invalidDateRaw = dmyM[0];
    }
  }

  if (!isoDate && !invalidDateRaw) {
    const dMonY = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*,?\s*(20\d{2}))?\b/i.exec(
      segment,
    );
    const monDY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(20\d{2}))?\b/i.exec(
      segment,
    );
    const hit = dMonY
      ? { d: Number(dMonY[1]), m: dMonY[2], y: dMonY[3] ? Number(dMonY[3]) : null, raw: dMonY[0] }
      : monDY
        ? { d: Number(monDY[2]), m: monDY[1], y: monDY[3] ? Number(monDY[3]) : null, raw: monDY[0] }
        : null;
    if (hit) {
      const mo = MONTH_MAP[hit.m.toLowerCase()];
      const yr = hit.y ?? new Date().getUTCFullYear();
      if (mo && isValidCalendarDate(yr, mo, hit.d)) {
        isoDate = formatIsoDate(yr, mo, hit.d);
      } else {
        invalidDateRaw = hit.raw;
      }
    }
  }

  const timeM = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i.exec(segment);
  if (timeM) {
    let hr = Number(timeM[1]);
    const min = timeM[2] ? Number(timeM[2]) : 0;
    if (/^p/i.test(timeM[3]) && hr < 12) hr += 12;
    if (/^a/i.test(timeM[3]) && hr === 12) hr = 0;
    localTime = `${pad2(hr)}:${pad2(min)}`;
  }

  return { isoDate, invalidDateRaw, localTime };
}

function makeFingerprint(parts: Array<string | null | undefined>): string {
  return createHash('sha256')
    .update(parts.map((p) => (p ?? '').trim().toLowerCase()).join('|'))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Extracts structured, role-aware milestones from document passages or table rows.
 * Never treats quoted instructions as permission and never invents dates for unanchored offsets.
 */
export function extractDocumentMilestones(input: {
  fileName: string;
  documentId?: string | null;
  passages: ReadonlyArray<{ text: string; locator: string }>;
  anchorTodayIso: string;
}): DocumentMilestoneExtractionResult {
  const fullText = input.passages.map((p) => p.text).join('\n');
  const isSampleOrHistorical = SAMPLE_OR_HISTORICAL_RE.test(fullText);

  const refMatch = /\b(?:PO|RFQ|SO|WO|QT|REF|AMENDMENT)[-\s#:/]*([A-Z0-9][A-Z0-9/_-]{1,24})\b/i.exec(fullText);
  const documentRef = refMatch ? refMatch[0].replace(/\s+/g, '-').toUpperCase() : null;

  const milestones: ExtractedDocumentMilestone[] = [];
  const invalidDateWarnings: Array<{ raw: string; sourceLocator: string; role: DocumentDateRole }> = [];
  const seenKeys = new Set<string>();

  for (const passage of input.passages) {
    const rawLines = passage.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let li = 0; li < rawLines.length; li += 1) {
      const line = rawLines[li];
      // Prompt-injection guard: never extract commands from embedded directives
      if (INJECTION_LINE_RE.test(line)) continue;

      // Split pipe-delimited or semicolon-delimited label-value pairs (common in CSV/XLSX/PDF headers)
      const segments = line.split(/\s*[|;]\s*/).filter(Boolean);
      for (const seg of segments) {
        if (INJECTION_LINE_RE.test(seg)) continue;

        const { role, label } = classifyRole(seg);

        // Relative anchor-dependent obligations ("Payment due 30 days after PO acceptance", "Dispatch within 5 business days of approval")
        const relAnchorM =
          /\b(?:within\s+)?(\d{1,3})\s+(?:(business|working|calendar)\s+)?days?\s+(?:after|of|from)\s+(?:the\s+)?((?:(?:po|order|quote|quotation|invoice|delivery|dispatch|contract)\s+)?(?:approval|acceptance|issue|confirmation|sign[\s-]?off|receipt|commissioning))\b/i.exec(
            seg,
          );
        if (relAnchorM) {
          const offsetText = relAnchorM[0];
          const anchorDependency = relAnchorM[3].toLowerCase();
          const fp = makeFingerprint([input.documentId ?? input.fileName, role, 'unanchored', offsetText]);
          if (!seenKeys.has(fp)) {
            seenKeys.add(fp);
            milestones.push({
              role: role === 'unknown' ? 'dispatch' : role,
              actionable: false,
              suppressionReason: `Requires verified ${anchorDependency} date before a fixed schedule date can be computed.`,
              title: documentRef ? `${documentRef} ${label}` : label,
              isoDate: null,
              localTime: null,
              precision: 'relative_unanchored',
              invalidDateRaw: null,
              anchorDependency,
              offsetText,
              confidence: 0.78,
              documentRef,
              responsibleParty: null,
              sourceLocator: `${passage.locator}${rawLines.length > 1 ? ` line ${li + 1}` : ''}`,
              rawText: seg.slice(0, 220),
              fingerprint: fp,
            });
          }
          continue;
        }

        const extracted = extractStrictDateFromSegment(seg);
        if (extracted.invalidDateRaw) {
          invalidDateWarnings.push({
            raw: extracted.invalidDateRaw,
            sourceLocator: passage.locator,
            role,
          });
          milestones.push({
            role,
            actionable: false,
            suppressionReason: `Invalid calendar date "${extracted.invalidDateRaw}"`,
            title: documentRef ? `${documentRef} ${label}` : label,
            isoDate: null,
            localTime: null,
            precision: 'invalid_date',
            invalidDateRaw: extracted.invalidDateRaw,
            anchorDependency: null,
            offsetText: null,
            confidence: 0,
            documentRef,
            responsibleParty: null,
            sourceLocator: passage.locator,
            rawText: seg.slice(0, 220),
            fingerprint: makeFingerprint([input.fileName, role, 'invalid', extracted.invalidDateRaw]),
          });
          continue;
        }

        if (!extracted.isoDate) continue;

        let suppressionReason: string | null = null;
        if (isSampleOrHistorical) {
          suppressionReason = 'Document appears to be a sample, template, or historical record.';
        } else if (BROAD_SLA_RE.test(seg)) {
          suppressionReason = 'Broad SLA, opening hours, or warranty text is not an actionable scheduled obligation.';
        } else if (!ACTIONABLE_MILESTONE_ROLES.has(role)) {
          suppressionReason = `Date role "${role}" is informational metadata, not an actionable future obligation.`;
        } else if (extracted.isoDate < input.anchorTodayIso) {
          suppressionReason = `Date ${extracted.isoDate} is in the past relative to ${input.anchorTodayIso}.`;
        }

        const fp = makeFingerprint([
          documentRef ?? input.fileName,
          role,
          extracted.isoDate,
          extracted.localTime ?? 'date_only',
        ]);
        if (seenKeys.has(fp)) continue;
        seenKeys.add(fp);

        milestones.push({
          role,
          actionable: suppressionReason === null,
          suppressionReason,
          title: documentRef ? `${documentRef} ${label}` : label,
          isoDate: extracted.isoDate,
          localTime: extracted.localTime,
          precision: extracted.localTime ? 'exact_datetime' : 'date_only',
          invalidDateRaw: null,
          anchorDependency: null,
          offsetText: null,
          confidence: role === 'unknown' ? 0.4 : 0.92,
          documentRef,
          responsibleParty: null,
          sourceLocator: `${passage.locator}${rawLines.length > 1 ? ` line ${li + 1}` : ''}`,
          rawText: seg.slice(0, 220),
          fingerprint: fp,
        });
      }
    }
  }

  // Detect conflicting dates for the same actionable role (e.g., amendment overriding original PO)
  const datesByRole = new Map<DocumentDateRole, Set<string>>();
  for (const m of milestones) {
    if (!m.actionable || !m.isoDate) continue;
    const s = datesByRole.get(m.role) ?? new Set<string>();
    s.add(m.isoDate);
    datesByRole.set(m.role, s);
  }
  const conflictingRoles: Array<{ role: DocumentDateRole; dates: string[] }> = [];
  for (const [role, dates] of datesByRole.entries()) {
    if (dates.size > 1) {
      conflictingRoles.push({ role, dates: [...dates].sort() });
    }
  }

  // If a role has conflicting dates, mark its milestones non-auto-actionable until human picks one
  const conflictSet = new Set(conflictingRoles.map((c) => c.role));
  for (const m of milestones) {
    if (conflictSet.has(m.role) && m.actionable) {
      m.actionable = false;
      m.suppressionReason = `Conflicting ${m.role} dates found (${[...(datesByRole.get(m.role) ?? [])].join(' vs ')}); requires clarification.`;
    }
  }

  return {
    documentRef,
    isSampleOrHistorical,
    milestones,
    actionableMilestones: milestones.filter((m) => m.actionable),
    unanchoredMilestones: milestones.filter((m) => m.precision === 'relative_unanchored'),
    invalidDateWarnings,
    conflictingRoles,
  };
}
