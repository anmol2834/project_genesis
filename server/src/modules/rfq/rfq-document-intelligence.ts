import { normalizeText } from '../knowledge/domain/values.js';

export interface RfqDocumentIntelligence {
  clientNames: string[];
  emails: string[];
  phones: string[];
  gstins: string[];
  taxIds: string[];
  documentDates: string[];
  documentDateLabels: string[];
  referenceNumbers: string[];
  locations: string[];
  itemCodes: string[];
  keywords: string[];
  shortSummary: string;
  rawExcerpt: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const GSTIN_RE = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/gi;
const TAX_LABEL_RE = /\b(?:GSTIN|GST\s*(?:NO|NUM|NUMBER|IN)?|TAX\s*ID|PAN(?:\s*NO)?|VAT(?:\s*NO)?|TIN)\s*[:#\-]?\s*([A-Z0-9\/\-]{6,22})\b/gi;
const EMAIL_RE = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const LABELED_CLIENT_RE =
  /^(?:to|m\/s|client(?:\s*name)?|customer(?:\s*name)?|buyer(?:\s*name)?|company(?:\s*name)?|organization|bill\s*to|ship\s*to|kind\s*attn|attn|attention|issued\s*by|prepared\s*for|requested\s*by)\s*[:\-–]\s*(.+)$/i;
const ORG_SUFFIX_RE =
  /\b(?:pvt\.?\s*ltd\.?|private\s+limited|limited|ltd\.?|llp|inc\.?|corp\.?|corporation|enterprises?|industries|solutions?|systems?|hospital|clinic|medical\s+cent(?:er|re)|hotels?|resorts?|builders?|infra(?:structure)?|technologies|tech|traders?|associates?)\b/i;
const REF_LABEL_RE =
  /\b(?:rfq|enq(?:uiry)?|inquiry|tender|pr|po|indent|quote\s*ref|ref(?:erence)?)(?:\s*(?:no\.?|num(?:ber)?|id|code|#))?\s*[:#\-]\s*([A-Z0-9][A-Z0-9\/\-_.]{2,28})/gi;
const LOCATION_LABEL_RE =
  /\b(?:address|location|delivery(?:\s*(?:at|address|location|to))?|site(?:\s*name)?|city|state|branch)\s*[:\-–]\s*([^\n|]{3,90})/gi;
const PIN_CODE_RE = /\b([1-9][0-9]{5})\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?[6-9]\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\b[6-9]\d{9}\b)/g;

const ISO_DATE_RE = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/g;
const DMY_DATE_RE = /\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](20\d{2})\b/g;
const D_MON_Y_RE =
  /\b(0?[1-9]|[12]\d|3[01])[\s,-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s,.'-]+(20\d{2})\b/gi;
const MON_D_Y_RE =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'our', 'please', 'kindly', 'required',
  'requirement', 'requirements', 'quote', 'quotation', 'rfq', 'price', 'rate', 'qty', 'quantity',
  'unit', 'units', 'nos', 'pcs', 'item', 'items', 'description', 'product', 'products', 'service',
  'services', 'dear', 'sir', 'madam', 'regards', 'thanks', 'thank', 'you', 'all', 'per', 'date',
  'page', 'sheet', 'total', 'amount', 'subtotal', 'gst', 'tax', 'including', 'excluding', 'terms',
  'conditions', 'note', 'notes', 'delivery', 'valid', 'validity', 'supply', 'install', 'installation',
  'csv', 'xlsx', 'xls', 'pdf', 'docx', 'txt', 'md', 'file', 'document', 'attached', 'mail', 'email',
  'com', 'www', 'http', 'https', 'ltd', 'pvt', 'limited', 'llp', 'india',
]);

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatReadableDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return iso;
  return `${d} ${SHORT_MONTH_NAMES[m - 1]} ${y}`;
}

export function extractNormalizedDates(text: string): { isoDates: string[]; labels: string[] } {
  const isoSet = new Set<string>();
  const addIso = (y: number, m: number, d: number) => {
    if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return;
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (
      probe.getUTCFullYear() !== y ||
      probe.getUTCMonth() + 1 !== m ||
      probe.getUTCDate() !== d
    ) {
      return;
    }
    isoSet.add(`${y}-${pad2(m)}-${pad2(d)}`);
  };

  for (const m of text.matchAll(ISO_DATE_RE)) {
    addIso(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  for (const m of text.matchAll(DMY_DATE_RE)) {
    addIso(Number(m[3]), Number(m[2]), Number(m[1]));
  }
  for (const m of text.matchAll(D_MON_Y_RE)) {
    const mon = MONTH_MAP[m[2].toLowerCase()];
    if (mon) addIso(Number(m[3]), mon, Number(m[1]));
  }
  for (const m of text.matchAll(MON_D_Y_RE)) {
    const mon = MONTH_MAP[m[1].toLowerCase()];
    if (mon) addIso(Number(m[3]), mon, Number(m[2]));
  }

  const isoDates = [...isoSet];
  const labels = isoDates.map(formatReadableDate);
  return { isoDates, labels };
}

function cleanEntityString(raw: string): string {
  return raw
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;\-–|,]+|[\s:;\-–|,]+$/g, '')
    .trim();
}

function dedupeCaseInsensitive(items: Iterable<string>, limit = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

export function extractRfqDocumentIntelligence(input: {
  fileName: string;
  format?: string;
  rawPassages?: readonly string[];
  lines?: ReadonlyArray<{
    extractedCode?: string | null;
    extractedDescription: string;
    rawText?: string;
    sharedHeading?: string | null;
  }>;
}): RfqDocumentIntelligence {
  const passages = (input.rawPassages ?? []).map((p) => p.trim()).filter(Boolean);
  const lines = input.lines ?? [];

  const allTextChunks: string[] = [...passages];
  for (const l of lines.slice(0, 120)) {
    if (l.sharedHeading) allTextChunks.push(l.sharedHeading);
    if (l.rawText) allTextChunks.push(l.rawText);
    else if (l.extractedDescription) allTextChunks.push(l.extractedDescription);
  }
  const combinedText = allTextChunks.join('\n');

  const emails: string[] = [];
  for (const m of combinedText.matchAll(EMAIL_RE)) {
    emails.push(m[1].toLowerCase());
  }

  const gstins: string[] = [];
  for (const m of combinedText.matchAll(GSTIN_RE)) {
    gstins.push(m[1].toUpperCase());
  }

  const taxIds: string[] = [...gstins];
  for (const m of combinedText.matchAll(TAX_LABEL_RE)) {
    const val = cleanEntityString(m[1]).toUpperCase();
    if (val.length >= 6 && /\d/.test(val)) {
      taxIds.push(val);
    }
  }

  const phones: string[] = [];
  for (const m of combinedText.matchAll(PHONE_RE)) {
    const raw = m[0].trim();
    const digits = raw.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 13 && !gstins.some((g) => g.includes(digits))) {
      phones.push(raw);
    }
  }

  const clientCandidates: string[] = [];
  const headerLines = passages
    .slice(0, 40)
    .flatMap((p) => p.split(/\n+/))
    .map((l) => l.trim())
    .filter((l) => l.length >= 2 && l.length <= 120);

  for (const line of headerLines) {
    const segments = line.split(/\s*\|\s*/);
    for (const seg of segments) {
      const m = LABELED_CLIENT_RE.exec(seg.trim());
      if (m) {
        const candidate = cleanEntityString(
          m[1].split(/\b(?:gstin|gst|email|ph|phone|mob|date|ref)\b/i)[0] ?? m[1],
        );
        if (
          candidate.length >= 2 &&
          candidate.length <= 80 &&
          !EMAIL_RE.test(candidate) &&
          !/^\d+$/.test(candidate)
        ) {
          EMAIL_RE.lastIndex = 0;
          clientCandidates.push(candidate);
        }
        EMAIL_RE.lastIndex = 0;
      } else if (ORG_SUFFIX_RE.test(seg) && seg.length <= 75) {
        const candidate = cleanEntityString(
          seg.replace(/\b(?:M\/s\.?|To\s*[:\-]|From\s*[:\-])\s*/gi, ''),
        );
        if (candidate.length >= 3 && !/@/.test(candidate)) {
          clientCandidates.push(candidate);
        }
      }
    }
  }

  const referenceNumbers: string[] = [];
  for (const m of combinedText.matchAll(REF_LABEL_RE)) {
    const ref = cleanEntityString(m[1]).toUpperCase();
    if (ref.length >= 3 && ref.length <= 30 && !/^(?:NO|NUMBER|DATE|NA)$/i.test(ref)) {
      referenceNumbers.push(ref);
    }
  }

  const locations: string[] = [];
  for (const m of combinedText.matchAll(LOCATION_LABEL_RE)) {
    const loc = cleanEntityString(m[1].split(/\b(?:gstin|email|phone|mob)\b/i)[0] ?? m[1]);
    if (loc.length >= 3 && loc.length <= 85) {
      locations.push(loc);
    }
  }
  for (const m of combinedText.matchAll(PIN_CODE_RE)) {
    locations.push(m[1]);
  }

  const { isoDates, labels: documentDateLabels } = extractNormalizedDates(combinedText);

  const itemCodes = dedupeCaseInsensitive(
    lines.map((l) => (l.extractedCode ? l.extractedCode.trim().toUpperCase() : '')).filter(Boolean),
    40,
  );

  const clientNames = dedupeCaseInsensitive(clientCandidates, 6);
  const uniqueEmails = dedupeCaseInsensitive(emails, 6);
  const uniquePhones = dedupeCaseInsensitive(phones, 4);
  const uniqueGstins = dedupeCaseInsensitive(gstins, 6);
  const uniqueTaxIds = dedupeCaseInsensitive(taxIds, 8);
  const uniqueRefs = dedupeCaseInsensitive(referenceNumbers, 8);
  const uniqueLocations = dedupeCaseInsensitive(locations, 6);

  // Build high-signal keywords from filename, clients, headings, item titles, codes, cities, and references
  const keywordPool: string[] = [];
  const fileBase = input.fileName.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[_-]+/g, ' ');
  keywordPool.push(...fileBase.split(/\s+/));
  for (const c of clientNames) keywordPool.push(c, ...c.split(/\s+/));
  for (const g of uniqueGstins) keywordPool.push(g);
  for (const r of uniqueRefs) keywordPool.push(r);
  for (const loc of uniqueLocations) keywordPool.push(...loc.split(/[\s,]+/));
  for (const code of itemCodes) keywordPool.push(code);
  for (const l of lines.slice(0, 60)) {
    if (l.sharedHeading) keywordPool.push(l.sharedHeading, ...l.sharedHeading.split(/[\s>/|]+/));
    const descTokens = normalizeText(l.extractedDescription).split(/\s+/);
    for (const dt of descTokens) {
      if (dt.length >= 3 && !STOPWORDS.has(dt) && !/^\d+$/.test(dt)) {
        keywordPool.push(dt);
      }
    }
  }
  const passageWords = normalizeText(passages.slice(0, 30).join(' ')).split(/\s+/);
  for (const w of passageWords) {
    if (w.length >= 4 && !STOPWORDS.has(w) && !/^\d{1,3}$/.test(w)) {
      keywordPool.push(w);
    }
  }

  const keywords = dedupeCaseInsensitive(
    keywordPool.filter((tok) => {
      const clean = tok.trim().toLowerCase();
      return clean.length >= 3 && !STOPWORDS.has(clean) && !/^\d{1,2}$/.test(clean);
    }),
    36,
  );

  // Compose crisp, buyer-friendly human summary
  const summaryParts: string[] = [];
  if (clientNames.length > 0) summaryParts.push(`Client: ${clientNames[0]}`);
  if (uniqueRefs.length > 0) summaryParts.push(`Ref: ${uniqueRefs[0]}`);
  if (uniqueGstins.length > 0) summaryParts.push(`GSTIN: ${uniqueGstins[0]}`);
  if (documentDateLabels.length > 0) summaryParts.push(`Dated ${documentDateLabels[0]}`);

  const sampleItems = dedupeCaseInsensitive(
    lines
      .slice(0, 5)
      .map((l) => l.extractedDescription.replace(/\s+/g, ' ').trim().slice(0, 48))
      .filter(Boolean),
    3,
  );
  if (lines.length > 0) {
    const itemsLead = `${lines.length} requested line${lines.length === 1 ? '' : 's'}`;
    summaryParts.push(sampleItems.length > 0 ? `${itemsLead} (${sampleItems.join('; ')})` : itemsLead);
  } else if (passages.length > 0) {
    const preview = cleanEntityString(passages.slice(0, 2).join(' — ')).slice(0, 140);
    if (preview) summaryParts.push(preview);
  }

  const shortSummary =
    summaryParts.length > 0
      ? summaryParts.join(' · ')
      : `${input.fileName} (${lines.length} line items extracted)`;

  const rawExcerpt = cleanEntityString(passages.slice(0, 18).join(' \n '))
    .slice(0, 1200)
    .trim();

  return {
    clientNames,
    emails: uniqueEmails,
    phones: uniquePhones,
    gstins: uniqueGstins,
    taxIds: uniqueTaxIds,
    documentDates: isoDates,
    documentDateLabels,
    referenceNumbers: uniqueRefs,
    locations: uniqueLocations,
    itemCodes,
    keywords,
    shortSummary,
    rawExcerpt,
  };
}

export function mergeRfqDocumentIntelligences(
  docs: readonly RfqDocumentIntelligence[],
  fallbackFileNames: readonly string[] = [],
  totalLinesCount?: number,
): RfqDocumentIntelligence {
  if (docs.length === 0) {
    return extractRfqDocumentIntelligence({
      fileName: fallbackFileNames[0] ?? 'RFQ',
      lines: [],
    });
  }
  const clientNames = dedupeCaseInsensitive(docs.flatMap((d) => d.clientNames), 8);
  const emails = dedupeCaseInsensitive(docs.flatMap((d) => d.emails), 8);
  const phones = dedupeCaseInsensitive(docs.flatMap((d) => d.phones), 6);
  const gstins = dedupeCaseInsensitive(docs.flatMap((d) => d.gstins), 6);
  const taxIds = dedupeCaseInsensitive(docs.flatMap((d) => d.taxIds), 8);
  const documentDates = dedupeCaseInsensitive(docs.flatMap((d) => d.documentDates), 8);
  const documentDateLabels = dedupeCaseInsensitive(docs.flatMap((d) => d.documentDateLabels), 8);
  const referenceNumbers = dedupeCaseInsensitive(docs.flatMap((d) => d.referenceNumbers), 8);
  const locations = dedupeCaseInsensitive(docs.flatMap((d) => d.locations), 8);
  const itemCodes = dedupeCaseInsensitive(docs.flatMap((d) => d.itemCodes), 50);
  const keywords = dedupeCaseInsensitive(docs.flatMap((d) => d.keywords), 40);
  const rawExcerpt = docs
    .map((d) => d.rawExcerpt)
    .filter(Boolean)
    .join('\n')
    .slice(0, 1600);

  const primarySummary = docs.map((d) => d.shortSummary).find(Boolean) ?? '';
  const shortSummary =
    docs.length > 1 && totalLinesCount !== undefined
      ? `${docs.length} files (${totalLinesCount} lines) · ${primarySummary}`.slice(0, 260)
      : primarySummary;

  return {
    clientNames,
    emails,
    phones,
    gstins,
    taxIds,
    documentDates,
    documentDateLabels,
    referenceNumbers,
    locations,
    itemCodes,
    keywords,
    shortSummary,
    rawExcerpt,
  };
}

export function coerceRfqDocumentIntelligence(
  manifest: Record<string, unknown> | null | undefined,
  fallback?: {
    fileNames?: readonly string[];
    summaryText?: string | null;
    lineSnippets?: ReadonlyArray<{
      rawText?: string;
      extractedCode?: string | null;
      extractedDescription: string;
      sharedHeading?: string | null;
    }>;
    threadTitle?: string | null;
  },
): RfqDocumentIntelligence {
  const stored = manifest?.documentIntelligence as Partial<RfqDocumentIntelligence> | undefined;
  if (stored && typeof stored === 'object' && Array.isArray(stored.keywords)) {
    return {
      clientNames: Array.isArray(stored.clientNames) ? stored.clientNames.map(String) : [],
      emails: Array.isArray(stored.emails) ? stored.emails.map(String) : [],
      phones: Array.isArray(stored.phones) ? stored.phones.map(String) : [],
      gstins: Array.isArray(stored.gstins) ? stored.gstins.map(String) : [],
      taxIds: Array.isArray(stored.taxIds) ? stored.taxIds.map(String) : [],
      documentDates: Array.isArray(stored.documentDates) ? stored.documentDates.map(String) : [],
      documentDateLabels: Array.isArray(stored.documentDateLabels) ? stored.documentDateLabels.map(String) : [],
      referenceNumbers: Array.isArray(stored.referenceNumbers) ? stored.referenceNumbers.map(String) : [],
      locations: Array.isArray(stored.locations) ? stored.locations.map(String) : [],
      itemCodes: Array.isArray(stored.itemCodes) ? stored.itemCodes.map(String) : [],
      keywords: stored.keywords.map(String),
      shortSummary: typeof stored.shortSummary === 'string' ? stored.shortSummary : fallback?.summaryText ?? '',
      rawExcerpt: typeof stored.rawExcerpt === 'string' ? stored.rawExcerpt : '',
    };
  }

  return extractRfqDocumentIntelligence({
    fileName: fallback?.fileNames?.[0] ?? fallback?.threadTitle ?? 'RFQ Document',
    rawPassages: [
      ...(fallback?.threadTitle ? [fallback.threadTitle] : []),
      ...(fallback?.summaryText ? [fallback.summaryText] : []),
    ],
    lines: fallback?.lineSnippets ?? [],
  });
}
