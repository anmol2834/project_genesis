import { extractNormalizedDates } from '../rfq/rfq-document-intelligence.js';

export type CommercialSearchField =
  | 'gstin'
  | 'email'
  | 'thread'
  | 'client'
  | 'date'
  | 'sku'
  | 'ref'
  | 'quote'
  | 'rfq';

export interface ParsedCommercialSearchQuery {
  raw: string;
  normalized: string;
  hasCriteria: boolean;
  fieldFilters: Partial<Record<CommercialSearchField, string[]>>;
  strictEmails: string[];
  strictGstins: string[];
  strictQuoteCodes: string[];
  strictUuidPrefixes: string[];
  isoDates: string[];
  generalTokens: string[];
}

export interface CommercialSearchDocument {
  id: string;
  threadId?: string | null;
  threadTitle?: string | null;
  rfqJobId?: string | null;
  rfqFileNames?: readonly string[];
  draftCodes?: readonly string[];
  fileNames?: readonly string[];
  clientNames?: readonly string[];
  emails?: readonly string[];
  phones?: readonly string[];
  gstins?: readonly string[];
  taxIds?: readonly string[];
  referenceNumbers?: readonly string[];
  dates?: readonly string[]; // ISO YYYY-MM-DD + readable labels + createdAt/updatedAt
  locations?: readonly string[];
  itemCodes?: readonly string[];
  itemTitles?: readonly string[];
  keywords?: readonly string[];
  creatorName?: string | null;
  creatorRole?: string | null;
  shortSummary?: string | null;
  rawExcerpt?: string | null;
  linkedRfqNames?: readonly string[];
  linkedQuoteCodes?: readonly string[];
}

export interface CommercialSearchHit {
  matched: boolean;
  score: number;
  matchReasons: string[];
}

const PREFIXED_TERM_RE = /\b(gstin|email|thread|client|date|sku|ref|quote|rfq)\s*:\s*("([^"]+)"|[^\s]+)/gi;
const STRICT_EMAIL_RE = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const STRICT_GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;
const DRAFT_CODE_RE = /^QT-[A-Z0-9-]+$/i;
const UUID_PREFIX_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){0,4}(?:-[0-9a-f]{0,12})?$/i;

const QUERY_STOPWORDS = new Set(['for', 'the', 'and', 'with', 'from', 'of', 'in', 'on', 'by', 'to', 'a', 'an']);

function normalizeSimple(s: string): string {
  return s.trim().toLowerCase();
}

function compactAlnum(s: string): string {
  return s.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
}

export function parseCommercialSearchQuery(rawQuery: string): ParsedCommercialSearchQuery {
  const raw = rawQuery.trim();
  if (!raw) {
    return {
      raw: '',
      normalized: '',
      hasCriteria: false,
      fieldFilters: {},
      strictEmails: [],
      strictGstins: [],
      strictQuoteCodes: [],
      strictUuidPrefixes: [],
      isoDates: [],
      generalTokens: [],
    };
  }

  const fieldFilters: Partial<Record<CommercialSearchField, string[]>> = {};
  let remainder = raw;

  for (const m of raw.matchAll(PREFIXED_TERM_RE)) {
    const field = m[1].toLowerCase() as CommercialSearchField;
    const val = (m[3] ?? m[2] ?? '').trim();
    if (val) {
      fieldFilters[field] = [...(fieldFilters[field] ?? []), val.toLowerCase()];
    }
    remainder = remainder.replace(m[0], ' ');
  }

  const { isoDates } = extractNormalizedDates(remainder);
  // Remove explicit numeric dates already parsed into isoDates from noisy slash/dash tokens so date format diffs match reliably
  const cleanedRemainder = remainder
    .replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]20\d{2}\b/g, ' ');

  const rawTokens = cleanedRemainder
    .split(/[\s,;]+/)
    .map((t) => t.replace(/^["']+|["']+$/g, '').trim())
    .filter(Boolean);

  const strictEmails: string[] = [];
  const strictGstins: string[] = [];
  const strictQuoteCodes: string[] = [];
  const strictUuidPrefixes: string[] = [];
  const generalTokens: string[] = [];

  for (const tok of rawTokens) {
    const low = tok.toLowerCase();
    if (STRICT_EMAIL_RE.test(tok)) {
      strictEmails.push(low);
    } else if (STRICT_GSTIN_RE.test(tok)) {
      strictGstins.push(tok.toUpperCase());
    } else if (DRAFT_CODE_RE.test(tok)) {
      strictQuoteCodes.push(tok.toUpperCase());
    } else if (UUID_PREFIX_RE.test(tok) && tok.length >= 8 && /[0-9]/.test(tok) && /[a-f]/i.test(tok)) {
      strictUuidPrefixes.push(low);
    } else if (!QUERY_STOPWORDS.has(low)) {
      generalTokens.push(low);
    }
  }

  const hasCriteria =
    Object.keys(fieldFilters).length > 0 ||
    strictEmails.length > 0 ||
    strictGstins.length > 0 ||
    strictQuoteCodes.length > 0 ||
    strictUuidPrefixes.length > 0 ||
    isoDates.length > 0 ||
    generalTokens.length > 0;

  return {
    raw,
    normalized: raw.toLowerCase(),
    hasCriteria,
    fieldFilters,
    strictEmails,
    strictGstins,
    strictQuoteCodes,
    strictUuidPrefixes,
    isoDates,
    generalTokens,
  };
}

function anyContains(list: readonly (string | null | undefined)[] | undefined, needle: string, exactOnly = false): boolean {
  if (!list?.length || !needle) return false;
  const lowNeedle = needle.toLowerCase();
  const compactNeedle = compactAlnum(needle);
  return list.some((entry) => {
    if (!entry) return false;
    const low = entry.toLowerCase();
    if (exactOnly) return low === lowNeedle || (compactNeedle.length >= 4 && compactAlnum(low) === compactNeedle);
    return low.includes(lowNeedle) || (compactNeedle.length >= 4 && compactAlnum(low).includes(compactNeedle));
  });
}

function extractIsoSet(dates: readonly (string | null | undefined)[] | undefined): string[] {
  const out = new Set<string>();
  for (const d of dates ?? []) {
    if (!d) continue;
    const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(d.trim());
    if (isoMatch) out.add(isoMatch[1]);
    const extracted = extractNormalizedDates(d);
    for (const iso of extracted.isoDates) out.add(iso);
  }
  return [...out];
}

export function evaluateCommercialSearch(
  query: ParsedCommercialSearchQuery,
  doc: CommercialSearchDocument,
): CommercialSearchHit {
  if (!query.hasCriteria) {
    return { matched: true, score: 0, matchReasons: [] };
  }

  const reasons = new Set<string>();
  let score = 0;

  const docIds = [doc.id, doc.rfqJobId, doc.threadId].filter((v): v is string => Boolean(v));
  const docGstinsAndTax = [...(doc.gstins ?? []), ...(doc.taxIds ?? [])];
  const docEmails = doc.emails ?? [];
  const docClients = doc.clientNames ?? [];
  const docFiles = doc.fileNames ?? [];
  const docDrafts = doc.draftCodes ?? [];
  const docRefs = doc.referenceNumbers ?? [];
  const docPhones = doc.phones ?? [];
  const docLocations = doc.locations ?? [];
  const docSkus = doc.itemCodes ?? [];
  const docTitles = doc.itemTitles ?? [];
  const docKeywords = doc.keywords ?? [];
  const docLinkedRfqs = doc.linkedRfqNames ?? [];
  const docLinkedQuotes = doc.linkedQuoteCodes ?? [];
  const docIsoDates = extractIsoSet(doc.dates);
  const dateSearchStrings = [...docIsoDates, ...(doc.dates ?? []).filter((v): v is string => Boolean(v))];

  // 1) Explicit field prefixes (must ALL match if specified)
  for (const [field, values] of Object.entries(query.fieldFilters) as Array<[CommercialSearchField, string[]]>) {
    for (const val of values) {
      if (field === 'gstin') {
        if (!anyContains(docGstinsAndTax, val)) return { matched: false, score: 0, matchReasons: [] };
        score += 1000;
        reasons.add('GSTIN / Tax ID');
      } else if (field === 'email') {
        if (!anyContains(docEmails, val)) return { matched: false, score: 0, matchReasons: [] };
        score += 1000;
        reasons.add('Email');
      } else if (field === 'thread') {
        if (!anyContains([doc.threadId, doc.threadTitle], val)) return { matched: false, score: 0, matchReasons: [] };
        score += 950;
        reasons.add('Thread');
      } else if (field === 'client') {
        if (!anyContains(docClients, val)) return { matched: false, score: 0, matchReasons: [] };
        score += 850;
        reasons.add('Client Name');
      } else if (field === 'date') {
        const parsedDate = extractNormalizedDates(val).isoDates;
        const ok =
          parsedDate.length > 0
            ? parsedDate.some((iso) => docIsoDates.includes(iso))
            : anyContains(dateSearchStrings, val);
        if (!ok) return { matched: false, score: 0, matchReasons: [] };
        score += 650;
        reasons.add('Date');
      } else if (field === 'sku') {
        if (!anyContains([...docSkus, ...docTitles], val)) return { matched: false, score: 0, matchReasons: [] };
        score += 650;
        reasons.add('Item / SKU');
      } else if (field === 'ref') {
        if (!anyContains(docRefs, val)) return { matched: false, score: 0, matchReasons: [] };
        score += 800;
        reasons.add('Reference No');
      } else if (field === 'quote') {
        if (!anyContains([...docDrafts, ...docLinkedQuotes], val)) return { matched: false, score: 0, matchReasons: [] };
        score += 950;
        reasons.add('Quote Code');
      } else if (field === 'rfq') {
        if (!anyContains([...docFiles, ...docLinkedRfqs, doc.rfqJobId], val)) {
          return { matched: false, score: 0, matchReasons: [] };
        }
        score += 850;
        reasons.add('RFQ File');
      }
    }
  }

  // 2) Strict auto-detected identifiers (zero false-positive gate)
  for (const email of query.strictEmails) {
    if (!anyContains(docEmails, email, true)) return { matched: false, score: 0, matchReasons: [] };
    score += 1000;
    reasons.add(`Email: ${email}`);
  }
  for (const gstin of query.strictGstins) {
    if (!anyContains(docGstinsAndTax, gstin, true)) return { matched: false, score: 0, matchReasons: [] };
    score += 1000;
    reasons.add(`GSTIN: ${gstin}`);
  }
  for (const qCode of query.strictQuoteCodes) {
    const direct = anyContains(docDrafts, qCode);
    const linked = anyContains(docLinkedQuotes, qCode);
    if (!direct && !linked) return { matched: false, score: 0, matchReasons: [] };
    score += direct ? 1000 : 350;
    reasons.add(direct ? `Quote Code: ${qCode}` : `Linked Quote: ${qCode}`);
  }
  for (const prefix of query.strictUuidPrefixes) {
    if (!docIds.some((id) => id.toLowerCase().startsWith(prefix))) {
      return { matched: false, score: 0, matchReasons: [] };
    }
    score += 1000;
    reasons.add(doc.threadId?.toLowerCase().startsWith(prefix) ? 'Thread ID' : 'Record ID');
  }
  for (const iso of query.isoDates) {
    if (!docIsoDates.includes(iso)) return { matched: false, score: 0, matchReasons: [] };
    score += 650;
    reasons.add(`Date: ${iso}`);
  }

  // 3) Conjunctive precision across remaining general tokens
  for (const tok of query.generalTokens) {
    let tokScore = 0;

    if (docIds.some((id) => normalizeSimple(id).startsWith(tok))) {
      tokScore = Math.max(tokScore, 950);
      reasons.add('ID / Thread ID');
    }
    if (anyContains(docDrafts, tok)) {
      tokScore = Math.max(tokScore, 920);
      reasons.add('Quote Code');
    }
    if (anyContains(docGstinsAndTax, tok)) {
      tokScore = Math.max(tokScore, 920);
      reasons.add('GSTIN / Tax ID');
    }
    if (anyContains(docEmails, tok)) {
      tokScore = Math.max(tokScore, 900);
      reasons.add('Email');
    }
    if (anyContains(docClients, tok)) {
      tokScore = Math.max(tokScore, 820);
      reasons.add('Client Name');
    }
    if (anyContains(docFiles, tok)) {
      tokScore = Math.max(tokScore, 780);
      reasons.add('File Name');
    }
    if (anyContains(docRefs, tok)) {
      tokScore = Math.max(tokScore, 760);
      reasons.add('Reference No');
    }
    if (anyContains(docPhones, tok)) {
      tokScore = Math.max(tokScore, 740);
      reasons.add('Phone');
    }
    if (anyContains(docSkus, tok)) {
      tokScore = Math.max(tokScore, 640);
      reasons.add('SKU / Code');
    }
    if (anyContains(dateSearchStrings, tok)) {
      tokScore = Math.max(tokScore, 600);
      reasons.add('Date');
    }
    if (anyContains([doc.threadTitle], tok)) {
      tokScore = Math.max(tokScore, 540);
      reasons.add('Thread');
    }
    if (anyContains(docLocations, tok)) {
      tokScore = Math.max(tokScore, 460);
      reasons.add('Location');
    }
    if (anyContains(docTitles, tok) || anyContains(docKeywords, tok)) {
      tokScore = Math.max(tokScore, 420);
      reasons.add('Keywords / Items');
    }
    if (anyContains([doc.creatorName, doc.creatorRole], tok)) {
      tokScore = Math.max(tokScore, 360);
      reasons.add('Owner / Creator');
    }
    if (anyContains([doc.shortSummary, doc.rawExcerpt], tok)) {
      tokScore = Math.max(tokScore, 260);
      reasons.add('Document Summary');
    }
    if (anyContains(docLinkedRfqs, tok)) {
      tokScore = Math.max(tokScore, 220);
      reasons.add('Linked RFQ');
    }
    if (anyContains(docLinkedQuotes, tok)) {
      tokScore = Math.max(tokScore, 220);
      reasons.add('Linked Quote');
    }

    if (tokScore === 0) {
      // Strict conjunctive disqualification: avoid wrong partial results!
      return { matched: false, score: 0, matchReasons: [] };
    }
    score += tokScore;
  }

  // Exact full-phrase boost on client, draft code, or filename
  if (query.raw.length >= 3) {
    if (anyContains(docClients, query.raw, true) || anyContains(docDrafts, query.raw, true) || anyContains(docFiles, query.raw, true)) {
      score += 500;
    } else if (anyContains(docClients, query.raw) || anyContains([doc.threadTitle], query.raw)) {
      score += 200;
    }
  }

  return {
    matched: true,
    score,
    matchReasons: [...reasons],
  };
}
