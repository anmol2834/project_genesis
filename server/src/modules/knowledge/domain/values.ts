/**
 * Loss-aware value normalization. Every parser returns a state that keeps
 * blank, unknown, explicit zero and invalid apart, and never invents a unit,
 * currency or basis that the source did not state. Amounts are exact decimal
 * strings (decimal.js), never floats.
 */
import { Decimal } from 'decimal.js';

export type ValueState = 'value' | 'zero' | 'blank' | 'unknown' | 'invalid';
export type Qualifier = 'exact' | 'min' | 'typical' | 'up_to' | 'range' | 'approx';
export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP' | 'AED';
export type BillingBasis =
  | 'hourly'
  | 'per_visit'
  | 'per_day'
  | 'fixed_project'
  | 'monthly_retainer'
  | 'per_unit'
  | 'per_sq_ft';

export interface NormalizedValue {
  state: ValueState;
  /** Exact decimal string for numeric types. */
  numeric: string | null;
  rangeMin: string | null;
  rangeMax: string | null;
  minInclusive: boolean | null;
  maxInclusive: boolean | null;
  qualifier: Qualifier | null;
  unit: string | null;
  currency: Currency | null;
  /** True when the currency came from the cell itself (symbol/code). */
  currencyExplicit: boolean;
  basis: BillingBasis | null;
  text: string | null;
  /** Short, human reason when state is invalid/unknown. */
  note: string | null;
  display: string;
}

const UNKNOWN_TOKENS = new Set([
  'na',
  'n/a',
  'n.a.',
  'not applicable',
  'unavailable',
  'not available',
  'discontinued',
  'tbd',
  'tba',
  '?',
  'unknown',
  'not known',
  'on request',
  'poa',
  'price on request',
  'as per actual',
  'as per actuals',
  'nil?',
  'pending',
]);
const BLANK_TOKENS = new Set(['', '-', '--', '—', '–']);
const OUT_OF_STOCK_RE = /^(?:out\s+of\s+stock|oos|no\s+stock|stock\s+out|zero\s+stock|nil\s+stock)$/i;
const CONDITIONAL_MIN_QTY_RE = /(?:if\s+ordered|for|on|above|min(?:imum)?\s*qty\.?)\s*(\d+(?:,\d+)*)\s*\+?\s*(?:units?|pcs?|nos?)?/i;

function empty(display: string): NormalizedValue {
  return {
    state: 'blank',
    numeric: null,
    rangeMin: null,
    rangeMax: null,
    minInclusive: null,
    maxInclusive: null,
    qualifier: null,
    unit: null,
    currency: null,
    currencyExplicit: false,
    basis: null,
    text: null,
    note: null,
    display,
  };
}

/** Classifies a raw cell before type parsing. */
export function preclassify(raw: string | null | undefined): 'blank' | 'unknown' | 'present' {
  const v = (raw ?? '').trim().toLowerCase();
  if (BLANK_TOKENS.has(v)) return 'blank';
  if (UNKNOWN_TOKENS.has(v)) return 'unknown';
  return 'present';
}

const CURRENCY_PATTERNS: Array<[RegExp, Currency]> = [
  [/₹|\brs\.?(?=\s|\d|$)|\binr\b|rupees?/i, 'INR'],
  [/\busd\b|us\$|\$/i, 'USD'],
  [/€|\beur\b|euros?/i, 'EUR'],
  [/£|\bgbp\b/i, 'GBP'],
  [/\baed\b|dirhams?/i, 'AED'],
];

export function detectCurrencyIn(text: string): Currency | null {
  for (const [pattern, currency] of CURRENCY_PATTERNS) {
    if (pattern.test(text)) return currency;
  }
  return null;
}

export function parseCurrencyCode(raw: string): Currency | null {
  const v = raw.trim();
  if (!v) return null;
  return detectCurrencyIn(v) ?? (/^(inr|usd|eur|gbp|aed)$/i.test(v) ? (v.toUpperCase() as Currency) : null);
}

const BASIS_PATTERNS: Array<[RegExp, BillingBasis]> = [
  [/(\/|per\s*|\bp\.?\s*)(hr|hour|hrs|hours)\b|\bhourly\b|\bper[\s_-]?hour\b|\/h\b/i, 'hourly'],
  [/(\/|per\s*)(visit|call)\b|\bper[\s_-]?visit\b|\bvisit\b/i, 'per_visit'],
  [/(\/|per\s*)(day|diem)\b|\bper[\s_-]?day\b|\bdaily\b|\bday rate\b/i, 'per_day'],
  [/\b(fixed|lump\s*sum|project|milestone|turnkey)\b|fixed_milestone|fixed_project/i, 'fixed_project'],
  [/\b(retainer|monthly|per\s*month|\/month|\/mo)\b/i, 'monthly_retainer'],
  [/(\/|per\s*)(sq\.?\s*ft|sqft|square\s*feet)\b/i, 'per_sq_ft'],
  [/(\/|per\s*)(piece|pc|pcs|unit|nos|no\.|each|ea)\b|\bper[\s_-]?unit\b|\bper[\s_-]?piece\b/i, 'per_unit'],
];

export function parseBasis(raw: string | null | undefined): BillingBasis | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  for (const [pattern, basis] of BASIS_PATTERNS) {
    if (pattern.test(v)) return basis;
  }
  return null;
}

/** One numeric token as written in the source, with its optional magnitude word. */
interface NumberToken {
  raw: string;
  magnitude: string | null;
  index: number;
}

const MAGNITUDES: Record<string, number> = {
  k: 3, thousand: 3, thousands: 3,
  lakh: 5, lakhs: 5, lac: 5, lacs: 5,
  crore: 7, crores: 7, cr: 7,
  mn: 6, million: 6, millions: 6,
  bn: 9, billion: 9, billions: 9,
};

/**
 * Numeric tokens in a cell. A leading "-" is a sign only when it does not
 * follow a digit or letter ("2-5" is a range, "M-42" a code). Scientific
 * notation is read only when the exponent is attached to digits, so the "e"
 * in "available" never becomes part of a number.
 */
function numberTokens(text: string, withMagnitude: boolean): NumberToken[] {
  const re = withMagnitude
    ? /(-?)(\d(?:[\d.,]*\d)?)(?:\s*(lakhs?|lacs?|crores?|cr|thousands?|k|mn|millions?|bn|billions?)(?![a-z]))?/gi
    : /(-?)(\d(?:[\d.,]*\d)?)(?:([eE][-+]?\d+)(?![a-zA-Z]))?/g;
  const out: NumberToken[] = [];
  for (const m of text.matchAll(re)) {
    const index = m.index ?? 0;
    const prev = index > 0 ? text[index - 1] : '';
    const sign = m[1] && !/[\p{L}\p{N}]/u.test(prev) ? '-' : '';
    const numberIndex = index + m[1].length;
    if (withMagnitude) out.push({ raw: `${sign}${m[2]}`, magnitude: m[3]?.toLowerCase() ?? null, index: numberIndex });
    else out.push({ raw: `${sign}${m[2]}${m[3] ?? ''}`, magnitude: null, index: numberIndex });
  }
  return out;
}

/** Resolves digit grouping: Indian (1,42,800), international (142,800.50), European (142.800,50). */
function groupedToDecimal(token: string): string | null {
  let v = token;
  const exp = /[eE][-+]?\d+$/.exec(v)?.[0] ?? '';
  if (exp) v = v.slice(0, -exp.length);
  const lastComma = v.lastIndexOf(',');
  const lastDot = v.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) v = v.replace(/\./g, '').replace(',', '.'); // European
    else v = v.replace(/,/g, '');
  } else if (lastComma > -1) {
    // "4,500" / "1,42,800" are grouping; "12,5" (one or two decimals) is a decimal comma.
    const tail = v.slice(lastComma + 1);
    v = /^\d{1,2}$/.test(tail) && v.split(',').length === 2 ? v.replace(',', '.') : v.replace(/,/g, '');
  } else if (v.split('.').length > 2) {
    // "1.42.800": dots used only as grouping.
    if (!/^-?\d{1,3}(\.\d{2,3})+$/.test(v)) return null;
    v = v.replace(/\./g, '');
  }
  try {
    const d = new Decimal(`${v}${exp}`);
    return d.isFinite() ? d.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parses the single number in a cell ("Rs. 500", "Qty. 40", "1,000 units").
 * Returns null when there is no number or more than one ("2 x 500"), so a
 * cell is never silently read as a different amount.
 */
export function parseDecimal(raw: string): string | null {
  const tokens = numberTokens(raw, false);
  if (tokens.length !== 1) return null;
  return groupedToDecimal(tokens[0].raw);
}

function withNumeric(base: NormalizedValue, numeric: string): NormalizedValue {
  return { ...base, numeric, state: new Decimal(numeric).isZero() ? 'zero' : 'value' };
}

const RANGE_RE = /(-?\d[\d,.]*)\s*(?:-|–|—|to|se)\s*(-?\d[\d,.]*)/i;
const MONEY_RANGE_RE = /\d[\d,.]*\s*(?:lakhs?|lacs?|crores?|cr|thousands?|k|mn|millions?|bn|billions?)?\s*(?:-|–|—|\bto\b|\bse\b)\s*(?:₹|rs\.?|inr|usd|us\$|\$|€|eur|£|gbp|aed)?\s*\d/i;

/** "Call for price", "contact us", "negotiable": the source states no amount. */
const MONEY_UNKNOWN_RE =
  /^(?:call|contact|ask|enquire|inquire)(?:\s+us)?(?:\s+for\s+(?:the\s+)?(?:best\s+)?(?:price|rate|quote|pricing))?$|^(?:negotiable|on\s+call|on\s+enquiry|on\s+inquiry|price\s+on\s+call|rate\s+on\s+request|(?:get|request)\s+(?:a\s+)?quote|quote|variable)$/i;

const TAX_RE =
  /\(?\s*(?:\+|plus|incl(?:usive|\.)?|excl(?:usive|\.)?|with|without|w\/o)?\s*(?:of\s+)?(?:@?\s*\d+(?:\.\d+)?\s*%\s*)?\b(?:gst|vat|tax(?:es)?)\b(?:\s*@?\s*\d+(?:\.\d+)?\s*%)?(?:\s*(?:extra|included|inclusive|exclusive|applicable|incl\.?|excl\.?))?\s*\)?/gi;

function taxNote(text: string): string | null {
  if (!/\b(gst|vat|tax(es)?)\b/i.test(text)) return null;
  if (/\b(excl|exclusive|extra|plus|without|w\/o)\b|\+/i.test(text)) return 'Tax excluded (stated in source)';
  if (/\b(incl|inclusive|included|with)\b/i.test(text)) return 'Tax included (stated in source)';
  return 'Tax mentioned in source';
}

function moneyQualifier(lower: string): Qualifier {
  if (/\b(up\s*to|upto|max(imum)?|at most)\b/.test(lower)) return 'up_to';
  if (/\b(onwards?|and above|starting|starts?\s+(at|from)|from|min(imum)?|at least)\b|\d\s*\+\s*$/.test(lower)) return 'min';
  if (/\b(approx(imately)?|around|about|lagbhag|approx\.)\b|~/.test(lower)) return 'approx';
  return 'exact';
}

function scaled(token: NumberToken, fallbackMagnitude: string | null): string | null {
  const value = groupedToDecimal(token.raw);
  if (value === null) return null;
  const word = token.magnitude ?? fallbackMagnitude;
  const power = word ? MAGNITUDES[word] : 0;
  return new Decimal(value).times(new Decimal(10).pow(power ?? 0)).toString();
}

/**
 * Money: amount, currency (only if stated), basis (only if stated), ranges kept.
 * Indian magnitudes (lakh / crore) and "k" are expanded; "onwards" is a floor;
 * tax notes are kept as a note, never folded into the amount; a cell with more
 * than one amount is invalid rather than guessed.
 */
export function parseMoney(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (pre === 'unknown' || MONEY_UNKNOWN_RE.test(display.replace(/[.!]+$/, '').trim())) {
    return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  }
  const currency = detectCurrencyIn(display);
  const basis = parseBasis(display);
  const tax = taxNote(display);
  const base: NormalizedValue = {
    ...empty(display),
    currency,
    currencyExplicit: currency !== null,
    basis,
    qualifier: 'exact',
    note: tax,
  };
  if (/\b(free|no charge|complimentary)\b/i.test(display)) return { ...base, state: 'zero', numeric: '0' };
  const condMatch = CONDITIONAL_MIN_QTY_RE.exec(display);
  const condNote = condMatch
    ? `Conditional price (${condMatch[0].trim()})`
    : /\bunder\s+specified\s+conditions\b|\bsubject\s+to\b/i.test(display)
      ? 'Conditional rate (under specified conditions)'
      : null;
  if (condNote && !base.note) base.note = condNote;
  let work = display
    .replace(TAX_RE, ' ')
    .replace(CONDITIONAL_MIN_QTY_RE, ' ')
    .replace(/\/-\s*$/, '')
    .replace(/(\/|\bper\s+)[a-z. ]+$/i, '')
    .replace(/(\d)\s*L\b/g, '$1 lakh');
  work = work.trim();
  const qualifier = moneyQualifier(work.toLowerCase());
  const tokens = numberTokens(work, true);
  if (!tokens.length) return { ...base, state: 'invalid', note: `"${display}" is not an amount` };
  if (tokens.length === 2 && MONEY_RANGE_RE.test(work)) {
    // "2-5 lakh": a magnitude written once applies to both ends.
    const shared = tokens[1].magnitude ?? tokens[0].magnitude;
    const lo = scaled(tokens[0], tokens[0].magnitude ?? shared);
    const hi = scaled({ ...tokens[1], raw: tokens[1].raw.replace(/^-/, '') }, shared);
    if (lo === null || hi === null) return { ...base, state: 'invalid', note: `"${display}" is not an amount` };
    if (new Decimal(lo).isNegative() || new Decimal(hi).lessThan(lo)) return { ...base, state: 'invalid', note: 'Range is reversed or negative' };
    return { ...base, state: 'value', qualifier: 'range', rangeMin: lo, rangeMax: hi, minInclusive: true, maxInclusive: true, numeric: null };
  }
  if (tokens.length > 1) {
    return { ...base, state: 'invalid', note: `"${display}" has more than one number; split it into separate columns` };
  }
  const numeric = scaled(tokens[0], null);
  if (numeric === null) return { ...base, state: 'invalid', note: `"${display}" is not an amount` };
  if (new Decimal(numeric).isNegative()) return { ...base, state: 'invalid', numeric: null, note: 'Negative amount' };
  return withNumeric({ ...base, qualifier }, numeric);
}

export function parsePercent(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (pre === 'unknown') return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  const numeric = parseDecimal(display);
  if (numeric === null) return { ...empty(display), state: 'invalid', note: `"${display}" is not a percentage` };
  const d = new Decimal(numeric);
  if (d.isNegative() || d.greaterThan(100)) return { ...empty(display), state: 'invalid', note: 'Percentage outside 0–100' };
  return withNumeric({ ...empty(display), unit: '%', qualifier: 'exact' }, numeric);
}

const UNIT_RE = /([a-zA-Z][a-zA-Z.\s/]*)$/;

function canonicalizeMeasure(value: string, unit: string | null): { numeric: string; unit: string | null } {
  if (!unit) return { numeric: value, unit: null };
  const u = unit.trim().toLowerCase().replace(/\.+$/, '');
  const d = new Decimal(value);
  if (u === 'kg' || u === 'kgs' || u === 'kilogram' || u === 'kilograms') {
    return { numeric: d.times(1000).toString(), unit: 'g' };
  }
  if (u === 'l' || u === 'ltr' || u === 'ltrs' || u === 'liter' || u === 'liters' || u === 'litre' || u === 'litres') {
    return { numeric: d.times(1000).toString(), unit: 'ml' };
  }
  if (u === 'cm' || u === 'centimeter' || u === 'centimeters') {
    return { numeric: d.times(10).toString(), unit: 'mm' };
  }
  if (u === 'm' || u === 'mtr' || u === 'mtrs' || u === 'meter' || u === 'meters' || u === 'metre' || u === 'metres') {
    return { numeric: d.times(1000).toString(), unit: 'mm' };
  }
  if (u === 'g' || u === 'gm' || u === 'gms' || u === 'gram' || u === 'grams') return { numeric: value, unit: 'g' };
  if (u === 'ml' || u === 'milliliter' || u === 'millilitre') return { numeric: value, unit: 'ml' };
  if (u === 'mm' || u === 'millimeter' || u === 'millimetre') return { numeric: value, unit: 'mm' };
  return { numeric: value, unit: u };
}

/** Quantities keep their unit and normalize canonical mass/volume/length units; "48" stays 48 with unit null. */
export function parseQuantity(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (OUT_OF_STOCK_RE.test(display)) {
    return { ...empty(display), state: 'zero', numeric: '0', qualifier: 'exact', note: 'Out of stock' };
  }
  if (pre === 'unknown') return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  const base = { ...empty(display), qualifier: 'exact' as Qualifier };
  if (/\b(up\s*to|upto|max(?:imum)?|at most)\b/i.test(display)) base.qualifier = 'up_to';
  else if (/\b(at least|min(?:imum)?|not less than)\b/i.test(display)) base.qualifier = 'min';
  else if (/\b(approx(?:imately)?|around|about)\b|~/i.test(display)) base.qualifier = 'approx';
  const unitMatch = UNIT_RE.exec(display.replace(/\d/g, (d) => d));
  const rawUnit = unitMatch && /\d/.test(display) ? unitMatch[1].trim().toLowerCase() || null : null;
  const range = RANGE_RE.exec(display);
  if (range) {
    const loRaw = parseDecimal(range[1]);
    const hiRaw = parseDecimal(range[2]);
    if (loRaw !== null && hiRaw !== null) {
      const lo = canonicalizeMeasure(loRaw, rawUnit);
      const hi = canonicalizeMeasure(hiRaw, rawUnit);
      return { ...base, state: 'value', qualifier: 'range', rangeMin: lo.numeric, rangeMax: hi.numeric, minInclusive: true, maxInclusive: true, unit: lo.unit };
    }
  }
  const numericRaw = parseDecimal(display);
  if (numericRaw === null) return { ...base, state: 'invalid', note: `"${display}" is not a quantity` };
  if (new Decimal(numericRaw).isNegative()) return { ...base, state: 'invalid', note: 'Negative quantity' };
  const conv = canonicalizeMeasure(numericRaw, rawUnit);
  return withNumeric({ ...base, unit: conv.unit }, conv.numeric);
}

export function parseInteger(raw: string | null | undefined): NormalizedValue {
  const q = parseQuantity(raw);
  if ((q.state === 'value' || q.state === 'zero') && q.numeric !== null && !new Decimal(q.numeric).isInteger()) {
    return { ...q, state: 'invalid', note: `"${q.display}" is not a whole number` };
  }
  return q;
}

const DURATION_UNITS: Array<[RegExp, number]> = [
  [/^(d|day|days|din)$/i, 1440],
  [/^(h|hr|hrs|hour|hours|ghante|ghanta|ghante?)$/i, 60],
  [/^(m|min|mins|minute|minutes)$/i, 1],
];

function unitMinutes(unit: string | undefined, fallback: number | null): number | null {
  if (!unit) return fallback;
  for (const [pattern, minutes] of DURATION_UNITS) if (pattern.test(unit.trim())) return minutes;
  return null;
}

/**
 * Duration in minutes with its qualifier: "minimum 320 min" → min 320,
 * "up to 5 hours" → up_to 300, "typ. 4h" → typical 240, "4-6 h" → range.
 * A bare number needs a unit from the column (defaultUnitMinutes) or it is
 * reported as invalid rather than assumed.
 */
export function parseDuration(raw: string | null | undefined, defaultUnitMinutes: number | null = null): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (pre === 'unknown') return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  const lower = display.toLowerCase();
  let qualifier: Qualifier = 'exact';
  if (/\b(up\s*to|upto|max(imum)?|at most|till)\b|≤|<=/.test(lower)) qualifier = 'up_to';
  // "min" is also the minutes unit: only "min 320", "minimum" or "at least" state a floor.
  else if (/\b(minimum|at least|not less than)\b|\bmin\.?\s*\d|≥|>=|\+$/.test(lower)) qualifier = 'min';
  else if (/\b(typ(ical(ly)?)?|avg|average|nominal|approx(imately)?|around|about|~)\b|~/.test(lower)) qualifier = 'typical';

  // "5h 30m" composite
  const parts = [...lower.matchAll(/(\d+(?:[.,]\d+)?)\s*([a-z]+)/g)];
  const base = { ...empty(display), qualifier, unit: 'min' };
  const range = /(\d+(?:[.,]\d+)?)\s*([a-z]*)\s*(?:-|–|to)\s*(\d+(?:[.,]\d+)?)\s*([a-z]*)/.exec(lower);
  if (range) {
    const factor = unitMinutes(range[4] || range[2] || undefined, defaultUnitMinutes);
    if (factor === null) return { ...base, state: 'invalid', note: 'Duration unit missing' };
    const lo = new Decimal(parseDecimal(range[1]) ?? '0').times(factor).toString();
    const hi = new Decimal(parseDecimal(range[3]) ?? '0').times(factor).toString();
    return { ...base, state: 'value', qualifier: 'range', rangeMin: lo, rangeMax: hi, minInclusive: true, maxInclusive: true };
  }
  if (parts.length > 1 && parts.every((p) => unitMinutes(p[2], null) !== null)) {
    const total = parts.reduce((sum, p) => sum.plus(new Decimal(parseDecimal(p[1]) ?? '0').times(unitMinutes(p[2], 1)!)), new Decimal(0));
    return withNumeric(base, total.toString());
  }
  const single = /(\d+(?:[.,]\d+)?)\s*([a-z]*)/.exec(lower);
  if (!single) return { ...base, state: 'invalid', note: `"${display}" is not a duration` };
  const factor = unitMinutes(single[2] || undefined, defaultUnitMinutes);
  if (factor === null) return { ...base, state: 'invalid', note: 'Duration unit missing' };
  const minutes = new Decimal(parseDecimal(single[1]) ?? '0').times(factor).toString();
  return withNumeric(base, minutes);
}

function validYmd(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Calendar dates. India-first day/month/year; an unambiguous month/day/year
 * ("03/25/2026") is read as such. Impossible dates (31/02) are invalid, and
 * written-out dates keep their calendar day in every server time zone.
 */
export function parseDate(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (pre === 'unknown') return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  let ymd: [number, number, number] | null = null;
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/.exec(display);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(display);
  if (isoMatch) ymd = [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])];
  else if (dmy) {
    const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    ymd = b > 12 && a <= 12 ? [year, a, b] : [year, b, a];
  } else if (/[a-z]/i.test(display) && /\d/.test(display)) {
    // Parsed as a local calendar date: read it back with local components.
    const parsed = new Date(display);
    if (!Number.isNaN(parsed.getTime())) ymd = [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()];
  }
  if (!ymd || !validYmd(...ymd)) {
    return { ...empty(display), state: 'invalid', note: `"${display}" is not a date` };
  }
  return { ...empty(display), state: 'value', text: `${ymd[0]}-${pad(ymd[1])}-${pad(ymd[2])}`, qualifier: 'exact' };
}

export function parseBoolean(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (/^(y|yes|true|1|haan|ha)$/i.test(display)) return { ...empty(display), state: 'value', text: 'true' };
  if (/^(n|no|false|0|nahi)$/i.test(display)) return { ...empty(display), state: 'value', text: 'false' };
  return { ...empty(display), state: 'invalid', note: `"${display}" is not yes/no` };
}

/** Identifiers stay exactly as displayed (leading zeros, dashes, case). */
export function parseIdentifier(raw: string | null | undefined): NormalizedValue {
  const display = (raw ?? '').trim();
  const pre = preclassify(display);
  if (pre === 'blank') return empty(display);
  if (pre === 'unknown') return { ...empty(display), state: 'unknown', note: `Source says "${display}"` };
  return { ...empty(display), state: 'value', text: display };
}

const CP1252_EXTRA_BYTES: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85,
  0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a,
  0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92,
  0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c,
  0x017e: 0x9e, 0x0178: 0x9f,
};

const MOJIBAKE_CUE_RE = /(?:â€[\u0080-\u00bf\u2018-\u203a\u0152-\u017e\u02c6\u02dc]|Ã[\u0080-\u00bf\u0152-\u017e\u02c6\u02dc\u2013-\u203a\u20ac\u2122]|Â[\u00a0-\u00bf])/;

/**
 * Repairs unambiguous UTF-8-decoded-as-Windows-1252 mojibake sequences
 * (e.g. "Ã˜380Ã—H715mm" -> "Ø380×H715mm", "24â€\u009d" -> "24”") without
 * touching valid UTF-8, Devanagari, or currency symbols.
 */
export function repairMojibakeText(value: string): string {
  if (!MOJIBAKE_CUE_RE.test(value)) return value;
  const bytes: number[] = [];
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code <= 0xff) {
      bytes.push(code);
    } else if (CP1252_EXTRA_BYTES[code] !== undefined) {
      bytes.push(CP1252_EXTRA_BYTES[code]);
    } else {
      return value;
    }
  }
  const decoded = Buffer.from(bytes).toString('utf8');
  return decoded.includes('\uFFFD') ? value : decoded;
}

export function parseText(raw: string | null | undefined): NormalizedValue {
  const display = repairMojibakeText((raw ?? '').trim());
  if (BLANK_TOKENS.has(display)) return empty(display);
  return { ...empty(display), state: 'value', text: display };
}

export function parseList(raw: string | null | undefined): NormalizedValue {
  const t = parseText(raw);
  if (t.state !== 'value') return t;
  const items = t.text!.split(/\s*[;|,\n]\s*/).map((s) => s.trim()).filter(Boolean);
  return { ...t, text: items.join('; ') };
}

export function normalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}
