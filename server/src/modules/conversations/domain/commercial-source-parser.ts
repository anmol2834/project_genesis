/**
 * Span-aware commercial source parser & scoped quantity binder.
 *
 * Parses a quotation / RFQ / chat source message ONCE into non-overlapping
 * semantic roles while preserving raw text, line boundaries, leading zeros,
 * Unicode dashes, and source offsets:
 *   - recipient / buyer / contact / phone / email / tax ID / address spans
 *   - freight / discount / payment-term spans
 *   - eligible item spans (strictly excluding recipient & address text)
 *   - explicit per-SKU quantities, scoped distributive quantities ("each 10 quantities",
 *     "10 each", "10 pcs each", "10 each of A and B", "sabki 10-10 qty"),
 *     fractional service quantities ("2.5 hours"), combined-total detection,
 *     and non-quantity guards (unit prices, dimensions, MOQs, percentages, addresses).
 */
import { Decimal } from 'decimal.js';
import { parseIndianNumberExpression } from '../../knowledge/domain/measure-registry.js';
import { detectCurrencyIn } from '../../knowledge/domain/values.js';
import type { WholeMessageCommercialFacts } from '../dto/conversation.contracts.js';

export interface RoleSpan {
  start: number;
  end: number;
  role:
    | 'recipient_block'
    | 'address'
    | 'phone'
    | 'email'
    | 'tax_id'
    | 'freight'
    | 'discount'
    | 'payment_terms'
    | 'document_ref'
    | 'sku'
    | 'item_clause';
}

export interface ScopedLineToken {
  sku: string;
  quantity: string | null;
  unit: string | null;
  discountPct?: number | null;
  discountAmount?: string | null;
  unitPriceOverride?: string | null;
  taxRatePct?: number | null;
  hsnSacCode?: string | null;
  rawSegment: string;
  start: number;
  end: number;
  quantitySource: 'explicit' | 'shared_distributive' | 'none';
}

export interface CombinedTotalAllocation {
  total: string;
  unit: string | null;
  skus: string[];
  rawText: string;
}

export interface ParsedCommercialMessage {
  rawText: string;
  normalizedText: string;
  facts: WholeMessageCommercialFacts;
  spans: RoleSpan[];
  eligibleItemSpans: Array<{ start: number; end: number; text: string }>;
  eligibleItemText: string;
  lines: ScopedLineToken[];
  combinedTotalAllocations: CombinedTotalAllocation[];
}

/** Normalizes Unicode dashes and horizontal whitespace while PRESERVING line breaks (\n). */
export function normalizePreserveLines(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
}

const INDIAN_GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;

/** Detects non-authoritative / placeholder tax IDs like XXXXXXXX, 00000000, TBD, N/A. */
export function isPlaceholderTaxIdValue(value: string | null | undefined): boolean {
  if (!value) return false;
  const cleaned = value.trim().replace(/[\s\-_]/g, '').toUpperCase();
  if (!cleaned) return false;
  if (/^(?:TBD|NA|N\/A|NONE|NULL|UNKNOWN|PENDING|DUMMY|SAMPLE|TEST\d*|TEMP\d*|PLACEHOLDER)$/.test(cleaned)) {
    return true;
  }
  if (/^(.)\1{3,}$/.test(cleaned)) return true;
  if (/X{4,}/.test(cleaned)) return true;
  if (/^0{6,}$/.test(cleaned)) return true;
  if (/^1234567/.test(cleaned)) return true;
  return false;
}

/**
 * Document reference pattern (PO, Invoice, Ticket, saved Quote ref).
 * Deliberately does NOT match bare imperative "Quote AX-10" — requires either
 * an explicit QT-/QTN- prefix OR a ref marker (`quote #`, `quote no.`, `quote ref`).
 */
const DOC_REF_RE =
  /\b(?:(?:po|p\.o\.|purchase\s+order|inv|invoice|order|ord|ticket|case|ref)[\s#:-]+([A-Za-z0-9][A-Za-z0-9\-_/]{2,})|(?:quote|quotation|qtn)\s*(?:#|no\.?|number|ref\.?|id)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9\-_/]{2,})|(QTN?-[A-Za-z0-9][A-Za-z0-9\-_/]{1,}))\b/gi;

/** Matches alphanumeric SKU / model codes (preserving leading zeros & suffixes up to 10-letter prefixes). */
export const COMMERCIAL_SKU_TOKEN_RE =
  /\b(?:[A-Za-z]{1,10}[-_/][A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+)*|[A-Za-z]{2,8}\d{2,}[A-Za-z0-9-]*|0\d{3,}[A-Za-z0-9-]*)\b/g;

const NUMBER_WORDS: Record<string, string> = {
  zero: '0',
  one: '1',
  ek: '1',
  two: '2',
  do: '2',
  three: '3',
  teen: '3',
  four: '4',
  char: '4',
  chaar: '4',
  five: '5',
  paanch: '5',
  panch: '5',
  six: '6',
  chhe: '6',
  che: '6',
  seven: '7',
  saat: '7',
  eight: '8',
  aath: '8',
  nine: '9',
  nau: '9',
  ten: '10',
  das: '10',
  twelve: '12',
  fifteen: '15',
  twenty: '20',
};

const UNIT_TOKEN_RE =
  /^(?:units?|pcs?|pieces?|nos?\.?|items?|sets?|boxes?|packs?|nag|rft|sqft|sq\.?\s*ft|mtrs?|meters?|metres?|m|ft|feet|hours?|hrs?|hr|days?|months?|visits?|kits?|pairs?|rolls?|kg|kgs|liters?|litres?|l)$/i;

const UNIT_INLINE_SRC =
  '(?:units?|pcs?|pieces?|nos?\\.?|items?|sets?|boxes?|packs?|nag|rft|sqft|sq\\.?\\s*ft|mtrs?|meters?|metres?|ft|feet|hours?|hrs?|hr|days?|months?|visits?|kits?|pairs?|rolls?|kg|kgs|liters?|litres?)';

function overlapsAny(spans: RoleSpan[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function isValidPhone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(trimmed)) return false;
  if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/** Extracts document references (PO/Invoice/QT-) WITHOUT falsely catching imperative "Quote AX-10". */
export function extractCommercialDocRefs(text: string): Set<string> {
  const refs = new Set<string>();
  const norm = normalizePreserveLines(text);
  for (const m of norm.matchAll(DOC_REF_RE)) {
    const captured = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase();
    if (captured) refs.add(captured);
    if (m[0]) refs.add(m[0].trim().toLowerCase());
  }
  return refs;
}

/** Returns true if a line/segment looks purely like a street/postal address header rather than a product demand line. */
export function isAddressLikeLine(text: string): boolean {
  const norm = normalizePreserveLines(text).trim();
  if (!norm) return false;
  const hasAddressMarkers = [
    /\b(?:tech\s+park|it\s+park|industrial\s+(?:area|estate|park)|business\s+park|corporate\s+park)\b/i,
    /\b(?:no\.?\s*\d+[a-z]?(?:\s*[,/-])|\d+(?:st|nd|rd|th)\s+floor|ground\s+floor|floor\s+\d+|tower[\s-]*[a-z0-9]+|block[\s-]*[a-z0-9]+|wing[\s-]*[a-z0-9]+|phase[\s-]*[a-z0-9]+|sector[\s-]*\d+|plot[\s-]*(?:no\.?\s*)?\d+|door\s*(?:no\.?)?\s*\d+)\b/i,
    /\b(?:radial\s+road|main\s+road|ring\s+road|link\s+road|high\s+street|feet\s+road|ft\.?\s+road|\d+(?:st|nd|rd|th)\s+street|road|rd\.?|street|st\.?|avenue|ave\.?|lane|marg|nagar|colony|chowk|layout|complex|plaza|building|bldg\.?)\b/i,
    /\b(?:pin(?:code)?\s*[:=-]?\s*\d{5,6}|-\s*\d{5,6}\b|\b\d{6}\s*,?\s*(?:india|in)?\b|\b(?:city|chennai|mumbai|delhi|bengaluru|bangalore|hyderabad|pune|kolkata|ahmedabad|surat|noida|gurgaon|gurugram|tamil\s+nadu|maharashtra|karnataka|gujarat|telangana|kerala|india|usa|uk|uae|singapore)\b)/i,
  ].filter((re) => re.test(norm)).length;
  // Require >= 2 address markers AND no explicit order-quantity pattern (like "200 feet of cable" or "qty 10")
  const hasOrderQty =
    /\b(?:qty|quantity|qnty)\s*[:=-]?\s*\d/i.test(norm) ||
    /\b\d+(?:\.\d+)?\s*(?:pcs?|pieces?|nos|units?|sets?|boxes?|hours?|hrs?|feet|ft|meters?|metres?)\s+of\b/i.test(norm);
  return hasAddressMarkers >= 2 && !hasOrderQty;
}

const PRONOUN_RE = /\(\s*(?:he\/him|she\/her|they\/them|he\/they|she\/they)\s*\)/gi;

const JOB_TITLE_TOKEN_RE =
  /\b(?:asst\.?[\s-]?manager|assistant\s+manager|associate\s+manager|deputy\s+manager|general\s+manager|senior\s+manager|project\s+manager|procurement\s+manager|purchase\s+manager|operations\s+manager|sales\s+manager|account\s+manager|branch\s+manager|regional\s+manager|facility\s+manager|facilities\s+manager|manager|director|managing\s+director|vice\s+president|president|ceo|cfo|cto|coo|vp|avp|svp|gm|dgm|agm|md|head(?:\s+of\s+[a-z]+)?|team\s+lead|lead|executive|officer|coordinator|engineer|specialist|consultant|supervisor|proprietor|founder|co[\s-]?founder|partner|owner|admin(?:istrator)?|buyer|purchaser|procurement|representative|rep\.?)\b/gi;

const CORP_SUFFIX_RE =
  /\b(?:private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llp|inc\.?|incorporation|incorporated|corporation|corp\.?|llc|plc|gmbh|co\.?|enterprises?|industries|solutions|technologies|systems|holdings|associates|traders|trading|exports|imports|contractors|engineering|infra(?:structure)?|interiors?|hospitality|hotels?|resorts?|builders?|construction|developers?|logistics|healthcare|pharma(?:ceuticals)?|hospitals?|clinics?|ventures|capital|group|services\s+(?:mumbai|delhi|chennai|bengaluru|bangalore|pune|hyderabad|india)?\s*(?:private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?)?)\b/i;

const ADDRESS_START_RE =
  /\b(?:international\s+tech\s+park|tech\s+park|it\s+park|business\s+park|industrial\s+(?:area|estate|park)|no\.?\s*\d+[a-z]?(?=\s*[,/-])|plot\s*(?:no\.?)?\s*\d|survey\s*(?:no\.?)?\s*\d|door\s*(?:no\.?)?\s*\d|flat\s*(?:no\.?)?\s*\d|office\s*(?:no\.?)?\s*\d|shop\s*(?:no\.?)?\s*\d|suite\s*(?:no\.?)?\s*\d|unit\s*(?:no\.?)?\s*\d|sector\s*-?\s*\d|\d+(?:st|nd|rd|th)\s+floor|ground\s+floor|floor\s+\d|tower[\s-]*[a-z0-9]|block[\s-]*[a-z0-9]|wing[\s-]*[a-z0-9]|bldg\.?|building\b|complex\b|plaza\b|chambers\b|house\b\s*,|\d+\s+(?:feet|ft\.?)\s+(?:radial\s+)?road)\b/i;

interface ParsedRecipientFields {
  buyerName: string | null;
  buyerContactName: string | null;
  buyerPhone: string | null;
  buyerEmail: string | null;
  buyerAddress: string | null;
  buyerTaxId: string | null;
  buyerTaxIdPlaceholder: string | null;
  buyerAmbiguousNote: string | null;
}

/**
 * Parses a quoted or unquoted recipient/signature block into legal buyer name,
 * contact person, phone, email, tax ID, and full street/postal address without
 * leaking pronouns or job titles into `buyerName`.
 */
export function parseRecipientBlock(rawBlock: string): ParsedRecipientFields {
  let work = normalizePreserveLines(rawBlock).trim();
  // Unwrap outer quotes if present
  if ((work.startsWith('"') && work.endsWith('"')) || (work.startsWith("'") && work.endsWith("'"))) {
    work = work.slice(1, -1).trim();
  }
  // Convert markdown mailto links `[aman@example.org](mailto:aman@example.org)` to plain email
  work = work.replace(/\[([^\]]+@[^\]]+)\]\(\s*mailto:[^)]+\)/gi, '$1');

  let buyerEmail: string | null = null;
  let buyerPhone: string | null = null;
  let buyerTaxId: string | null = null;
  let buyerTaxIdPlaceholder: string | null = null;

  // 1) Extract email & strip its label
  const emailLabeledRe = /\b(?:e-?mail(?:\s*(?:id|address))?\s*[:=-]\s*)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i;
  const emailM = emailLabeledRe.exec(work);
  if (emailM?.[1]) {
    buyerEmail = emailM[1].trim().toLowerCase();
    work = `${work.slice(0, emailM.index)} ${work.slice(emailM.index + emailM[0].length)}`;
  }

  // 2) Extract Tax ID / GSTIN & strip (must contain at least one digit unless known placeholder, so "18% gst also" never becomes taxId="ALSO"!)
  const taxRe = /\b(?:gstin|gst\s*(?:no\.?|number|id)?|tax\s*id|vat(?:\s*(?:no\.?|number|id))?|tin)\s*[:=#-]?\s*([A-Za-z0-9\-]{4,24})\b/i;
  const taxM = taxRe.exec(work);
  if (taxM?.[1]) {
    const rawTax = taxM[1].trim();
    if (isPlaceholderTaxIdValue(rawTax)) {
      buyerTaxIdPlaceholder = rawTax;
      work = `${work.slice(0, taxM.index)} ${work.slice(taxM.index + taxM[0].length)}`;
    } else if (/\d/.test(rawTax)) {
      buyerTaxId = rawTax.toUpperCase();
      work = `${work.slice(0, taxM.index)} ${work.slice(taxM.index + taxM[0].length)}`;
    }
  }

  // 3) Extract phone (labeled first, then international/mobile) & strip
  const labeledPhoneRe =
    /\b(?:(?:client'?s?|buyer'?s?|customer'?s?)?\s*(?:phone|mobile|mob\.?|contact|whatsapp|tel\.?|ph\.?)(?:\s*(?:no\.?|number|num))?)\s*[:=-]?\s*(\+?\d[\d\s\-().]{6,18}\d)\b/i;
  const lpM = labeledPhoneRe.exec(work);
  if (lpM?.[1] && isValidPhone(lpM[1])) {
    buyerPhone = lpM[1].trim().replace(/\s+/g, ' ');
    work = `${work.slice(0, lpM.index)} ${work.slice(lpM.index + lpM[0].length)}`;
  } else {
    const barePhoneRe = /(?:^|[\s,(])(\+\d{1,3}[\s-]?\d[\d\s\-()]{7,14}\d|\b[6-9]\d{9}\b)(?=\s*(?:[,;\n.)]|$))/;
    const bpM = barePhoneRe.exec(work);
    if (bpM?.[1] && isValidPhone(bpM[1])) {
      buyerPhone = bpM[1].trim().replace(/\s+/g, ' ');
      work = `${work.slice(0, bpM.index)} ${work.slice(bpM.index + bpM[0].length)}`;
    }
  }

  // Strip explicit address label prefix if the whole block was an address ("delivery to ...")
  const explicitAddrLabelRe = /\b(?:billing\s+address|shipping\s+address|delivery\s+address|address)\s*[:=-]\s*/i;
  let buyerAddress: string | null = null;
  const explicitAddrM = explicitAddrLabelRe.exec(work);
  let identityPart = work;
  if (explicitAddrM) {
    identityPart = work.slice(0, explicitAddrM.index).trim();
    buyerAddress = work.slice(explicitAddrM.index + explicitAddrM[0].length).trim();
  } else {
    // Detect unlabeled address onset:
    // Priority A: right after a corporate suffix (e.g. "... Private Limited International Tech Park Chennai, ...")
    const corpSuffixExec =
      /\b(?:private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llp|inc\.?|incorporation|incorporated|corporation|corp\.?|llc|plc|gmbh)\b/i.exec(
        work,
      );
    if (corpSuffixExec) {
      const afterCorpIdx = corpSuffixExec.index + corpSuffixExec[0].length;
      const tail = work.slice(afterCorpIdx).replace(/^[\s,;|\-]+/, '').trim();
      if (tail.length >= 6 && (ADDRESS_START_RE.test(tail) || isAddressLikeLine(tail) || /\b\d{5,6}\b/.test(tail))) {
        identityPart = work.slice(0, afterCorpIdx).trim();
        buyerAddress = tail;
      }
    }

    // Priority B: newline or comma-delimited address section when no corporate suffix matched
    if (!buyerAddress) {
      const addrStartM = ADDRESS_START_RE.exec(work);
      if (addrStartM && addrStartM.index > 0) {
        const tail = work.slice(addrStartM.index).trim();
        if (isAddressLikeLine(tail) || /\b\d{5,6}\b/.test(tail) || /,/.test(tail)) {
          identityPart = work.slice(0, addrStartM.index).trim();
          buyerAddress = tail;
        }
      } else if (addrStartM && addrStartM.index === 0 && isAddressLikeLine(work)) {
        identityPart = '';
        buyerAddress = work.trim();
      }
    }
  }

  // Clean address punctuation & trailing separators
  if (buyerAddress) {
    buyerAddress = buyerAddress
      .replace(/\s*\n\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/^[,;:\s\-]+|[,;:\s]+$/g, '')
      .trim();
    if (buyerAddress.length < 4) buyerAddress = null;
  }

  // Clean identity part -> separate contact name (without pronouns/job title) vs legal buyer/company name
  let buyerName: string | null = null;
  let buyerContactName: string | null = null;
  const buyerAmbiguousNote: string | null = null;

  const cleanIdentity = identityPart
    .replace(/\b(?:buyer|customer|client|party|bill\s+to|billed\s+to)\s*(?:name)?\s*[:=-]\s*/gi, '')
    .replace(PRONOUN_RE, ' ')
    .replace(/\s*\n\s*/g, ' | ')
    .replace(/[ \t]+/g, ' ')
    .replace(/^[,;:|'\s\-]+|[,;:|'\s\-]+$/g, '')
    .trim();

  if (cleanIdentity) {
    // Check explicit separator between person/title and organization: " - ", " | ", or ", "
    const dashParts = cleanIdentity.split(/\s+[-|]\s+/).map((p) => p.trim()).filter(Boolean);
    if (dashParts.length >= 2) {
      // Find which segment looks like the company/organization (corporate suffix or longest non-title segment)
      const corpIdx = dashParts.findIndex((p) => CORP_SUFFIX_RE.test(p));
      if (corpIdx > 0) {
        buyerName = dashParts.slice(corpIdx).join(' - ').trim();
        const personRaw = dashParts
          .slice(0, corpIdx)
          .join(' ')
          .replace(JOB_TITLE_TOKEN_RE, ' ')
          .replace(/[,|()\-]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (personRaw.length >= 2 && /[A-Za-z]/.test(personRaw)) {
          buyerContactName = personRaw;
        }
      } else {
        // Check if left part contains a job title ("Aman Shah Asst-Manager - North Star")
        const leftHasTitle = JOB_TITLE_TOKEN_RE.test(dashParts[0]);
        JOB_TITLE_TOKEN_RE.lastIndex = 0;
        if (leftHasTitle) {
          buyerName = dashParts.slice(1).join(' - ').trim();
          const personRaw = dashParts[0]
            .replace(JOB_TITLE_TOKEN_RE, ' ')
            .replace(/[,|()\-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (personRaw.length >= 2) buyerContactName = personRaw;
        } else if (corpIdx === 0 && dashParts.length === 2) {
          buyerName = dashParts[0];
          const rightClean = dashParts[1].replace(JOB_TITLE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
          if (rightClean.length >= 2) buyerContactName = rightClean;
        } else {
          buyerName = cleanIdentity.replace(JOB_TITLE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    } else {
      // Comma-separated multiline/single-line signature ("Aman Shah, Asst Manager, North Star Pvt Ltd")
      const commaParts = cleanIdentity.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
      if (commaParts.length >= 2) {
        const corpIdx = commaParts.findIndex((p) => CORP_SUFFIX_RE.test(p));
        if (corpIdx > 0) {
          buyerName = commaParts[corpIdx];
          const personCandidates = commaParts
            .slice(0, corpIdx)
            .map((p) => p.replace(JOB_TITLE_TOKEN_RE, '').replace(/\s+/g, ' ').trim())
            .filter((p) => p.length >= 2);
          if (personCandidates.length > 0) buyerContactName = personCandidates[0];
          const afterCorp = commaParts.slice(corpIdx + 1).join(', ').trim();
          if (afterCorp && !buyerAddress && (ADDRESS_START_RE.test(afterCorp) || isAddressLikeLine(afterCorp))) {
            buyerAddress = afterCorp;
          }
        } else if (commaParts.length === 2 && !CORP_SUFFIX_RE.test(commaParts[0])) {
          // Could be "Acme Corp, ..." where second part was stripped or an unlabeled address
          if (isAddressLikeLine(commaParts[1])) {
            buyerName = commaParts[0];
            if (!buyerAddress) buyerAddress = commaParts[1];
          } else {
            buyerName = commaParts[0].replace(JOB_TITLE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
          }
        } else {
          buyerName = commaParts[0].replace(JOB_TITLE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
        }
      } else {
        // Single phrase (e.g. "Acme incorporation" or "Rishi Raj")
        const strippedTitle = cleanIdentity.replace(JOB_TITLE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
        buyerName = strippedTitle || cleanIdentity;
      }
    }
  }

  // Final guard: clean punctuation while preserving corporate abbreviation periods (Pvt. Ltd., Ltd., Inc., Corp., Co.)
  if (buyerName) {
    buyerName = buyerName
      .replace(PRONOUN_RE, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[,;:\s\-]+|[,;:\s]+$/g, '')
      .replace(/\s+(?:and|with|for)$/i, '')
      .trim();
    if (buyerName.endsWith('.') && !/\b(?:ltd|pvt|inc|corp|co|llp|llc|plc)\.$/i.test(buyerName)) {
      buyerName = buyerName.replace(/\.+$/, '').trim();
    }
    if (buyerName.length < 2 || /^\d+$/.test(buyerName)) buyerName = null;
  }
  if (buyerContactName) {
    buyerContactName = buyerContactName
      .replace(PRONOUN_RE, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[,;:\s\-]+|[,;:\s.]+$/g, '')
      .trim();
    if (
      buyerContactName.length < 2 ||
      (buyerName && buyerContactName.toLowerCase() === buyerName.toLowerCase())
    ) {
      buyerContactName = null;
    }
  }

  return {
    buyerName,
    buyerContactName,
    buyerPhone,
    buyerEmail,
    buyerAddress,
    buyerTaxId,
    buyerTaxIdPlaceholder,
    buyerAmbiguousNote,
  };
}

/**
 * Finds recipient / buyer / delivery-address spans BEFORE SKU scanning so
 * address tokens (`Tower-1`, `200 Feet`, `5th Floor`, `600117`, phone numbers)
 * NEVER enter item extraction, quantities, or catalog discovery queries.
 */
function findRecipientSpans(norm: string): Array<{
  start: number;
  end: number;
  content: string;
  isAddressOnly: boolean;
  addressKind?: 'billing' | 'delivery';
}> {
  const results: Array<{
    start: number;
    end: number;
    content: string;
    isAddressOnly: boolean;
    addressKind?: 'billing' | 'delivery';
  }> = [];

  // 1) Quoted recipient block: on/in the name of "...", for "...", client: "...", bill to "..."
  const quotedRe =
    /\b(?:(?:on|in|under|by)\s+(?:the\s+)?name\s+of|(?:buyer|customer|client|bill\s+to|billed\s+to|party)\s*(?:name)?\s*[:=-]?)\s*"([^"]{2,1200})"/gi;
  for (const m of norm.matchAll(quotedRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    results.push({ start, end, content: m[1], isAddressOnly: false });
  }

  // 2) Explicit billing AND delivery/shipping address clauses (captures BOTH independently in one message!):
  //    Protects abbreviations like "S.G. Highway", "Pvt. Ltd.", "No. 402" from premature period truncation!
  const billingAddrRe =
    /\b(?:their\s+|our\s+|the\s+)?billing\s+address\s*(?:is\s+|[:=-]\s*|\s+)(?!\s*(?:is|same|unchanged)\b)([^\n]+?)(?=(?:\s*(?:;\s*|\n|\s+-\s+(?=(?:customer|company|contact|billing|shipping|delivery|gstin|gst|tax|state|city|postal|pin|zip|country|phone|mobile|email|use\s+the)\b)|\.\s+(?=(?:They|We|He|She|Their|Our|Contact|Delivery|Shipping|Dispatch|GSTIN|State|Please|Give|Apply|Payment|Discount|Add|Quote|Create|Need|Note|Items?|Products?|Include|Use)\b)|\b(?:and\s+)?(?:delivery|shipping|dispatch)\s+(?:address|to|will|at)\b|\b(?:gstin|state\s+code|use\s+the\s+following)\b|\b(?:state|items?|products?)\s*:|\b(?:they|we|he|she|please|give|apply|payment|discount|items?|products?)\s+(?:need|want|require|give|apply|are|is)\b)|$))/gi;
  for (const m of norm.matchAll(billingAddrRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const content = m[1].trim().replace(/[,;\s\-]+$/, '');
    if (content.length >= 4) {
      results.push({ start, end, content, isAddressOnly: true, addressKind: 'billing' });
    }
  }

  const deliveryAddrRe =
    /\b(?:(?:and\s+)?(?:for\s+)?(?:delivery|shipping|dispatch)\s+(?:to|address\s*(?:(?:also|too|as\s+well)\s+)?(?:is\s+|[:=-]\s*|\s+)|will\s+be\s+(?:at|to)\s+)|deliver(?:y)?\s+(?:to|at)\s+|ship\s+to\s*[:=-]?\s*|address\s*[:=-]\s*)(?!\s*(?:is|same|unchanged|charges?|fees?|cost)\b)([^\n]+?)(?=(?:\s*(?:\.\s+(?:They|We|He|She|Also|Please|Add|Quote|Create|Need|Note|Items?|Include|Delivery|Shipping|Freight|Give|Apply|Payment)\b|;\s*(?:add|quote|also)\b|\b(?:and\s+(?:add|include|apply|charge)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:shipping|freight|delivery)|(?:shipping|freight|delivery)\s+charges?\s*[:=]?\s*(?:₹|rs\.?|inr|usd|\$)?\s*\d)|$)))/gi;
  for (const m of norm.matchAll(deliveryAddrRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const content = m[1]
      .trim()
      .replace(/^(?:also|too|as\s+well|here|below|is|to|as|[:=-])\s+/i, '')
      .replace(/[,;\s]+$/, '');
    if (
      content.length >= 4 &&
      !/^(?:also|too|here|below|this|that|same|unchanged|charges?|fees?|cost|amount|included|free|waived)$/i.test(
        content,
      ) &&
      !/^\d+(?:\.\d+)?$/.test(content)
    ) {
      results.push({ start, end, content, isAddressOnly: true, addressKind: 'delivery' });
    }
  }

  // 2a) Double-preposition quotation recipient (case-insensitive buyer name!):
  //     - "Make a quotation for sunrise Traders for 10 Rose Gold Infrared Sensor Faucets and 5 Stainless Steel Manual Soap Dispensers."
  //     - "Prepare a quote for Acme Corp of 5 hand dryers"
  //     - "Create quotation to Mehta Builders for 10 sensor taps"
  //     - "Quotation for Sunrise Traders: 10 hand dryers and 5 soap dispensers"
  //     Masks ONLY the recipient span ("for sunrise Traders") so the item list ("for 10 Rose Gold ...") remains intact!
  const quoteDoublePrepBuyerRe =
    /\b(?:quot(?:e|ation)|qout(?:e|ation)|quation|qutation|qutaion|estimate|proforma)\s+(?:for|to)\s+([A-Za-z][A-Za-z0-9&.'\- ]{1,80}?)(?=\s+(?:for|of)\s+(?:\d+(?:,\d+)*(?:\.\d+)?\s+[A-Za-z]|[A-Z]{2,8}\d{2,}|(?:a|an|the|some)?\s*[A-Za-z]{3,})|\s*[:—–-]\s*(?:\d+(?:,\d+)*(?:\.\d+)?\s+[A-Za-z]|[A-Z]{2,8}\d{2,}))/gi;
  for (const m of norm.matchAll(quoteDoublePrepBuyerRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const candidateName = m[1].trim().replace(/[,;\s]+$/, '');
    if (
      !candidateName ||
      candidateName.length < 2 ||
      /^\d/.test(candidateName) ||
      /^[A-Z]{2,8}\d{2,}/.test(candidateName) ||
      /^(?:me|us|this|that|these|them|my|our|the|a|an|only|just|all|delivery|shipping|quote|quotation|products?|services?|items?)$/i.test(
        candidateName,
      ) ||
      /\b(?:hand\s+dryers?|soap\s+dispensers?|faucets?|taps?|basins?|waste\s+bins?|dustbins?|air\s+curtains?|grab\s+bars?|paper\s+dispensers?|qty|quantity|pcs|pieces?|units?)\b/i.test(
        candidateName,
      )
    ) {
      continue;
    }
    const prepIdx = /\s+(?:for|to)\s+/i.exec(m[0])?.index ?? -1;
    const spanStart = prepIdx >= 0 ? start + prepIdx + 1 : start;
    results.push({ start: spanStart, end, content: candidateName, isAddressOnly: false });
  }

  // 2b) Natural quotation-opener buyer clause:
  //     - "Create a quote for Sunrise Hospitality Pvt. Ltd. Contact person: Amit Shah. Billing address: ..."
  //     - "Please prepare a quotation for Royal Infrastructure & Interiors Pvt. Ltd. They are based in Pune."
  //     - "Hi, I need a quotation for Sunrise Hospitality in Bengaluru. They need ..."
  const quoteOpenerBuyerRe =
    /\b(?:quot(?:e|ation)|qout(?:e|ation)|quation|qutation|qutaion|estimate|proforma)\s+for\s+([A-Za-z][A-Za-z0-9&.'\- ]{1,110}?)(?:\s+(?:based\s+in|in|at|from)\s+[A-Za-z][A-Za-z\- ]{2,40})?(?=(?:\s*(?:\.\s*(?:They|We|He|She|It|Their|Our|Contact|Attn|Attention|Phone|Mobile|Email|GST|GSTIN|Tax|Billing|Delivery|Shipping|Address|Please|Items?|Products?|Services?|Here|Below|$)|;\s*|\n|$)))/gi;
  for (const m of norm.matchAll(quoteOpenerBuyerRe)) {
    const start = m.index ?? 0;
    let end = start + m[0].length;
    if (norm[end] === '.') end += 1;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const candidateName = m[1].trim().replace(/[,;\s]+$/, '');
    if (
      !candidateName ||
      candidateName.length < 3 ||
      /^\d/.test(candidateName) ||
      /^[A-Z]{2,8}\d{2,}/.test(candidateName) ||
      /^(?:me|us|this|that|these|them|my|our|the|a|an|delivery|shipping|quote|quotation|products?|services?|items?)$/i.test(
        candidateName,
      ) ||
      /\b(?:hand\s+dryers?|soap\s+dispensers?|faucets?|taps?|basins?|waste\s+bins?|dustbins?|air\s+curtains?|qty|quantity|pcs|pieces?|units?)\b/i.test(
        candidateName,
      )
    ) {
      continue;
    }
    const afterFull = norm.slice(end);
    const hasNarrativeFollowup =
      /^\s*(?:They|We|Their|Our|Contact|Attn|Attention|Phone|Mobile|Email|GST|GSTIN|Tax|Billing|Delivery|Shipping|Items?|Products?)\b/i.test(
        afterFull,
      ) ||
      /\s+(?:based\s+in|in|at|from)\s+[A-Za-z]/i.test(m[0]) ||
      CORP_SUFFIX_RE.test(candidateName);
    if (hasNarrativeFollowup) {
      // Mask only from "for <Buyer>..." onward so the "quotation" keyword stays visible for intent detection
      const forIdx = m[0].toLowerCase().indexOf('for ');
      const spanStart = forIdx >= 0 ? start + forIdx : start;
      const finalName =
        norm[end - 1] === '.' && /\b(?:ltd|pvt|inc|corp|co|llp|llc|plc)$/i.test(candidateName)
          ? `${candidateName}.`
          : candidateName;
      results.push({ start: spanStart, end, content: finalName, isAddressOnly: false });
    }
  }

  // 2c) Standalone buyer-location prose sentence ("They are based in Pune." / "Located in Bengaluru.")
  const locationBioRe =
    /(?:^|[.\n;]\s*)(?:they\s+are\s+based\s+in|we\s+are\s+based\s+in|based\s+in|located\s+in)\s+[A-Z][A-Za-z0-9,\- ]{2,50}\.?/gi;
  for (const m of norm.matchAll(locationBioRe)) {
    const leadSep = /^[.\n;]\s*/.exec(m[0])?.[0].length ?? 0;
    const start = (m.index ?? 0) + leadSep;
    const end = (m.index ?? 0) + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    results.push({ start, end, content: '', isAddressOnly: true, addressKind: 'billing' });
  }

  // 3) Unquoted "on/in the name of ...", labeled "Client: ... / Buyer: ...",
  //    AND natural English/Hinglish copula forms:
  //      - "client name is rishi and his number is 9800001234"
  //      - "client ka name Rishi hai" / "client ka naam Rishi hai aur phone ..."
  //      - "buyer name is Acme Corp"
  //    Also captures subsequent non-SKU contact/address lines in multi-line pasted signatures.
  const recipientStopLookahead =
    '(?:\\s*(?:$|\\n|\\.|\\b(?:and|aur)\\s+(?:his|her|their|uska|unki|client\'?s?|buyer\'?s?|customer\'?s?)?\\s*(?:phone|mobile|mob\\.?|contact|whatsapp|tel\\.?|ph\\.?|number|no\\.?|e-?mail|email|address|gstin|tax\\s*id)\\b|,?\\s*(?:his|her|their|client\'?s?|buyer\'?s?|customer\'?s?)?\\s*(?:phone|mobile|mob\\.?|contact|whatsapp|tel\\.?|ph\\.?|e-?mail|email|gstin|tax\\s*id)\\s*(?:no\\.?|number|is|hai|:|=|-)|\\b(?:hai|h)\\b(?=[\\s,.;!?]|$)|\\b(?:and\\s+(?:add|include|apply|charge|put|give|set)\\s+(?:₹|rs\\.?|inr|usd|\\$)?\\s*\\d|\\b(?:add|plus)\\s+(?:₹|rs\\.?|inr|usd|\\$)?\\s*\\d[\\d,]*(?:\\.\\d+)?\\s*(?:shipping|freight|delivery)|shipping\\s+charges?|freight\\s+charges?|delivery\\s+charges?|(?:and\\s+)?(?:also\\s+)?(?:add|quote|order)\\s+(?:\\d+\\s+)?[A-Z]{2,}\\d|items?\\s*:|products?\\s*:)))';

  const unquotedCopulaRe = new RegExp(
    `\\b(?:buyer|customer|client|party)(?:\\s+(?:ka|ki)\\s+(?:name|naam)|\\s+name|\\s+naam)?\\s+(?:is|=)\\s+([^\\n,;.]{2,160}?)(?=${recipientStopLookahead})|\\b(?:buyer|customer|client|party)\\s+(?:ka|ki)\\s+(?:name|naam)\\s+([^\\n,;.]{2,160}?)(?=${recipientStopLookahead})`,
    'gi',
  );
  for (const m of norm.matchAll(unquotedCopulaRe)) {
    const rawCandidate = (m[1] ?? m[2] ?? '').trim();
    if (!rawCandidate) continue;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const cleaned = rawCandidate
      .replace(/\s+(?:hai|h|ji)$/i, '')
      .replace(/\s+(?:and|aur)$/i, '')
      .trim();
    if (
      cleaned.length >= 2 &&
      !/^[A-Z]{2,8}\d{2,}/i.test(cleaned) &&
      !/^(?:my|our|the|a|an|this|that|required|missing|unknown|needed|pending)$/i.test(cleaned)
    ) {
      results.push({ start, end, content: cleaned, isAddressOnly: false });
    }
  }

  const unquotedIntroRe =
    /\b(?:(?:on|in|under|by)\s+(?:the\s+)?name\s+of|(?:buyer|customer|client|bill\s+to|billed\s+to|party)\s*(?:name)?\s*[:=-])\s*([^\n]+?)(?=(?:\s*(?:$|\n|\b(?:and|aur)\s+(?:his|her|their|client'?s?|buyer'?s?)?\s*(?:phone|mobile|mob\.?|contact|whatsapp|tel\.?|number|no\.?|email|e-?mail|address|gstin|tax\s*id)\b|\b(?:and\s+(?:add|include|apply|charge|put|give|set)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d|\b(?:add|plus)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:shipping|freight|delivery)|shipping\s+charges?|freight\s+charges?|delivery\s+charges?|(?:and\s+)?(?:also\s+)?(?:add|quote|order)\s+(?:\d+\s+)?[A-Z]{2,}\d|items?\s*:|products?\s*:))))/gi;
  for (const m of norm.matchAll(unquotedIntroRe)) {
    const start = m.index ?? 0;
    let end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    let content = m[1].trim();
    // Greedily append subsequent lines that clearly belong to the pasted signature (address/phone/email/GSTIN/company)
    while (end < norm.length && norm[end] === '\n') {
      const nextNl = norm.indexOf('\n', end + 1);
      const lineEnd = nextNl === -1 ? norm.length : nextNl;
      const nextLine = norm.slice(end + 1, lineEnd).trim();
      if (!nextLine) break;
      // Stop if the next line looks like an item/SKU/shipping command
      if (
        /\b(?:qty|quantity|qnty|shipping\s+charges?|freight\s+charges?|delivery\s+charges?|items?\s*:|products?\s*:)\b/i.test(
          nextLine,
        ) ||
        /^[A-Z]{2,8}\d{2,}/.test(nextLine)
      ) {
        break;
      }
      if (
        isAddressLikeLine(nextLine) ||
        /\b(?:phone|mobile|mob\.?|contact|whatsapp|tel\.?|email|e-?mail|gstin|tax\s*id|address|india|usa|uk|uae)\b/i.test(
          nextLine,
        ) ||
        /@/.test(nextLine) ||
        /\+\d[\d\s\-().]{6,}/.test(nextLine) ||
        CORP_SUFFIX_RE.test(nextLine) ||
        JOB_TITLE_TOKEN_RE.test(nextLine)
      ) {
        JOB_TITLE_TOKEN_RE.lastIndex = 0;
        content = `${content}\n${nextLine}`;
        end = lineEnd;
      } else {
        break;
      }
    }
    if (content.length >= 2 && !/^[A-Z]{2,8}\d{2,}/i.test(content)) {
      results.push({ start, end, content, isAddressOnly: false });
    }
  }

  // 3b) Unquoted "for <BuyerName> <UnlabeledAddress>" (supports BOTH legal names with or without corporate suffixes
  //     AND space-separated door/plot numbers like "for ACE DESIGNERS LIMITED No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai - 600098, Tamil Nadu, India"
  //     or "for KKK Infrastructure No.176, 1st Floor, 6th street, Assisi nagar, Madhavaram, Chennai, Tamil Nadu - 600060")
  const forBuyerWithAddrRe =
    /\bfor\s+([A-Z][A-Za-z0-9&.'\- ]{1,80}?)(?:,\s*|\s+)((?:no\.?\s*\d+(?:\s*[a-z](?:\/\d+)?)?(?:\s*[,/-]|\s+)|plot\s*(?:no\.?)?\s*\d|door\s*(?:no\.?)?\s*\d|flat\s*(?:no\.?)?\s*\d|office\s*(?:no\.?)?\s*\d|shop\s*(?:no\.?)?\s*\d|suite\s*(?:no\.?)?\s*\d|building\s*(?:no\.?)?\s*\d|sector\s*-?\s*\d|\d+(?:st|nd|rd|th)\s+floor|ground\s+floor|tower[\s-]*[a-z0-9]|block[\s-]*[a-z0-9]|phase[\s-]*[a-z0-9]|tech\s+park|it\s+park|industrial\s+(?:area|estate|park)|attn\s*[:.])[^\n]+?)(?=(?:\s*(?:\.\s+(?:They|We|He|She|Also|Please|Add|Quote|Create|Need|Note|Items?|Include|Delivery|Shipping|Freight|Give|Apply|Payment)\b|;\s*(?:add|quote|also)\b|\b(?:and\s+(?:add|include|apply|charge)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:shipping|freight|delivery)|(?:shipping|freight|delivery)\s+charges?\s*[:=]?\s*(?:₹|rs\.?|inr|usd|\$)?\s*\d)|$)))/gi;
  for (const m of norm.matchAll(forBuyerWithAddrRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const candidateName = m[1].trim().replace(/[,;\-]+$/, '').trim();
    const candidateAddr = m[2].trim();
    if (
      !candidateName ||
      candidateName.length < 2 ||
      /^\d/.test(candidateName) ||
      /^(?:me|us|this|that|these|them|my|our|the|a|an|delivery|shipping|dispatch|quote|quotation)$/i.test(candidateName) ||
      /\b(?:qty|quantity|units?|pcs|pieces?|shipping|freight|delivery\s+to)\b/i.test(candidateName)
    ) {
      continue;
    }
    if (isAddressLikeLine(candidateAddr) || /,\s*[^,\n]+-\s*\d{5,6}\b/.test(candidateAddr) || (candidateAddr.match(/,/g) ?? []).length >= 2) {
      results.push({
        start,
        end,
        content: `${candidateName}\nAddress: ${candidateAddr}`,
        isAddressOnly: false,
      });
    }
  }

  // 3c) Unquoted "for <Company With Corporate Suffix> <Comma-Separated Address>" (even without "No." / "Plot" prefix,
  //     e.g. "for ACE DESIGNERS LIMITED, North Phase, SIDCO Industrial Estate, Ambattur, Chennai - 600098, Tamil Nadu, India"
  //     or "for Acme Technologies Pvt. Ltd. 24 MG Road, Bengaluru, Karnataka 560001")
  const forCorpWithTailAddrRe =
    /\bfor\s+([A-Z][A-Za-z0-9&.'\- ]{1,70}?\b(?:private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llp|inc\.?|incorporation|incorporated|corporation|corp\.?|llc|plc|gmbh|enterprises?|industries|solutions|technologies|traders|hospitality|infra(?:structure)?|interiors?))\s*[,:\s]\s*([^\n]{12,320}?)(?=(?:\s*(?:\.\s+(?:They|We|He|She|Also|Please|Add|Quote|Create|Need|Note|Items?|Include|Delivery|Shipping|Freight|Give|Apply|Payment)\b|;\s*(?:add|quote|also)\b|\b(?:and\s+(?:add|include|apply|charge)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:shipping|freight|delivery)|(?:shipping|freight|delivery)\s+charges?\s*[:=]?\s*(?:₹|rs\.?|inr|usd|\$)?\s*\d)|$)))/gi;
  for (const m of norm.matchAll(forCorpWithTailAddrRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const candidateName = m[1].trim().replace(/[,;\-]+$/, '').trim();
    const candidateAddr = m[2].trim();
    if (
      !candidateName ||
      /^\d/.test(candidateName) ||
      /\b(?:qty|quantity|units?|pcs|pieces?)\b/i.test(candidateName)
    ) {
      continue;
    }
    if (
      (isAddressLikeLine(candidateAddr) || /-\s*\d{5,6}\b/.test(candidateAddr)) &&
      !/\b\d+\s*(?:qty|quantity|units?|pcs|pieces?|sets?)\b/i.test(candidateAddr)
    ) {
      results.push({
        start,
        end,
        content: `${candidateName}\nAddress: ${candidateAddr}`,
        isAddressOnly: false,
      });
    }
  }

  // 4) Unquoted "for <Buyer>, phone ..." at the tail of a quote/discovery message
  //    e.g., "Quote 10 air curtains, 2 metre models for Acme Corp, phone +91 9876543210, email buyer@acme.example"
  //    Each comma-delimited contact field stops at the next comma so trailing ", shipping 500" stays in the freight span!
  const tailForBuyerRe =
    /\bfor\s+([A-Z][A-Za-z0-9&.'\- ]{1,90}?)(?=\s*(?:,\s*(?:phone|mobile|mob\.?|contact|tel\.?|email|e-?mail|address|gstin|tax\s*id|\+\d)|$|\b(?:and\s+(?:add|include|apply|charge)\s+(?:₹|rs\.?|inr|usd|\$)?\s*\d|\bshipping\b|\bfreight\b)))((?:\s*[,;\s]\s*(?:(?:phone|mobile|mob\.?|contact|tel\.?|email|e-?mail|address|gstin|tax\s*id)\s*[:=-]?\s*[^,\n;]+|\+\d[\d\s\-().]{6,18}\d))*)/gi;
  for (const m of norm.matchAll(tailForBuyerRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    const candidateName = m[1].trim();
    const extraTail = (m[2] ?? '').trim();
    const prefixBeforeFor = norm.slice(Math.max(0, start - 32), start).trim().toLowerCase();
    // Do NOT treat functional product-purpose clauses ("product for cleaning shoe soles at hotel entrances",
    // "suitable for a commercial washroom", "system for guest rooms") or delivery/quantity tails as a buyer name!
    const precededByFunctionalAnchor =
      /\b(?:product|products|item|items|equipment|device|devices|machine|machines|system|systems|solution|solutions|model|models|suitable|ideal|used|designed|built|made|meant)\s*$/i.test(
        prefixBeforeFor,
      );
    const looksLikeFunctionalPurposePhrase =
      /^[a-z]+ing\b/.test(candidateName) ||
      /\b(?:and\s+quote|quote\s+\d|units?|pcs?|pieces?|nos?|entrances?|washrooms?|bathrooms?|corridors?|lobbies?|rooms?|cleaning|drying|carrying|holding|improving|storing|monitoring|accessing)\b/i.test(
        candidateName,
      );
    if (
      precededByFunctionalAnchor ||
      looksLikeFunctionalPurposePhrase ||
      /^(?:me|us|this|that|these|them|my|our|the|a|an|delivery|shipping|quote|quotation|installation|service|models?|units?|pcs?|pieces?|hours?|days?)$/i.test(
        candidateName,
      ) ||
      /^\d/.test(candidateName) ||
      /\b(?:air\s+curtains?|hand\s+dryers?|models?|metre|meter|cable|hours?|days?|qty|quantity)\b/i.test(candidateName)
    ) {
      continue;
    }
    // Only claim unquoted "for <Name>" when followed by contact details OR corporate suffix on a clean entity name
    const hasContactOrCorp = Boolean(extraTail) || CORP_SUFFIX_RE.test(candidateName);
    if (hasContactOrCorp) {
      const content = `${candidateName}${extraTail}`.trim();
      results.push({ start, end, content, isAddressOnly: false });
    }
  }

  // 5) Hindi "<Buyer> ke naam par/pe" — bind strictly to the name immediately preceding "ke naam par/pe"
  const hindiBuyerRe =
    /(?:^|[\s,.;:!?]|[\u0900-\u097F]\s+)([A-Za-z][A-Za-z0-9&.'\-]{1,40}(?:\s+[A-Za-z][A-Za-z0-9&.'\-]{1,30}){0,5})\s+ke\s+naam\s+(?:par|pe|se)\b/gi;
  for (const m of norm.matchAll(hindiBuyerRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (results.some((r) => start < r.end && end > r.start)) continue;
    let candidate = m[1].trim();
    // Strip any leading Hinglish/English command words that precede the buyer name
    candidate = candidate
      .replace(
        /^(?:.*?\b(?:bana\s+ke\s+do|bana\s+do|banado|banao|bana\s+dijiye|kar\s+do|kardo|quote|quotation|quation|qutation|qoutation|qty|quantity|units?|pcs|pieces?|do|de|karo|for|of|ka|ki)\s+)+/i,
        '',
      )
      .trim();
    if (candidate.length >= 2 && !/\b(?:qty|quantity|quote|quotation)\b/i.test(candidate) && !/^[A-Z]{2,8}\d{2,}/i.test(candidate)) {
      results.push({ start, end, content: candidate, isAddressOnly: false });
    }
  }

  return results.sort((a, b) => a.start - b.start);
}

function extractShippingSpan(
  norm: string,
  claimed: RoleSpan[],
): { amount: string; start: number; end: number } | null {
  const afterKwRe =
    /\b(?:shipping|freight|delivery|transport(?:ation)?|courier)\s*(?:charges?|fees?|cost)?\s*(?:to|of|is|:|=|@)?\s*(?:₹|rs\.?|inr|usd|\$|€|£)?\s*(\d[\d,]*(?:\.\d+)?)\b/gi;
  for (const m of norm.matchAll(afterKwRe)) {
    if (!m[1]) continue;
    const matchStart = m.index ?? 0;
    const matchEnd = matchStart + m[0].length;
    const numOffset = matchStart + m[0].lastIndexOf(m[1]);
    const numEnd = numOffset + m[1].length;
    if (overlapsAny(claimed, numOffset, numEnd)) continue;
    // Skip "delivery in 5 days" / "delivery to Tower-1, 200 Feet Road"
    const afterNum = norm.slice(numEnd, numEnd + 16);
    if (/^\s*(?:days?|working\s+days?|business\s+days?|weeks?|hours?|feet|ft|road|floor|rd)\b/i.test(afterNum)) {
      continue;
    }
    return { amount: m[1].replace(/,/g, ''), start: matchStart, end: matchEnd };
  }

  const beforeKwRe =
    /(?:^|[\s(]|\b(?:add|plus|with|and|charge)\s+)(?:₹|rs\.?|inr|usd|\$|€|£)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:\/-)?\s*(?:shipping|freight|delivery|transport(?:ation)?|courier)\s*(?:charges?|fees?|cost)?\b/gi;
  for (const m of norm.matchAll(beforeKwRe)) {
    if (!m[1]) continue;
    const matchStart = m.index ?? 0;
    const matchEnd = matchStart + m[0].length;
    const numOffset = matchStart + m[0].indexOf(m[1]);
    const numEnd = numOffset + m[1].length;
    if (overlapsAny(claimed, numOffset, numEnd)) continue;
    const beforeNum = norm.slice(Math.max(0, numOffset - 18), numOffset);
    if (
      /\b(?:qty|quantity|qnty|nos?\.?|pcs?|pieces?|units?|phone|mobile|mob\.?|contact|tel\.?)\s*[:=-]?\s*$/i.test(
        beforeNum,
      )
    ) {
      continue;
    }
    if (m[1].replace(/\D/g, '').length >= 10 && !/[₹$]|\brs\.?|\binr|\busd/i.test(m[0])) {
      continue;
    }
    return { amount: m[1].replace(/,/g, ''), start: matchStart, end: matchEnd };
  }

  return null;
}

function parseNumToken(raw: string): string | null {
  const low = raw.trim().toLowerCase();
  if (!low) return null;
  if (/^\d/.test(low)) return parseIndianNumberExpression(low);
  return NUMBER_WORDS[low] ?? null;
}

/** Checks whether a number inside a clause is preceded by a currency symbol (unit price, NOT qty) or MOQ/delivery-day marker. */
function isNonQuantityContext(slice: string, matchStart: number, matchText: string, unitRaw?: string | null): boolean {
  const before = slice.slice(Math.max(0, matchStart - 16), matchStart);
  const after = slice.slice(matchStart + matchText.length, matchStart + matchText.length + 28);

  // Currency price ("at ₹500 each", "Rs. 500", "INR 500", "$50") — word-bounded so "hours"/"hrs"/"meters" NEVER match "rs"!
  if (/(?:₹|\brs\.?|\binr\b|\busd\b|\$|€|£|@)\s*$/i.test(before)) return true;
  if (/(?:₹|\brs\.?\s*\d|\binr\s*\d|\busd\s*\d|\$|€|£)/i.test(matchText)) return true;
  // Percentage ("5% discount", "18% gst")
  if (/^\s*%/.test(after)) return true;
  // MOQ / min order ("MOQ 50", "min order 10")
  if (/\b(?:moq|min(?:imum)?\s+order(?:\s+qty)?)\s*[:=-]?\s*$/i.test(before)) return true;
  // Delivery duration ("delivery in 5 days", "within 7 days")
  if (unitRaw && /^(?:days?|months?)$/i.test(unitRaw) && /\b(?:delivery|dispatch|within|lead\s+time|valid(?:ity)?|net)\s*(?:in|of)?\s*$/i.test(before)) {
    return true;
  }
  // Model dimension ("2 metre models", "1.2 m wide", "200 feet radial road")
  if (
    unitRaw &&
    /^(?:mtrs?|meters?|metres?|m|ft|feet)$/i.test(unitRaw) &&
    /^\s*(?:models?|variants?|air\s+curtains?|hand\s+dryers?|wide|width|high|height|opening|door|radial|road|rd)\b/i.test(
      after,
    )
  ) {
    return true;
  }
  // Combined total across multiple SKUs ("total 20 units", "20 units total", "altogether 20")
  if (/\b(?:total|combined|altogether|in\s+total|milakar|kul)\s*$/i.test(before)) return true;
  if (/^\s*(?:in\s+total|total|combined|altogether|milakar)\b/i.test(after)) return true;

  return false;
}

/**
 * Extracts SKU tokens and binds explicit + scoped distributive quantities strictly
 * within eligible item clauses (never scanning recipient/address spans!).
 */
function extractScopedLinesFromEligibleSpans(
  norm: string,
  eligibleSpans: Array<{ start: number; end: number; text: string }>,
  docRefs: Set<string>,
  claimedNonItem: RoleSpan[],
): { lines: ScopedLineToken[]; combinedTotals: CombinedTotalAllocation[] } {
  const allLines: ScopedLineToken[] = [];
  const combinedTotals: CombinedTotalAllocation[] = [];

  for (const span of eligibleSpans) {
    // Split eligible span into independent clauses by newline or semicolon (preserving offsets!)
    let cursor = 0;
    const rawSpan = span.text;
    const clauseRanges: Array<{ relStart: number; relEnd: number }> = [];
    for (let i = 0; i <= rawSpan.length; i += 1) {
      const ch = rawSpan[i];
      if (i === rawSpan.length || ch === '\n' || ch === ';') {
        if (i > cursor) clauseRanges.push({ relStart: cursor, relEnd: i });
        cursor = i + 1;
      }
    }

    for (const cr of clauseRanges) {
      const clauseText = rawSpan.slice(cr.relStart, cr.relEnd);
      const clauseBaseOffset = span.start + cr.relStart;
      if (!clauseText.trim()) continue;

      // 1) Find all SKU matches inside this clause
      const skuMatches: Array<{ sku: string; relStart: number; relEnd: number }> = [];
      for (const m of clauseText.matchAll(COMMERCIAL_SKU_TOKEN_RE)) {
        const token = m[0].trim();
        const low = token.toLowerCase();
        const relStart = m.index ?? 0;
        const absStart = clauseBaseOffset + relStart;
        const absEnd = absStart + m[0].length;
        if (overlapsAny(claimedNonItem, absStart, absEnd)) continue;
        if (/^\d{4}-\d{2}-\d{2}$/.test(token)) continue;
        if (/^(?:po|inv|ord|qt|qtn|ref)-/i.test(token)) continue;
        if (INDIAN_GSTIN_RE.test(token)) continue;
        if (isPlaceholderTaxIdValue(token)) continue;
        // Skip Indian bank IFSC codes (e.g. HDFC0001234, SBIN0004321), PAN numbers (ABCDE1234F), and CIN numbers
        if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(token) || /^[A-Z]{5}\d{4}[A-Z]$/i.test(token)) continue;
        // Skip ordinary hyphenated words with zero digits unless all-caps acronym code
        if (!/\d/.test(token) && !/^[A-Z]{2,}(?:[-_/][A-Z]{2,})+$/.test(token)) continue;
        // Skip numbers with hyphenated units like 10-10 (Hinglish distributive), 2-metre, 5-star, 50-50
        if (/^\d+[-/]\d+$/.test(token)) continue;
        if (/^\d+-(?:mm|cm|m|ft|inch|in|kg|kw|w|v|hr|hrs|day|days|metre|meter|star)$/i.test(token)) continue;
        // Skip street/door/plot/block designators like "A/2", "B/14", "No. 1 A/2", "Plot B-12"
        if (/^[A-Za-z]\/\d{1,4}[A-Za-z]?$/.test(token)) continue;
        const beforeTok = clauseText.slice(Math.max(0, relStart - 22), relStart);
        if (
          /\b(?:no\.?\s*\d*|plot\s*(?:no\.?)?|door\s*(?:no\.?)?|flat\s*(?:no\.?)?|block|phase|sector|tower|wing|floor|suite|room|shop|road|street|ifsc|swift|a\/c|account\s*(?:no\.?)?|pan|cin|tan|gstin|vat)\s*[:#-]?\s*$/i.test(
            beforeTok,
          )
        ) {
          continue;
        }
        if (docRefs.has(low)) continue;
        if (/^\d+$/.test(token)) {
          const before = clauseText.slice(Math.max(0, relStart - 18), relStart);
          if (/(?:qty|quantity|qnty|nos?\.?|₹|rs\.?|inr|usd|\$|€|£)\s*[:=-]?\s*$/i.test(before)) continue;
        }
        skuMatches.push({ sku: token, relStart, relEnd: relStart + m[0].length });
      }

      if (skuMatches.length === 0) continue;

      // 2) Detect combined-total phrases across 2+ SKUs in this clause ("AX-10 and BX-20 total 20 units")
      const clauseLines: ScopedLineToken[] = [];
      if (skuMatches.length >= 2) {
        const combinedRe = new RegExp(
          `\\b(?:(?:in\\s+)?total|combined|altogether|kul|milakar)\\s*(?:of\\s*)?(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})?\\b|\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})?\\s+(?:in\\s+total|total|combined|altogether)\\b`,
          'i',
        );
        const tailAfterLastSku = clauseText.slice(skuMatches[skuMatches.length - 1].relEnd);
        const cm = combinedRe.exec(tailAfterLastSku);
        if (cm && !/(?:₹|rs\.?|inr|usd|\$)/i.test(cm[0])) {
          const totalVal = parseNumToken(cm[1] ?? cm[3] ?? '');
          const totalUnit = (cm[2] ?? cm[4] ?? null)?.toLowerCase() ?? null;
          if (totalVal) {
            combinedTotals.push({
              total: totalVal,
              unit: totalUnit,
              skus: skuMatches.map((s) => s.sku),
              rawText: clauseText.trim(),
            });
          }
        }
      }

      // 3) Check distributive PREFIX before a coordinated SKU list: "10 each of AX-10 and BX-20", "each 10 pcs of A, B"
      let prefixShared: { qty: string; unit: string | null } | null = null;
      const beforeFirstSku = clauseText.slice(0, skuMatches[0].relStart);
      const prefixDistRe = new RegExp(
        `(?:\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities)?\\s+each|\\beach\\s+(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities)?)\\s+(?:of|for)\\s*$`,
        'i',
      );
      const pm = prefixDistRe.exec(beforeFirstSku);
      if (pm && !isNonQuantityContext(beforeFirstSku, pm.index, pm[0], pm[2] ?? pm[4] ?? null)) {
        const val = parseNumToken(pm[1] ?? pm[3] ?? '');
        const rawU = (pm[2] ?? pm[4] ?? '').toLowerCase();
        if (val && new Decimal(val).greaterThan(0)) {
          prefixShared = {
            qty: val,
            unit: rawU && UNIT_TOKEN_RE.test(rawU) ? rawU : null,
          };
        }
      }

      // 4) Pass 1: Bind explicit per-SKU quantities (excluding distributive suffixes and non-quantity contexts)
      const DIST_MARKER_RE =
        /\b(?:each|apiece|per\s+item|per\s+sku|sabki|sabke|sab\s+ki|har\s+ek|pratyek|dono|teeno)\b|\b\d+\s*-\s*\d+\b/i;

      let consumedUpTo = 0;
      const explicitFlags: boolean[] = [];

      for (let i = 0; i < skuMatches.length; i += 1) {
        const cur = skuMatches[i];
        const prevEnd = Math.max(consumedUpTo, i === 0 ? 0 : skuMatches[i - 1].relEnd);
        const nextStart = i + 1 < skuMatches.length ? skuMatches[i + 1].relStart : clauseText.length;

        const rightSlice = clauseText.slice(cur.relEnd, nextStart);
        let leftSlice = clauseText.slice(prevEnd, cur.relStart);
        const lastSep = Math.max(leftSlice.lastIndexOf(','), leftSlice.lastIndexOf(';'));
        if (lastSep !== -1) leftSlice = leftSlice.slice(lastSep + 1);

        let quantity: string | null = null;
        let unit: string | null = null;
        let rightClaimedEnd = cur.relEnd;

        // If the right slice starts with a distributive suffix (e.g. "each 10 quantities", "10 each", "sabki 4-4 qty")
        // AND there are >= 2 SKUs in the clause, defer to Pass 2 (scoped distributive binder)!
        const isRightDistributive = skuMatches.length >= 2 && DIST_MARKER_RE.test(rightSlice);

        if (!isRightDistributive) {
          // Priority: explicit qty/quantity labels & explicit unit counts ("200 units", "10 pcs") BEFORE plural "nos.".
          // Singular "No." (e.g. street/door "No.176", "No.501") is NEVER treated as an order quantity!
          const rightPatterns: RegExp[] = [
            /(?:^|[\s—–\-:|,("'])(?:qty|quantity|quantities|qnty)\s*[:=-]?\s*(\d+(?:,\d+)*(?:\.\d+)?|[a-z]+)\s*([a-zA-Z.]+)?/i,
            /\b(\d+(?:,\d+)*(?:\.\d+)?|[a-z]+)\s*(?:qty|quantity|quantities|qnty|नग)(?=\b|[\s,;.)]|$)/i,
            new RegExp(`\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)\\s*(${UNIT_INLINE_SRC})\\b`, 'i'),
            /^\s*(?:[—–\-:=|]\s*|[x×]\s*)(\d+(?:,\d+)*(?:\.\d+)?)\s*([a-zA-Z.]+)?/i,
            /(?:^|[\s,(])[x×]\s*(\d+(?:,\d+)*(?:\.\d+)?)\b/i,
            /\(\s*(?:qty\s*[:=]?\s*)?(\d+(?:,\d+)*(?:\.\d+)?)\s*([a-zA-Z.]+)?\s*\)/i,
            /(?:^|[\s—–\-:|,("'])nos\.?\s*[:=-]?\s*(\d+(?:,\d+)*(?:\.\d+)?)\b/i,
          ];

          for (const re of rightPatterns) {
            const m = re.exec(rightSlice);
            if (!m?.[1]) continue;
            const mUnit = m[2] && UNIT_TOKEN_RE.test(m[2]) ? m[2].toLowerCase() : null;
            if (isNonQuantityContext(rightSlice, m.index ?? 0, m[0], mUnit)) continue;
            const parsed = parseNumToken(m[1]);
            if (parsed && new Decimal(parsed).greaterThanOrEqualTo(0)) {
              quantity = parsed;
              unit = mUnit;
              rightClaimedEnd = cur.relEnd + (m.index ?? 0) + m[0].length;
              break;
            }
          }
        }

        // Left-side explicit quantity ("10 AC-2000", "2.5 hours of SVC-INST-01", "Qty 5: DQMG0019")
        // Do NOT steal from a distributive prefix handled above!
        if (quantity === null && !(i === 0 && prefixShared)) {
          const leftPatterns: RegExp[] = [
            /(?:qty|quantity|quantities)\s*[:=]?\s*(\d+(?:,\d+)*(?:\.\d+)?|[a-z]+)\s*([a-zA-Z.]+)?\s*(?:of|x|×|:|-)?\s*$/i,
            new RegExp(`\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})?\\s*(?:x|×|of)\\s*$`, 'i'),
            new RegExp(`\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})\\s+$`, 'i'),
            /(?:^|[\s,;(]|need|want|require|for|of|quote|order|supply|chahiye)\s*(\d+(?:,\d+)*(?:\.\d+)?|[a-z]+)\s+$/i,
          ];
          for (const re of leftPatterns) {
            const m = re.exec(leftSlice);
            if (!m?.[1]) continue;
            const mUnit = m[2] && UNIT_TOKEN_RE.test(m[2]) ? m[2].toLowerCase() : null;
            if (isNonQuantityContext(leftSlice, m.index ?? 0, m[0], mUnit)) continue;
            const beforeMatch = leftSlice.slice(Math.max(0, (m.index ?? 0) - 16), m.index ?? 0);
            if (/\b(?:plot|sector|road|street|block|phase|floor|flat|shop|suite|address|no\.?)\s*$/i.test(beforeMatch)) {
              continue;
            }
            const parsed = parseNumToken(m[1]);
            if (parsed && new Decimal(parsed).greaterThanOrEqualTo(0)) {
              quantity = parsed;
              unit = mUnit;
              break;
            }
          }
        }

        consumedUpTo = Math.max(consumedUpTo, rightClaimedEnd);
        explicitFlags.push(quantity !== null);
        clauseLines.push({
          sku: cur.sku,
          quantity,
          unit,
          rawSegment: clauseText.slice(cur.relStart, Math.min(nextStart, rightClaimedEnd || cur.relEnd)).trim() || cur.sku,
          start: clauseBaseOffset + cur.relStart,
          end: clauseBaseOffset + Math.max(cur.relEnd, rightClaimedEnd),
          quantitySource: quantity !== null ? 'explicit' : 'none',
        });
      }

      // 5) Pass 2: Apply scoped distributive suffix quantities ONLY to the contiguous unbound coordinated group directly preceding them!
      //    Examples:
      //     - "DSDR0140, DAST0016-RG and DAST0015-B each 10 quantities" -> 10, 10, 10
      //     - "Quote AX-10 qty 7, BX-20 and CX-30 each 3" -> 7, 3, 3 (AX-10 kept explicit 7!)
      //     - "CX-30, DX-40 sabki 4-4 qty" -> 4, 4
      //     - "AX-10 and BX-20 at ₹500 each" -> currency rejected -> null, null!
      const suffixDistPatterns: RegExp[] = [
        // "each 10 quantities", "each 10 pcs", "each 10"
        new RegExp(
          `\\b(?:each|apiece|per\\s+item|har\\s+ek|pratyek)\\s+(?:qty\\s*[:=-]?\\s*)?(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)(?:\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities))?\\b`,
          'i',
        ),
        // "10 each", "10 pcs each", "10 quantities each"
        new RegExp(
          `\\b(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities)?\\s+(?:each|apiece|per\\s+item|per\\s+sku)\\b`,
          'i',
        ),
        // Hinglish: "sabki 10-10 qty", "sabke 10-10 pcs", "dono 10-10", "teeno 5-5", "10-10 qty"
        new RegExp(
          `\\b(?:(?:sabki|sabke|sab\\s+ki|dono|teeno|sab)\\s+)?(\\d+(?:\\.\\d+)?)\\s*-\\s*\\1\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities)?\\b`,
          'i',
        ),
        // Hinglish: "sabki 10 qty", "sabke 10 pcs", "dono 10 pcs"
        new RegExp(
          `\\b(?:sabki|sabke|sab\\s+ki|dono|teeno)\\s+(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)\\s*(${UNIT_INLINE_SRC}|qty|quantity|quantities)?\\b`,
          'i',
        ),
      ];

      for (let i = 0; i < skuMatches.length; i += 1) {
        const nextStart = i + 1 < skuMatches.length ? skuMatches[i + 1].relStart : clauseText.length;
        const rightSlice = clauseText.slice(skuMatches[i].relEnd, nextStart);
        if (!DIST_MARKER_RE.test(rightSlice)) continue;

        let sharedQty: string | null = null;
        let sharedUnit: string | null = null;
        for (const re of suffixDistPatterns) {
          const dm = re.exec(rightSlice);
          if (!dm?.[1]) continue;
          const rawU = (dm[2] ?? '').toLowerCase();
          const unitVal = rawU && UNIT_TOKEN_RE.test(rawU) ? rawU : null;
          if (isNonQuantityContext(rightSlice, dm.index ?? 0, dm[0], unitVal)) continue;
          const parsed = parseNumToken(dm[1]);
          if (parsed && new Decimal(parsed).greaterThan(0)) {
            sharedQty = parsed;
            sharedUnit = unitVal;
            break;
          }
        }

        if (sharedQty) {
          // Walk backwards from index `i` across contiguous unbound coordinated SKUs (stopping at any explicit override!)
          for (let j = i; j >= 0; j -= 1) {
            if (explicitFlags[j]) break;
            if (clauseLines[j].quantity !== null) break;
            clauseLines[j].quantity = sharedQty;
            if (sharedUnit && !clauseLines[j].unit) clauseLines[j].unit = sharedUnit;
            clauseLines[j].quantitySource = 'shared_distributive';
          }
        }
      }

      // 6) Apply prefix distributive quantity ("10 each of A and B") to unbound lines in this clause
      if (prefixShared) {
        for (let j = 0; j < clauseLines.length; j += 1) {
          if (clauseLines[j].quantity === null) {
            clauseLines[j].quantity = prefixShared.qty;
            if (prefixShared.unit && !clauseLines[j].unit) clauseLines[j].unit = prefixShared.unit;
            clauseLines[j].quantitySource = 'shared_distributive';
          }
        }
      }

      allLines.push(...clauseLines);
    }
  }

  return { lines: allLines, combinedTotals };
}

/**
 * Detects accidentally double-pasted prompts (e.g. a truncated paste of rows 1..13
 * immediately followed by the complete paste of rows 1..15 starting with the same
 * opening sentence) and keeps the complete copy cleanly.
 */
export function deduplicateRepeatedPrompt(norm: string): string {
  if (norm.length < 120) return norm;
  const anchorLen = Math.min(48, Math.floor(norm.length / 3));
  if (anchorLen < 28) return norm;
  const anchor = norm.slice(0, anchorLen);
  const secondIdx = norm.indexOf(anchor, anchorLen);
  if (secondIdx > 0) {
    const firstPart = norm.slice(0, secondIdx);
    const secondPart = norm.slice(secondIdx);
    // Keep the longer/complete copy when the opening prompt was accidentally pasted twice
    if (secondPart.length >= firstPart.length * 0.85) {
      return secondPart.trim();
    }
  }
  return norm;
}

interface StructuredPartyExtraction {
  spans: RoleSpan[];
  facts: Partial<WholeMessageCommercialFacts>;
}

const PARTY_FIELD_LABEL_RE =
  /(?:^|[\n|]|\s+-\s+|\s+•\s+|\s+\*\s+|\s+)(?:\*\*)?(customer\s+name|company\s+name|buyer\s+name|client\s+name|ship\s*to\s+company|shipping\s+company|consignee\s+name|contact\s+person|contact\s+name|attn\.?|phone(?:\s+no\.?|\s+number)?|mobile(?:\s+no\.?|\s+number)?|email(?:\s+id|\s+address)?|e-mail|billing\s+address|shipping\s+address|delivery\s+address|address|city|state\s+code|state|postal\s+code|pin\s*code|zip(?:\s+code)?|country|gstin|gst\s*(?:no\.?|number)|tax\s*id)(?:\*\*)?\s*:\s*/gi;

function extractStructuredMarkdownPartyBlocks(norm: string): StructuredPartyExtraction {
  const spans: RoleSpan[] = [];
  const facts: Partial<WholeMessageCommercialFacts> = {};

  // Match explicit **Billing Details** / **Shipping Details** / **Buyer Details** sections
  // up to the next section header, markdown table, or item list introducer.
  const sectionHeaderRe =
    /(?:\*\*|#{1,4}\s*)?\b(billing\s+details|buyer\s+details|customer\s+details|client\s+details|bill\s+to(?:\s+details)?|shipping\s+details|delivery\s+details|ship\s+to(?:\s+details)?)\b(?:\*\*)?\s*[:\-–—]?\s*/gi;
  const headers = [...norm.matchAll(sectionHeaderRe)].map((m) => ({
    kind: /ship|deliver/i.test(m[1]) ? ('shipping' as const) : ('billing' as const),
    start: m.index ?? 0,
    contentStart: (m.index ?? 0) + m[0].length,
  }));

  const stopRe =
    /(?=(?:\*\*(?:billing|shipping|delivery|buyer|customer|client|product|item|line|quotation|terms|payment|bank)\b|\|\s*(?:no\.?|s\.?\s*no\.?|sr\.?\s*no\.?|#|sku|product|item|code|model)\b|\b(?:use\s+the\s+following|following\s+(?:are\s+the\s+)?(?:products?|items?|skus?|quantities)|items?\s*:|products?\s*:|line\s+items?\s*:|please\s+(?:apply|give|add|quote|create|make|prepare)\b)))/i;

  for (let i = 0; i < headers.length; i += 1) {
    const h = headers[i];
    const nextHdrStart = i + 1 < headers.length ? headers[i + 1].start : norm.length;
    const rawSlice = norm.slice(h.contentStart, nextHdrStart);
    const stopMatch = stopRe.exec(rawSlice);
    const sectionEnd = stopMatch ? h.contentStart + stopMatch.index : nextHdrStart;
    const sectionBody = norm.slice(h.contentStart, sectionEnd);

    const fieldMatches = [...sectionBody.matchAll(PARTY_FIELD_LABEL_RE)];
    if (fieldMatches.length === 0) continue;

    let maxFieldEnd = h.contentStart;
    for (let f = 0; f < fieldMatches.length; f += 1) {
      const fm = fieldMatches[f];
      const label = fm[1].toLowerCase().replace(/\s+/g, ' ').trim();
      const valStart = (fm.index ?? 0) + fm[0].length;
      const valEnd = f + 1 < fieldMatches.length ? (fieldMatches[f + 1].index ?? sectionBody.length) : sectionBody.length;
      let val = sectionBody
        .slice(valStart, valEnd)
        .replace(/[\n\r]+/g, ', ')
        .replace(/\s*[-–—•|]+\s*$/, '')
        .replace(/\*\*/g, '')
        .trim();
      if (!val) continue;
      maxFieldEnd = Math.max(maxFieldEnd, h.contentStart + valEnd);

      const isShip = h.kind === 'shipping' || label.startsWith('ship') || label.startsWith('delivery') || label.startsWith('consignee');

      if (label === 'customer name' || label === 'company name' || label === 'buyer name' || label === 'client name' || label === 'ship to company' || label === 'shipping company' || label === 'consignee name') {
        if (isShip) {
          if (!facts.buyerShipToName) facts.buyerShipToName = val;
        } else {
          if (!facts.buyerName) facts.buyerName = val;
        }
      } else if (label === 'contact person' || label === 'contact name' || label.startsWith('attn')) {
        if (isShip) {
          if (!facts.buyerShipToContactName) facts.buyerShipToContactName = val;
        } else {
          if (!facts.buyerContactName) facts.buyerContactName = val;
        }
      } else if (label.startsWith('phone') || label.startsWith('mobile')) {
        if (isShip) {
          if (!facts.buyerShipToPhone) facts.buyerShipToPhone = val;
        } else {
          if (!facts.buyerPhone) facts.buyerPhone = val;
        }
      } else if (label.startsWith('email') || label === 'e-mail') {
        if (!facts.buyerEmail) facts.buyerEmail = val.toLowerCase();
      } else if (label === 'billing address' || label === 'shipping address' || label === 'delivery address' || label === 'address') {
        if (isShip) {
          if (!facts.buyerShipToAddress) facts.buyerShipToAddress = val;
        } else {
          if (!facts.buyerAddress) facts.buyerAddress = val;
        }
      } else if (label === 'city') {
        if (isShip) {
          if (!facts.buyerShipToCity) facts.buyerShipToCity = val;
        } else {
          if (!facts.buyerCity) facts.buyerCity = val;
        }
      } else if (label === 'state code') {
        const codeM = /\b(\d{1,2})\b/.exec(val);
        if (codeM) {
          const code = codeM[1].padStart(2, '0');
          if (isShip) {
            if (!facts.buyerShipToStateCode) facts.buyerShipToStateCode = code;
          } else {
            if (!facts.buyerStateCode) facts.buyerStateCode = code;
          }
        }
      } else if (label === 'state') {
        if (isShip) {
          if (!facts.buyerShipToState) facts.buyerShipToState = val;
        } else {
          if (!facts.buyerState) facts.buyerState = val;
        }
      } else if (label === 'postal code' || label.startsWith('pin') || label.startsWith('zip')) {
        if (isShip) {
          if (!facts.buyerShipToPostalCode) facts.buyerShipToPostalCode = val;
        } else {
          if (!facts.buyerPostalCode) facts.buyerPostalCode = val;
        }
      } else if (label === 'country') {
        if (isShip) {
          if (!facts.buyerShipToCountry) facts.buyerShipToCountry = val;
        } else {
          if (!facts.buyerCountry) facts.buyerCountry = val;
        }
      } else if (label === 'gstin' || label.startsWith('gst') || label === 'tax id') {
        const cleanTax = val.split(/\s+/)[0]?.trim() ?? val;
        if (isPlaceholderTaxIdValue(cleanTax)) {
          if (!isShip && !facts.buyerTaxIdPlaceholder) facts.buyerTaxIdPlaceholder = cleanTax;
        } else if (/\d/.test(cleanTax)) {
          if (isShip) {
            if (!facts.buyerShipToTaxId) facts.buyerShipToTaxId = cleanTax.toUpperCase();
          } else {
            if (!facts.buyerTaxId) facts.buyerTaxId = cleanTax.toUpperCase();
          }
        }
      }
    }

    if (maxFieldEnd > h.start) {
      spans.push({ start: h.start, end: maxFieldEnd, role: 'recipient_block' });
    }
  }

  return { spans, facts };
}

interface MarkdownTableParseResult {
  lines: ScopedLineToken[];
  tableSpans: RoleSpan[];
  hasPerLineDiscounts: boolean;
}

/**
 * Parses Markdown pipe tables — supporting BOTH newline-separated tables and
 * single-line flattened paste tables (`| No. | Product SKU | Quantity | Discount | |---|---|...| | 1 | DAHD0081 | 8 | 12% | ...`).
 * Preserves per-line discountPct, fixed discountAmount, unitPriceOverride, taxRatePct, and hsnSacCode.
 * Deduplicates accidental repeated table pastes when a second table restarts at row #1 with identical SKUs.
 */
function extractMarkdownTableLines(norm: string, claimedNonItem: RoleSpan[]): MarkdownTableParseResult {
  const tableSpans: RoleSpan[] = [];
  const tables: Array<{ lines: ScopedLineToken[]; start: number; end: number }> = [];

  // Match header row + separator row (`|---|---|...`) even when flattened onto one line with `| |`
  const tableHeaderRe =
    /(\|[^|\n]+(?:\|[^|\n]+)+\|)\s*(?:\n\s*)?(\|\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|)/g;

  const headerMatches = [...norm.matchAll(tableHeaderRe)];
  if (headerMatches.length === 0) {
    return { lines: [], tableSpans: [], hasPerLineDiscounts: false };
  }

  for (let hIdx = 0; hIdx < headerMatches.length; hIdx += 1) {
    const hm = headerMatches[hIdx];
    const tableStart = hm.index ?? 0;
    const bodyStart = tableStart + hm[0].length;
    if (overlapsAny(claimedNonItem, tableStart, bodyStart)) continue;

    const nextTableStart = hIdx + 1 < headerMatches.length ? (headerMatches[hIdx + 1].index ?? norm.length) : norm.length;
    const headers = hm[1]
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim().toLowerCase());
    if (headers.length < 2) continue;

    const colCount = headers.length;
    const colNo = headers.findIndex((h) => /^(?:no\.?|s\.?\s*no\.?|sr\.?\s*no\.?|#|line)$/.test(h));
    const colSku = headers.findIndex((h) => /\b(?:sku|code|model|part|catalog)\b/.test(h));
    const colItem = headers.findIndex((h) => /\b(?:product|item|name|description|particulars|service)\b/.test(h));
    const colQty = headers.findIndex((h) => /\b(?:qty|quantity|nos|units?|pcs|count)\b/.test(h));
    const colUnit = headers.findIndex((h) => /\b(?:unit|uom)\b/.test(h));
    const colDisc = headers.findIndex((h) => /\b(?:disc(?:ount)?)\b/.test(h));
    const colRate = headers.findIndex((h) => /\b(?:rate|unit\s*price|price)\b/.test(h));
    const colTax = headers.findIndex((h) => /\b(?:tax|gst|vat)\b/.test(h));
    const colHsn = headers.findIndex((h) => /\b(?:hsn|sac)\b/.test(h));

    // Must have at least a SKU or Item column AND a Qty/Discount/Rate column to treat as a quotation line table
    const idCol = colSku >= 0 ? colSku : colItem;
    if (idCol < 0 || (colQty < 0 && colDisc < 0 && colRate < 0)) continue;

    // Extract rows of exact `colCount` cells (`| c1 | c2 | ... | cN |`) sequentially starting from `bodyStart`
    const bodySlice = norm.slice(bodyStart, nextTableStart);
    const rowPattern = new RegExp(
      `\\|(?:[^|\\n]*\\|){${colCount}}`,
      'g',
    );
    const parsedRows: ScopedLineToken[] = [];
    let tableEnd = bodyStart;
    let lastRowEndRel = 0;

    for (const rm of bodySlice.matchAll(rowPattern)) {
      const relStart = rm.index ?? 0;
      const gap = bodySlice.slice(lastRowEndRel, relStart).trim();
      // Stop if non-whitespace narrative text breaks the table block
      if (gap.length > 0 && !/^\|\s*$/.test(gap)) break;
      const relEnd = relStart + rm[0].length;
      lastRowEndRel = relEnd;
      tableEnd = bodyStart + relEnd;

      const cells = rm[0]
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length !== colCount) continue;
      // Skip separator or repeated header rows
      if (cells.every((c) => /^:?-+:?$/.test(c) || c === '')) continue;

      const rawIdCell = cells[idCol] ?? '';
      if (!rawIdCell) continue;
      // Extract clean SKU token when SKU column is designated, otherwise keep code/name
      let skuVal = rawIdCell;
      if (colSku >= 0) {
        const skuMatch = COMMERCIAL_SKU_TOKEN_RE.exec(rawIdCell);
        COMMERCIAL_SKU_TOKEN_RE.lastIndex = 0;
        if (skuMatch?.[0]) skuVal = skuMatch[0].trim();
      } else {
        const skuMatch = COMMERCIAL_SKU_TOKEN_RE.exec(rawIdCell);
        COMMERCIAL_SKU_TOKEN_RE.lastIndex = 0;
        if (!skuMatch?.[0]) continue;
        skuVal = skuMatch[0].trim();
      }

      let qty: string | null = null;
      let unit: string | null = null;
      if (colQty >= 0 && cells[colQty]) {
        const qm = /^(\d+(?:,\d+)*(?:\.\d+)?)\s*([A-Za-z]+)?/.exec(cells[colQty]);
        if (qm?.[1]) {
          const parsedQ = parseNumToken(qm[1]);
          if (parsedQ && new Decimal(parsedQ).gt(0)) qty = parsedQ;
          if (qm[2] && UNIT_TOKEN_RE.test(qm[2])) unit = qm[2].toLowerCase();
        }
      }
      if (colUnit >= 0 && cells[colUnit] && !unit) {
        unit = cells[colUnit].toLowerCase();
      }

      let discountPct: number | null = null;
      let discountAmount: string | null = null;
      if (colDisc >= 0 && cells[colDisc]) {
        const dCell = cells[colDisc];
        const pctM = /(\d+(?:\.\d+)?)\s*%/.exec(dCell);
        const fixedM = /(?:₹|rs\.?|inr|usd|\$)\s*(\d[\d,]*(?:\.\d+)?)/i.exec(dCell);
        const bareNum = /^(\d+(?:\.\d+)?)$/.exec(dCell);
        if (pctM?.[1]) {
          const n = Number(pctM[1]);
          if (Number.isFinite(n) && n >= 0 && n <= 100) discountPct = n;
        } else if (fixedM?.[1]) {
          discountAmount = fixedM[1].replace(/,/g, '');
        } else if (bareNum?.[1]) {
          const n = Number(bareNum[1]);
          if (Number.isFinite(n) && n >= 0 && n <= 100) discountPct = n;
        }
      }

      let unitPriceOverride: string | null = null;
      if (colRate >= 0 && cells[colRate]) {
        const rmRate = /(\d[\d,]*(?:\.\d+)?)/.exec(cells[colRate]);
        if (rmRate?.[1]) unitPriceOverride = rmRate[1].replace(/,/g, '');
      }

      let taxRatePct: number | null = null;
      if (colTax >= 0 && cells[colTax]) {
        const tm = /(\d+(?:\.\d+)?)\s*%?/.exec(cells[colTax]);
        if (tm?.[1]) {
          const n = Number(tm[1]);
          if (Number.isFinite(n) && n >= 0 && n <= 100) taxRatePct = n;
        }
      }

      let hsnSacCode: string | null = null;
      if (colHsn >= 0 && cells[colHsn]) {
        const hmCode = /[A-Za-z0-9]{4,12}/.exec(cells[colHsn]);
        if (hmCode?.[0]) hsnSacCode = hmCode[0].toUpperCase();
      }

      // Skip stray trailing row index fragments (e.g. broken row number cell with non-SKU text)
      if (colNo >= 0 && cells[colNo] && !/^\d+$/.test(cells[colNo]) && !/\d/.test(skuVal)) continue;

      parsedRows.push({
        sku: skuVal,
        quantity: qty,
        unit,
        discountPct,
        discountAmount,
        unitPriceOverride,
        taxRatePct,
        hsnSacCode,
        rawSegment: rm[0].trim(),
        start: bodyStart + relStart,
        end: bodyStart + relEnd,
        quantitySource: qty ? 'explicit' : 'none',
      });
    }

    if (parsedRows.length > 0) {
      tables.push({ lines: parsedRows, start: tableStart, end: tableEnd });
      tableSpans.push({ start: tableStart, end: tableEnd, role: 'item_clause' });
    }
  }

  if (tables.length === 0) {
    return { lines: [], tableSpans: [], hasPerLineDiscounts: false };
  }

  // Deduplicate accidental repeated table paste (e.g. truncated 13-row table followed by complete 15-row table)
  let finalTables = tables;
  if (tables.length >= 2) {
    const kept: typeof tables = [];
    for (const tbl of tables) {
      const tblSkuSet = new Set(tbl.lines.map((l) => l.sku.toLowerCase()));
      const duplicateIdx = kept.findIndex((prev) => {
        const prevSkus = prev.lines.map((l) => l.sku.toLowerCase());
        const overlap = prevSkus.filter((s) => tblSkuSet.has(s)).length;
        const minLen = Math.min(prevSkus.length, tbl.lines.length);
        return minLen >= 2 && overlap / minLen >= 0.7;
      });
      if (duplicateIdx >= 0) {
        if (tbl.lines.length >= kept[duplicateIdx].lines.length) {
          kept[duplicateIdx] = tbl;
        }
      } else {
        kept.push(tbl);
      }
    }
    finalTables = kept;
  }

  const allLines = finalTables.flatMap((t) => t.lines);
  const hasPerLineDiscounts = allLines.some((l) => l.discountPct !== null && l.discountPct !== undefined);
  return { lines: allLines, tableSpans, hasPerLineDiscounts };
}

function extractAdditionalChargesFromText(
  norm: string,
  claimed: RoleSpan[],
  currency: string,
): {
  charges: NonNullable<WholeMessageCommercialFacts['additionalCharges']>;
  spans: RoleSpan[];
} {
  const charges: NonNullable<WholeMessageCommercialFacts['additionalCharges']> = [];
  const spans: RoleSpan[] = [];
  const re =
    /\b(?:(?:add|include|plus|with|charge)\s+)?(packaging|packing|handling|installation|commissioning|unloading|insurance|inspection)\s*(?:charges?|fees?|cost)?\s*(?:of|is|:|=|@)?\s*(?:₹|rs\.?|inr|usd|\$|€|£)?\s*(\d[\d,]*(?:\.\d+)?)\b|\b(?:₹|rs\.?|inr|usd|\$|€|£)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:\/-)?\s*(packaging|packing|handling|installation|commissioning|unloading|insurance)\s*(?:charges?|fees?|cost)\b/gi;

  for (const m of norm.matchAll(re)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsAny(claimed, start, end)) continue;
    const rawCat = (m[1] ?? m[4] ?? '').toLowerCase();
    const rawAmt = (m[2] ?? m[3] ?? '').replace(/,/g, '');
    if (!rawCat || !rawAmt) continue;
    const category =
      rawCat === 'packing' || rawCat === 'packaging'
        ? ('packaging' as const)
        : rawCat === 'handling' || rawCat === 'unloading'
          ? ('handling' as const)
          : rawCat === 'installation' || rawCat === 'commissioning'
            ? ('installation' as const)
            : ('custom' as const);
    const label = `${rawCat[0].toUpperCase()}${rawCat.slice(1)} Charges`;
    charges.push({
      id: `chg_${category}_${charges.length + 1}`,
      category,
      label,
      amount: rawAmt,
      currency,
      taxable: true,
    });
    spans.push({ start, end, role: 'freight' });
  }
  return { charges, spans };
}

/**
 * Single shared interpretation of a commercial message (chat turn, follow-up, or RFQ caption).
 */
export function parseCommercialMessage(rawText: string): ParsedCommercialMessage {
  const norm = deduplicateRepeatedPrompt(normalizePreserveLines(rawText).trim());
  const spans: RoleSpan[] = [];
  const facts: WholeMessageCommercialFacts = {};

  // 0) High-priority structured Billing & Shipping Details parser (**Billing Details** - Customer Name: ... - Billing Address: ... - GSTIN: ... - State: ... - State Code: ...)
  const structuredParty = extractStructuredMarkdownPartyBlocks(norm);
  if (structuredParty.spans.length > 0) {
    spans.push(...structuredParty.spans);
    Object.assign(facts, structuredParty.facts);
  }

  // 1) Identify recipient/signature/address blocks FIRST so they are isolated from SKU scanning
  const recipientBlocks = findRecipientSpans(norm);
  for (const blk of recipientBlocks) {
    if (overlapsAny(spans, blk.start, blk.end)) continue;
    spans.push({ start: blk.start, end: blk.end, role: blk.isAddressOnly ? 'address' : 'recipient_block' });
    if (blk.isAddressOnly) {
      if (!blk.content.trim()) continue;
      const parsedAddr = parseRecipientBlock(`Address: ${blk.content}`);
      if (blk.addressKind === 'delivery') {
        if (parsedAddr.buyerAddress && !facts.buyerShipToAddress) {
          facts.buyerShipToAddress = parsedAddr.buyerAddress;
        }
      } else if (parsedAddr.buyerAddress && !facts.buyerAddress) {
        facts.buyerAddress = parsedAddr.buyerAddress;
      }
      if (parsedAddr.buyerPhone && !facts.buyerPhone) facts.buyerPhone = parsedAddr.buyerPhone;
      if (parsedAddr.buyerEmail && !facts.buyerEmail) facts.buyerEmail = parsedAddr.buyerEmail;
    } else {
      const parsed = parseRecipientBlock(blk.content);
      if (parsed.buyerName && !facts.buyerName) facts.buyerName = parsed.buyerName;
      if (parsed.buyerContactName && !facts.buyerContactName) facts.buyerContactName = parsed.buyerContactName;
      if (parsed.buyerPhone && !facts.buyerPhone) facts.buyerPhone = parsed.buyerPhone;
      if (parsed.buyerEmail && !facts.buyerEmail) facts.buyerEmail = parsed.buyerEmail;
      if (parsed.buyerAddress && !facts.buyerAddress) facts.buyerAddress = parsed.buyerAddress;
      if (parsed.buyerTaxId && !facts.buyerTaxId) facts.buyerTaxId = parsed.buyerTaxId;
      if (parsed.buyerTaxIdPlaceholder && !facts.buyerTaxIdPlaceholder) {
        facts.buyerTaxIdPlaceholder = parsed.buyerTaxIdPlaceholder;
      }
      if (parsed.buyerAmbiguousNote && !facts.buyerAmbiguousNote) {
        facts.buyerAmbiguousNote = parsed.buyerAmbiguousNote;
      }
    }
  }

  // When only a delivery address was supplied without a separate billing address, mirror it onto buyerAddress
  // for single-address compatibility while keeping billing & shipping strictly distinct whenever both exist.
  if (!facts.buyerAddress && facts.buyerShipToAddress) {
    facts.buyerAddress = facts.buyerShipToAddress;
  }

  // 2) Extract whole-message contact person, tax ID, email, phone outside recipient blocks if not already found
  if (!facts.buyerContactName) {
    const contactPersonRe =
      /\b(?:contact\s+person|contact\s+name|attn\.?|attention|kind\s+attn\.?)\s*[:=-]\s*([A-Za-z][A-Za-z.\s'-]{1,60}?)(?=(?:\s*(?:\s+-\s+|\.|,|\n|;|\b(?:billing|delivery|shipping|address|phone|mobile|email|gst|gstin|state|city|postal|country|items?|products?)\b|$)))/i;
    const cpM = contactPersonRe.exec(norm);
    if (cpM?.[1] && !overlapsAny(spans, cpM.index, cpM.index + cpM[0].length)) {
      const cleanedContact = cpM[1].trim().replace(/[.,;:\s\-]+$/, '');
      if (cleanedContact.length >= 2 && !/\d/.test(cleanedContact)) {
        facts.buyerContactName = cleanedContact;
        let cpEnd = cpM.index + cpM[0].length;
        if (norm[cpEnd] === '.') cpEnd += 1;
        spans.push({ start: cpM.index, end: cpEnd, role: 'recipient_block' });
      }
    }
  }

  // Tax ID / GSTIN must contain at least one digit (unless placeholder) so "18% gst also" NEVER parses as buyerTaxId="ALSO"!
  const taxRe = /\b(?:gstin|gst\s*(?:no\.?|number|id)?|tax\s*id|vat(?:\s*(?:no\.?|number|id))?|tin)\s*[:=#-]?\s*([A-Za-z0-9\-]{4,24})\b/gi;
  for (const m of norm.matchAll(taxRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsAny(spans, start, end)) continue;
    const rawTax = m[1].trim();
    if (!isPlaceholderTaxIdValue(rawTax) && !/\d/.test(rawTax)) continue;
    spans.push({ start, end, role: 'tax_id' });
    if (!facts.buyerTaxId && !facts.buyerTaxIdPlaceholder) {
      if (isPlaceholderTaxIdValue(rawTax)) {
        facts.buyerTaxId = null;
        facts.buyerTaxIdPlaceholder = rawTax;
      } else {
        facts.buyerTaxId = rawTax.toUpperCase();
        facts.buyerTaxIdPlaceholder = null;
      }
    }
  }

  if (!facts.buyerEmail) {
    const emRe = /\b(?:e-?mail(?:\s*(?:id|address))?\s*[:=-]\s*)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i;
    const em = emRe.exec(norm);
    if (em?.[1]) {
      facts.buyerEmail = em[1].trim().toLowerCase();
      spans.push({ start: em.index, end: em.index + em[0].length, role: 'email' });
    }
  }

  if (!facts.buyerPhone) {
    const labeledPhRe =
      /\b(?:(?:his|her|their|uska|unki|client'?s?|buyer'?s?|customer'?s?)?\s*(?:phone|mobile|mob\.?|contact|whatsapp|tel\.?|ph\.?)(?:\s*(?:no\.?|number|num))?|(?:his|her|their|uska|unki|client'?s?|buyer'?s?|customer'?s?)\s+number|\bnumber(?=\s*(?:is|hai|:|=|-|\s*\+?\d)))\s*(?:is|hai|:|=|-)?\s*(\+?\d[\d\s\-().]{6,18}\d)(?=\s*(?:[,;:\n.)]|$|\b(?:and|aur|shipping|freight|delivery|email|address|gstin|tax|hai)\b))/gi;
    for (const m of norm.matchAll(labeledPhRe)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (overlapsAny(spans, start, end)) continue;
      if (m[1] && isValidPhone(m[1])) {
        facts.buyerPhone = m[1].trim().replace(/\s+/g, ' ');
        spans.push({ start, end, role: 'phone' });
        break;
      }
    }
  }
  if (!facts.buyerPhone) {
    const barePhRe = /(?:^|[\s,(])(\+\d{1,3}[\s-]?\d[\d\s\-()]{7,14}\d|\b[6-9]\d{9}\b)(?=\s*(?:[,;:\n.)]|$))/g;
    for (const m of norm.matchAll(barePhRe)) {
      const raw = m[1]?.trim();
      if (!raw || !isValidPhone(raw)) continue;
      const valOffset = (m.index ?? 0) + m[0].indexOf(raw);
      const valEnd = valOffset + raw.length;
      if (overlapsAny(spans, valOffset, valEnd)) continue;
      const before = norm.slice(Math.max(0, valOffset - 12), valOffset);
      if (/(?:₹|rs\.?|inr|usd|\$|€|£|qty|quantity)\s*$/i.test(before)) continue;
      facts.buyerPhone = raw.replace(/\s+/g, ' ');
      spans.push({ start: valOffset, end: valEnd, role: 'phone' });
      break;
    }
  }

  // 3) Extract freight / shipping charges (span-protected against phones & addresses)
  const currency = detectCurrencyIn(norm) ?? 'INR';
  const freeFreightM =
    /\b(?:free\s+(?:delivery|shipping|freight)|(?:delivery|shipping|freight)\s+(?:charges?\s+)?(?:is\s+|are\s+)?(?:included|free|inclusive))\b/i.exec(
      norm,
    );
  const waivedFreightM =
    /\b(?:waive(?:d)?\s+(?:delivery|shipping|freight)|remove\s+(?:delivery|shipping|freight)|no\s+(?:delivery|shipping|freight)\s+charges?|(?:delivery|shipping|freight)\s+(?:charges?\s+)?(?:is\s+|are\s+)?waived)\b/i.exec(
      norm,
    );
  if (freeFreightM) {
    facts.freightMode = 'included';
    facts.freightAmount = '0';
    facts.freightCurrency = currency;
    spans.push({ start: freeFreightM.index, end: freeFreightM.index + freeFreightM[0].length, role: 'freight' });
  } else if (waivedFreightM) {
    facts.freightMode = 'waived';
    facts.freightAmount = '0';
    facts.freightCurrency = currency;
    spans.push({ start: waivedFreightM.index, end: waivedFreightM.index + waivedFreightM[0].length, role: 'freight' });
  } else {
    const freightHit = extractShippingSpan(norm, spans);
    if (freightHit) {
      facts.freightMode = 'chargeable';
      facts.freightAmount = freightHit.amount;
      facts.freightCurrency = currency;
      spans.push({ start: freightHit.start, end: freightHit.end, role: 'freight' });
    }
  }

  // 3b) Extract structured additional charges (packaging, handling, installation, custom)
  const addChargesHit = extractAdditionalChargesFromText(norm, spans, currency);
  if (addChargesHit.charges.length > 0) {
    facts.additionalCharges = addChargesHit.charges;
    spans.push(...addChargesHit.spans);
  }

  // 3c) Parse Markdown product tables BEFORE whole-message discount scanning so per-line table
  //     discounts (e.g. `| 1 | DAHD0081 | 8 | 12% |`) are preserved per SKU and NEVER clobbered!
  const mdTables = extractMarkdownTableLines(norm, spans);
  if (mdTables.tableSpans.length > 0) {
    spans.push(...mdTables.tableSpans);
  }

  // 4) Discount percentage (mask the entire standalone discount phrase/sentence including indirect objects
  //    like "Please give them a 10% discount." or bare trailing "Apply 10%" when NOT tax/advance!)
  //    Skip if it overlaps a Markdown table or already-claimed span!
  const discRe =
    /\b(?:(?:please|pls)\s+)?(?:(?:give|apply|add|offer|grant|provide|with|allow)\s+(?:(?:them|us|him|her|me|client|buyer|customer|the\s+(?:client|buyer|customer))\s+)?)?(?:a\s+|an\s+)?(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)(?:\s+(?:for\s+(?:them|us|the\s+client)|on\s+(?:all\s+)?(?:products?|items?|lines?|everything|total|order)|overall))?[.!]?|\b(?:(?:please|pls)\s+)?(?:(?:give|apply|add|offer|grant|provide|allow)\s+(?:(?:them|us|him|her|me|client|buyer|customer|the\s+(?:client|buyer|customer))\s+)?)?(?:a\s+|an\s+)?discount\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*%(?:\s+(?:for\s+(?:them|us|the\s+client)|on\s+(?:all\s+)?(?:products?|items?|lines?|everything|total|order)|overall))?[.!]?|\b(?:(?:please|pls)\s+)?(?:apply|give|offer|grant)\s+(?:(?:them|us|the\s+client)\s+)?(?:a\s+)?(\d+(?:\.\d+)?)\s*%(?!\s*(?:gst|igst|cgst|sgst|vat|tax|advance|deposit|down\s*payment))(?:\s+(?:on\s+(?:all\s+)?(?:products?|items?|lines?|total|order)|overall))?[.!]?/gi;
  if (!mdTables.hasPerLineDiscounts) {
    for (const discMatch of norm.matchAll(discRe)) {
      const mStart = discMatch.index ?? 0;
      const mEnd = mStart + discMatch[0].length;
      if (overlapsAny(spans, mStart, mEnd)) continue;
      const rawDisc = discMatch[1] ?? discMatch[2] ?? discMatch[3];
      if (!rawDisc) continue;
      const pct = Number(rawDisc);
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        facts.discountPct = pct;
        spans.push({ start: mStart, end: mEnd, role: 'discount' });
        break;
      }
    }
  }

  // 5) Payment terms
  const explicitPay = /\bpayment\s+terms?\s*[:=-]\s*([^\n;.]+)/i.exec(norm);
  if (explicitPay?.[1]) {
    facts.paymentTerms = explicitPay[1].trim();
    spans.push({ start: explicitPay.index, end: explicitPay.index + explicitPay[0].length, role: 'payment_terms' });
  } else {
    const advanceMatch =
      /\b(\d{1,3}\s*%\s*advance(?:\s*(?:,|and|&)?\s*(?:balance\s+)?[^.\n;]{0,60})?)\b/i.exec(norm) ??
      /\b(net\s+\d+\s+days?|cash\s+on\s+delivery|100%\s+against\s+delivery)\b/i.exec(norm);
    if (advanceMatch?.[1]) {
      facts.paymentTerms = advanceMatch[1].trim();
      spans.push({
        start: advanceMatch.index,
        end: advanceMatch.index + advanceMatch[0].length,
        role: 'payment_terms',
      });
    }
  }

  // 6) Compute eligible item spans STRICTLY AFTER masking ALL non-item commercial spans
  //    (recipient, billing/delivery addresses, tax, email, phone, freight, discount, payment terms)!
  const sortedNonItem = [...spans].sort((a, b) => a.start - b.start);
  const eligibleItemSpans: Array<{ start: number; end: number; text: string }> = [];
  let pos = 0;
  for (const rs of sortedNonItem) {
    if (rs.start > pos) {
      const seg = norm.slice(pos, rs.start);
      if (seg.trim()) eligibleItemSpans.push({ start: pos, end: rs.start, text: seg });
    }
    pos = Math.max(pos, rs.end);
  }
  if (pos < norm.length) {
    const seg = norm.slice(pos);
    if (seg.trim()) eligibleItemSpans.push({ start: pos, end: norm.length, text: seg });
  }

  // 7) Extract scoped SKU lines ONLY from eligible item spans (excluding recipient, address, freight, discount, phone, email, tax spans!)
  const docRefs = extractCommercialDocRefs(norm);
  const { lines: inlineLines, combinedTotals } = extractScopedLinesFromEligibleSpans(norm, eligibleItemSpans, docRefs, spans);
  const lines = [...mdTables.lines, ...inlineLines].sort((a, b) => a.start - b.start);

  const eligibleItemText = eligibleItemSpans
    .map((s) => s.text)
    .join(' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  return {
    rawText,
    normalizedText: norm,
    facts,
    spans,
    eligibleItemSpans,
    eligibleItemText,
    lines,
    combinedTotalAllocations: combinedTotals,
  };
}

/**
 * Rejects pure conversational filler, polite/imperative fragments, address/logistics
 * stubs, and quote-finalization instructions that carry NO actual product/service
 * specification (e.g., "Please give them", "nothing is left", "just create the qutation now",
 * "that's all", "go ahead", "their billing address is ...").
 */
export function isNonOfferingConversationalClause(text: string): boolean {
  const s = normalizePreserveLines(text)
    .replace(/^[,\s:;.\-!?]+|[,\s:;.\-!?]+$/g, '')
    .trim();
  if (!s || s.length < 2) return true;
  if (/^\d+$/.test(s)) return true;
  // Pure conversational/imperative/politeness/finalize phrases without any SKU or product noun
  if (
    /^(?:(?:please|pls|plz|kindly|just|now|ok|okay|yes|no|nope|nah|haan|ha|nahi|bas|sirf|only|already|done|fine|thanks?|thank\s+you|thx)\b[\s,]*)+$/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /^(?:please\s+|pls\s+|kindly\s+)?(?:give|apply|add|offer|grant|provide|allow|send|share|make|create|prepare|generate|draft|build|finalize|complete|finish|proceed|go\s+ahead)(?:\s+(?:them|us|me|him|her|it|this|that|now|asap|immediately|fast|quickly))+(?:\s+(?:now|please|pls|asap))?$/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /^(?:nothing(?:\s+else)?(?:\s+is)?\s+(?:left|remaining|pending|more|needed|required)|nothing\s+else|that'?s\s+(?:all|it)|all\s+done|no\s+(?:more|other)\s+(?:items?|products?|lines?|quantities?|details?)|bas\s+itna\s+hi|aur\s+kuch\s+nahi|kuch\s+baki\s+nahi|sab\s+ho\s+gaya)$/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /^(?:please\s+|pls\s+|kindly\s+|just\s+|now\s+)*(?:create|make|prepare|generate|draft|finalize|finish|complete|issue|give|send|proceed(?:\s+with)?|go\s+ahead(?:\s+with)?)\s+(?:the\s+|my\s+|this\s+|a\s+|an\s+|final\s+|draft\s+)?(?:quot(?:e|ation|ations)|qout(?:e|ation|ations)|quat(?:e|ation|ations)|qut(?:e|ation|ations)|quation|qutation|qutaion|estimate|proforma|pdf|doc|document)(?:\s+(?:now|please|pls|asap|right\s+now|immediately|only))?$/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /^(?:(?:their|our|his|her|the|client'?s?|buyer'?s?)\s+)?(?:billing|delivery|shipping|office|company|registered)\s+address\b/i.test(
      s,
    ) ||
    /^(?:they|we|client|buyer|customer)\s+(?:are|is)\s+(?:based|located)\s+in\b/i.test(s)
  ) {
    return true;
  }
  // Pure discovery / suggestion / quote meta-instructions without a product/service noun
  if (
    /^(?:please\s+|pls\s+)?(?:find|search|suggest|recommend|show|list|give|share|provide)\s+(?:me\s+|us\s+)?(?:the\s+)?(?:matching|relevant|suitable|available|best|right|top)?\s*(?:catalog\s+)?(?:products?|items?|models?|options?|solutions?|equipment|services?)(?:\s+(?:from|in)\s+(?:your|our|the)\s+(?:catalog|catalogue|inventory|store))?(?:\s*(?:,|and|&)\s*(?:prepare|create|make|generate|draft|give|send)?\s*(?:a\s+|an\s+|the\s+)?(?:quot(?:e|ation)|estimate|proforma)(?:\s+(?:for\s+)?\d+(?:\.\d+)?\s*(?:units?|pcs?|pieces?|nos?|sets?|rooms?(?:'s?)?\s*requirements?)?)?)?$/i.test(
      s,
    )
  ) {
    return true;
  }
  // Standalone trailing "quote 12 units" / "quote 20 rooms' requirements" command clause
  if (
    /^(?:please\s+|pls\s+)?(?:and\s+)?quot(?:e|ation)\s+(?:for\s+)?\d+(?:,\d+)*(?:\.\d+)?\s*(?:units?|pcs?|pieces?|nos?|sets?|boxes?|packs?|rooms?(?:'s?)?(?:\s+requirements?)?|items?|models?)?$/i.test(
      s,
    )
  ) {
    return true;
  }
  // Pure business-context opener ("We are opening a 50-room hotel", "We have a 20-bed clinic", "Our office has 100 employees")
  if (
    /^(?:we|i|our\s+(?:company|team|organization|firm|group|client))\s+(?:are|am|is)\s+(?:opening|starting|setting\s+up|building|renovating|launching|running|expanding)\s+(?:a\s+|an\s+|the\s+)?[^.!?\n]{2,80}$/i.test(
      s,
    ) &&
    !/\b(?:need|needs|want|wants|require|requires|looking\s+for|buy|purchase|quote|quotation)\b/i.test(s)
  ) {
    return true;
  }
  return false;
}

export interface PlainOfferingRequirement {
  query: string;
  quantity: string | null;
  unit: string | null;
  rawSegment: string;
}

/**
 * Extracts one or more independent plain-name product/service requirements from
 * an eligible (recipient-stripped) quotation description:
 *   - "Silver Rectangle Soap Dispenser 1100ml the quantity would be 200 units"
 *       -> [{ query: "Silver Rectangle Soap Dispenser 1100ml", quantity: "200", unit: "units" }]
 *   - "20 units of liquid soap and 10 cleaning visits"
 *       -> [{ query: "liquid soap", quantity: "20", unit: "units" },
 *           { query: "cleaning visits", quantity: "10", unit: "visits" }]
 *   - "200 feet of cable"
 *       -> [{ query: "cable", quantity: "200", unit: "feet" }]
 */
export function splitPlainOfferingRequirements(rawDesc: string): PlainOfferingRequirement[] {
  const cleaned = normalizePreserveLines(rawDesc)
    .replace(/^[,\s:;.\-]+|[?!.,;\s]+$/g, '')
    .trim();
  if (!cleaned) return [];

  // Split into sentence/line/semicolon blocks first (protecting decimals like 2.5 and abbreviations like Pvt. Ltd., No.176, Rs.)
  const rawSegments: string[] = [];
  const sentenceBlocks = cleaned
    .split(/(?:\s*(?:\n|;)\s*|(?<!\b(?:pvt|ltd|inc|corp|co|no|nos|rs|mr|mrs|ms|dr|st|rd|sq|ft|approx))\.\s+)/i)
    .map((s) =>
      s
        .replace(/^(?:(?:hi|hello|hey|namaste)[,!\s]+)?/i, '')
        .replace(
          /^(?:please\s+|pls\s+)?(?:(?:they|we|he|she|i|client|buyer|customer)\s+(?:also\s+)?(?:need|needs|want|wants|require|requires|would\s+like|are\s+looking\s+for)\s+|(?:items?|products?|services?)\s*(?:needed|required|list)?\s*[:=-]\s*)/i,
          '',
        )
        .replace(/^[,\s:;.\-]+|[?!.,;\s]+$/g, '')
        .trim(),
    )
    .filter((s) => s.length >= 2);

  // Protect compound single-item phrases where "and" is part of the product name rather than a list delimiter
  const COMPOUND_AND_PROTECT_RE =
    /\b(?:supply\s+and\s+install(?:ation)?|install(?:ation)?\s+and\s+commission(?:ing)?|hot\s+and\s+cold|black\s+and\s+white|lock\s+and\s+key|plug\s+and\s+play|wash\s+and\s+dry|soap\s+and\s+sanitizer|paper\s+and\s+waste)\b/i;

  const isDimensionTail = (seg: string): boolean =>
    /^\d+(?:\.\d+)?\s*(?:mm|cm|m|mtrs?|meters?|metres?|ft|feet|ml|l|ltrs?|liters?|litres?|w|kw|db|kg|g)\s*(?:models?|variants?|wide|width|high|height|capacity|version|size)?$/i.test(
      seg,
    ) ||
    /^\d+(?:\.\d+)?\s*(?:mm|cm|m|mtrs?|meters?|metres?)\s+(?:models?|variants?|wide|width|opening|door)\b/i.test(seg);

  const isCoordinatedListPart = (part: string): boolean => {
    // Either has comma-separated clauses OR quantified/coordinated "and / aur" items
    const commaCount = (part.match(/,/g) ?? []).length;
    if (commaCount >= 1) return true;
    if (
      new RegExp(
        `\\s+(?:and|aur|&|\\+)\\s+(?:qty|quantity)?\\s*\\d+(?:,\\d+)*(?:\\.\\d+)?\\s*(?:${UNIT_INLINE_SRC}|[A-Za-z])`,
        'i',
      ).test(part)
    ) {
      return true;
    }
    return false;
  };

  // Capture standalone trailing "quote N units" / "Find matching products and quote N pieces" quantity
  // so it binds cleanly to the preceding single offering instead of becoming a fake item!
  let trailingQuoteQty: string | null = null;
  let trailingQuoteUnit: string | null = null;
  const trailingQuoteQtyRe = new RegExp(
    `(?:^|\\b(?:and|&|,)\\s*)quot(?:e|ation)\\s+(?:for\\s+)?(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})\\b(?!\\s*rooms?\\b)`,
    'i',
  );

  for (const part of sentenceBlocks) {
    if (!part) continue;
    const tqMatch = trailingQuoteQtyRe.exec(part);
    if (tqMatch?.[1] && isNonOfferingConversationalClause(part)) {
      const parsed = parseNumToken(tqMatch[1]);
      if (parsed && new Decimal(parsed).greaterThan(0)) {
        trailingQuoteQty = parsed;
        if (tqMatch[2] && UNIT_TOKEN_RE.test(tqMatch[2])) trailingQuoteUnit = tqMatch[2].toLowerCase();
      }
      continue;
    }
    if (isNonOfferingConversationalClause(part)) {
      continue;
    }
    // Split coordinated lists across commas and final "and / aur" (supports BOTH quantified AND unquantified items,
    // e.g. 5-of-10 missing quantities: "8 wall hung wash basins, basin faucets, paper towel dispensers and commercial hand dryers"!)
    // Guard: do NOT split natural-language functional descriptions containing commas (e.g. "carts to carry cleaning materials, towels and room supplies")
    const looksLikeFunctionalPurposeClause =
      /\b(?:to\s+(?:carry|hold|store|clean|dry|cool|heat|keep|protect|manage|dispense|access|allow|improve|prevent|stop)|for\s+(?:cleaning|drying|cooling|heating|carrying|holding|improving|managing|guest|hotel|office|commercial)|allows?\s+\w+\s+to\b|without\s+requiring\b|also\s+known\s+as\b)\b/i.test(
        part,
      );
    if (isCoordinatedListPart(part) && !COMPOUND_AND_PROTECT_RE.test(part) && !looksLikeFunctionalPurposeClause) {
      const pieces = part
        .split(/\s*(?:,\s*(?:and\s+|aur\s+)?|\s+\band\b\s+|\s+\baur\b\s+|\s+\+\s+)\s*/i)
        .map((s) => s.trim())
        .filter(Boolean);
      if (pieces.length > 1) {
        const merged: string[] = [pieces[0]];
        for (let i = 1; i < pieces.length; i += 1) {
          const seg = pieces[i];
          if (isDimensionTail(seg)) {
            merged[merged.length - 1] = `${merged[merged.length - 1]}, ${seg}`;
          } else {
            merged.push(seg);
          }
        }
        rawSegments.push(...merged.map((s) => s.trim()).filter(Boolean));
        continue;
      }
    }
    rawSegments.push(part);
  }

  const out: PlainOfferingRequirement[] = [];
  for (const seg of rawSegments) {
    let work = seg
      .replace(
        /^(?:(?:they|we|he|she|i|client|buyer|customer|our\s+(?:hotel|office|company|business|team|facility|hospital|store|school|warehouse))\s+(?:also\s+)?(?:need|needs|want|wants|require|requires|would\s+like)\s+(?:to\s+(?:install|buy|purchase|get|order|source)\s+)?)/i,
        '',
      )
      .replace(
        /^(?:please\s+|pls\s+)?(?:find|search\s+for|look\s+for|suggest|recommend|show(?:\s+me)?|give(?:\s+me)?)\s+(?:the\s+|a\s+|an\s+|matching\s+|relevant\s+|suitable\s+)?(?:(?:catalog\s+)?(?:products?|items?|models?|equipment)\s+(?:that\s+(?:is|are)\s+(?:also\s+)?known\s+as\s+(?:a\s+|an\s+)?|(?:also\s+)?called\s+(?:a\s+|an\s+)?|named\s+|for\s+))?/i,
        '',
      )
      .replace(/^(?:a|an|the)\s+/i, '')
      .trim();
    let qty: string | null = null;
    let unit: string | null = null;

    // 0) Inline trailing "and quote N units" / ", quote N pieces" inside the same sentence
    const inlineQuoteQtyRe = new RegExp(
      `(?:\\s*(?:,|;|\\band\\b|&)\\s*)?(?:find\\s+(?:the\\s+)?(?:matching|relevant|suitable)?\\s*(?:catalog\\s+)?(?:products?|items?|models?)\\s+(?:and\\s+)?)?(?:suggest\\s+(?:matching|suitable)?\\s*(?:models?|products?|options?)\\s+(?:and\\s+)?)?(?:prepare|create|make|draft)?\\s*(?:a\\s+)?quot(?:e|ation)\\s+(?:for\\s+)?(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})\\b(?!\\s*rooms?\\b).*$`,
      'i',
    );
    const iqm = inlineQuoteQtyRe.exec(work);
    if (iqm?.[1]) {
      const parsed = parseNumToken(iqm[1]);
      if (parsed && new Decimal(parsed).greaterThan(0)) {
        qty = parsed;
        if (iqm[2] && UNIT_TOKEN_RE.test(iqm[2])) unit = iqm[2].toLowerCase();
        work = work.slice(0, iqm.index).trim();
      }
    } else {
      // Strip trailing "... and prepare a quotation" / "... and suggest matching models" meta tails
      work = work
        .replace(
          /(?:\s*(?:,|;|\band\b|&)\s*)(?:find\s+(?:relevant|matching|suitable)?\s*(?:catalog\s+)?(?:items?|products?|models?)\s*(?:and\s+)?)?(?:suggest\s+(?:matching|suitable)?\s*(?:products?|models?|options?)\s*(?:from\s+(?:your|our)\s+catalog\s*)?(?:and\s+)?)?(?:prepare|create|make|generate|draft)\s+(?:a\s+|an\s+|the\s+)?quot(?:e|ation).*$/i,
          '',
        )
        .trim();
    }

    // 1) Inline or trailing explicit quantity phrase: "the quantity would be 200 units", "quantity is 200 pcs", "qty 50"
    const verboseQtyRe = new RegExp(
      `(?:\\b(?:and\\s+)?(?:the\\s+)?(?:qty|quantity|qnty)\\s*(?:would\\s+be|will\\s+be|should\\s+be|is|are|of|:|=|-)?\\s*|\\b(?:with|of)\\s+(?:a\\s+)?(?:qty|quantity)\\s+(?:of\\s+)?)(\\d+(?:,\\d+)*(?:\\.\\d+)?|[a-z]+)(?:\\s*(${UNIT_INLINE_SRC}))?\\b`,
      'i',
    );
    const vqm = verboseQtyRe.exec(work);
    if (vqm?.[1]) {
      const parsed = parseNumToken(vqm[1]);
      if (parsed && new Decimal(parsed).greaterThan(0)) {
        qty = parsed;
        if (vqm[2] && UNIT_TOKEN_RE.test(vqm[2])) unit = vqm[2].toLowerCase();
        work = `${work.slice(0, vqm.index)} ${work.slice(vqm.index + vqm[0].length)}`.replace(/\s+/g, ' ').trim();
      }
    }

    // 2) Leading "<qty> <unit> of <offering>" ("20 units of liquid soap", "200 feet of cable", "2.5 hours of consulting")
    if (qty === null) {
      const leadUnitOfRe = new RegExp(
        `^(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${UNIT_INLINE_SRC})\\s+of\\s+(.+)$`,
        'i',
      );
      const lum = leadUnitOfRe.exec(work);
      if (lum?.[1] && lum[3]) {
        const parsed = parseNumToken(lum[1]);
        if (parsed && new Decimal(parsed).greaterThan(0)) {
          qty = parsed;
          unit = lum[2].toLowerCase();
          work = lum[3].trim();
        }
      }
    }

    // 3) Leading "<qty> <offering>" where offering might end with a service unit like "10 cleaning visits" or "10 air curtains"
    //    Protect single-letter units (m, l, w) ONLY when not part of a hyphenated shape/style descriptor (e.g. "12 L-Shaped", "20 M-Fold").
    if (qty === null) {
      const leadCountRe =
        /^(\d+(?:,\d+)*(?:\.\d+)?)\s+(?!(?:mm|cm|mtrs?|meters?|metres?|ft|feet|ml|ltrs?|liters?|litres?|inch|inches|kw|db)\b|(?:m|l|w)\b(?!-[A-Za-z]))(.+)$/i;
      const lcm = leadCountRe.exec(work);
      if (lcm?.[1] && lcm[2]) {
        const parsed = parseNumToken(lcm[1]);
        if (parsed && new Decimal(parsed).greaterThan(0)) {
          qty = parsed;
          work = lcm[2].trim();
          const tailUnit = /\b(visits?|hours?|hrs?|days?|months?|sessions?|kits?|sets?|boxes?|packs?|units?|pcs?|pieces?)\s*$/i.exec(
            work,
          );
          if (tailUnit?.[1]) unit = tailUnit[1].toLowerCase();
        }
      }
    }

    // 4) Trailing "<qty> qty" or "<qty> units/pcs/hours/visits" ("Silver Soap Dispenser 1100ml 200 units")
    if (qty === null) {
      const trailQtyRe = new RegExp(
        `\\s+(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(qty|quantity|qnty|${UNIT_INLINE_SRC})\\s*$`,
        'i',
      );
      const tqm = trailQtyRe.exec(work);
      if (tqm?.[1] && !/^(?:ml|l|ltrs?|liters?|litres?|mm|cm|m|mtrs?|meters?|metres?|ft|feet)$/i.test(tqm[2])) {
        const parsed = parseNumToken(tqm[1]);
        if (parsed && new Decimal(parsed).greaterThan(0)) {
          qty = parsed;
          if (UNIT_TOKEN_RE.test(tqm[2])) unit = tqm[2].toLowerCase();
          work = work.slice(0, tqm.index).trim();
        }
      }
    }

    const cleanQuery = work.replace(/^[,\s:;.\-]+|[?!.,;\s]+$/g, '').trim();
    if (cleanQuery.length >= 2 && !isNonOfferingConversationalClause(cleanQuery)) {
      out.push({
        query: cleanQuery,
        quantity: qty,
        unit,
        rawSegment: seg,
      });
    }
  }

  // Bind standalone trailing "Quote N units" quantity cleanly to a single extracted offering
  if (trailingQuoteQty && out.length === 1 && out[0].quantity === null) {
    out[0].quantity = trailingQuoteQty;
    if (trailingQuoteUnit && !out[0].unit) out[0].unit = trailingQuoteUnit;
  }

  return out;
}
