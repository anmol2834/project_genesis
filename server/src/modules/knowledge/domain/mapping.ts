/**
 * Column mapping proposals. Order of evidence:
 *   1. the workspace's approved template for this layout (drift-checked),
 *   2. the Tax & GST ownership rule (tax-rate columns are ignored with reason),
 *   3. exact aliases, 4. whole-word containment, 5. value profile.
 * Anything left becomes a typed workspace attribute (never silently dropped),
 * or is ignored when the column is empty. Each field is proposed once.
 */
import { createHash } from 'node:crypto';
import type { RegionColumn, StagedRow } from '../parsing/types.js';
import {
  isSensitiveHeader,
  normalizeHeader,
  TAX_RATE_HEADERS,
  TAX_RATE_IGNORE_REASON,
  type FieldType,
  type TargetField,
} from './field-schema.js';
import {
  type BillingBasis,
  type Currency,
  detectCurrencyIn,
  parseBasis,
  parseDuration,
  preclassify,
} from './values.js';

export type ColumnOutcome = 'mapped' | 'transform' | 'attribute' | 'ignored' | 'unresolved';
export type ProposalOrigin = 'template' | 'exact' | 'fuzzy' | 'value_profile' | 'tax_rule' | 'empty' | 'attribute' | 'reviewer' | 'model';

export interface ValueProfile {
  total: number;
  blank: number;
  unknown: number;
  numeric: number;
  withCurrency: number;
  durationLike: number;
  dateLike: number;
  identifierLike: number;
  leadingZero: number;
  distinct: number;
  currencies: string[];
  bases: string[];
  units: string[];
  samples: string[];
  anomalies?: string[];
  blankRatio?: number;
  unknownRatio?: number;
  distinctRatio?: number;
  identifierRatio?: number;
  leadingZeroRate?: number;
  numericMin?: string | null;
  numericMax?: string | null;
}

export interface ColumnProposal {
  outcome: ColumnOutcome;
  targetField: string | null;
  origin: ProposalOrigin;
  confident: boolean;
  attributeKey: string | null;
  attributeType: FieldType | null;
  ignoreReason: string | null;
  unit: string | null;
  currency: Currency | null;
  basis: BillingBasis | null;
  question: string | null;
  sensitive?: boolean;
  visibilityOverride?: 'internal_only' | 'buyer_facing';
  alternatives?: string[];
  qualifierTag?: string | null;
}

export interface TemplateDecision {
  headerNorm: string;
  columnOrdinal: number;
  decision: Pick<ColumnProposal, 'outcome' | 'targetField' | 'attributeKey' | 'attributeType' | 'ignoreReason' | 'unit' | 'currency' | 'basis'> & {
    transform?: Record<string, unknown> | null;
  };
  valueProfile: ValueProfile;
}

const NUMERIC_RE = /^[\s₹$€£(+-]*\d[\d,.]*\s*%?\)?$/;
const MONEY_RE = /(₹|\brs\.?|\binr\b|\$|\busd\b|€|\beur\b|£)/i;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,40}$/;

export function profileColumn(rows: readonly StagedRow[], ordinal: number): ValueProfile {
  const profile: ValueProfile = {
    total: 0,
    blank: 0,
    unknown: 0,
    numeric: 0,
    withCurrency: 0,
    durationLike: 0,
    dateLike: 0,
    identifierLike: 0,
    leadingZero: 0,
    distinct: 0,
    currencies: [],
    bases: [],
    units: [],
    samples: [],
    anomalies: [],
    blankRatio: 0,
    unknownRatio: 0,
    distinctRatio: 0,
    identifierRatio: 0,
    leadingZeroRate: 0,
    numericMin: null,
    numericMax: null,
  };
  const distinct = new Set<string>();
  const currencies = new Set<string>();
  const bases = new Set<string>();
  const units = new Set<string>();
  const presentEntries: Array<{ idx: number; value: string; numeric: boolean }> = [];
  let minNum: number | null = null;
  let maxNum: number | null = null;

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
    const row = rows[rowIdx];
    const cell = row.cells.find((c) => c.c === ordinal);
    const value = (cell?.display ?? '').trim();
    profile.total += 1;
    const pre = preclassify(value);
    if (pre === 'blank') {
      profile.blank += 1;
      continue;
    }
    if (pre === 'unknown') {
      profile.unknown += 1;
      continue;
    }
    distinct.add(value);
    const isNum = NUMERIC_RE.test(value);
    if (isNum) {
      profile.numeric += 1;
      const numVal = Number(value.replace(/[₹$€£,\s()%]/g, ''));
      if (Number.isFinite(numVal)) {
        minNum = minNum === null ? numVal : Math.min(minNum, numVal);
        maxNum = maxNum === null ? numVal : Math.max(maxNum, numVal);
      }
    }
    presentEntries.push({ idx: presentEntries.length, value, numeric: isNum });
    if (/^0\d+$/.test(value)) profile.leadingZero += 1;
    if (MONEY_RE.test(value)) {
      profile.withCurrency += 1;
      const currency = detectCurrencyIn(value);
      if (currency) currencies.add(currency);
    }
    const basis = parseBasis(value);
    if (basis) bases.add(basis);
    if (/\d\s*(h|hr|hrs|hours?|min|mins|minutes?|days?)\b/i.test(value)) {
      profile.durationLike += 1;
      const d = parseDuration(value);
      if (d.state === 'value') units.add('min');
    }
    const unit = /\d\s*([a-zA-Z]{1,6})\b/.exec(value)?.[1]?.toLowerCase();
    if (unit) units.add(unit);
    if (/^\d{4}-\d{2}-\d{2}$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(value)) profile.dateLike += 1;
    if (IDENTIFIER_RE.test(value) && /\d/.test(value) && /[A-Za-z-]/.test(value)) profile.identifierLike += 1;
  }

  // Stratified sample selection: head + middle + tail + anomalous formats
  const sampled: string[] = [];
  const addSample = (val: string | undefined) => {
    if (!val || sampled.includes(val) || sampled.length >= 12) return;
    sampled.push(val);
  };
  for (const e of presentEntries.slice(0, 4)) addSample(e.value);
  if (presentEntries.length > 8) {
    const midStart = Math.floor(presentEntries.length / 2) - 2;
    for (const e of presentEntries.slice(midStart, midStart + 4)) addSample(e.value);
  }
  for (const e of presentEntries.slice(-2)) addSample(e.value);

  const present = presentEntries.length;
  const mostlyNumeric = present > 0 && profile.numeric / present >= 0.7;
  const anomalies: string[] = [];
  for (const e of presentEntries) {
    if (anomalies.length >= 3) break;
    if (mostlyNumeric && !e.numeric) anomalies.push(e.value);
    else if (/\b(up\s*to|upto|at\s*least|min(imum)?|approx|call|tbd|n\/a)\b/i.test(e.value)) anomalies.push(e.value);
  }
  for (const a of anomalies.slice(0, 2)) addSample(a);

  profile.samples = sampled;
  profile.anomalies = anomalies;
  profile.distinct = distinct.size;
  profile.blankRatio = profile.total > 0 ? Number((profile.blank / profile.total).toFixed(4)) : 0;
  profile.unknownRatio = profile.total > 0 ? Number((profile.unknown / profile.total).toFixed(4)) : 0;
  profile.distinctRatio = present > 0 ? Number((distinct.size / present).toFixed(4)) : 0;
  profile.identifierRatio = present > 0 ? Number((profile.identifierLike / present).toFixed(4)) : 0;
  profile.leadingZeroRate = present > 0 ? Number((profile.leadingZero / present).toFixed(4)) : 0;
  profile.numericMin = minNum !== null ? String(minNum) : null;
  profile.numericMax = maxNum !== null ? String(maxNum) : null;
  profile.currencies = [...currencies].sort();
  profile.bases = [...bases].sort();
  profile.units = [...units].sort().slice(0, 10);
  return profile;
}

export function detectColumnQualifier(header: string, profile: ValueProfile): string | null {
  const hints = headerHints(header);
  if (hints.currency) return `currency:${hints.currency}`;
  if (profile.currencies.length === 1) return `currency:${profile.currencies[0]}`;
  if (hints.basis) return `basis:${hints.basis}`;
  const wh = /\b(delhi|mumbai|pune|bangalore|bengaluru|chennai|kolkata|hyderabad|ahmedabad|surat|noida|gurgaon|warehouse\s*[a-z0-9]+|godown\s*[a-z0-9]+|depot\s*[a-z0-9]+|hub\s*[a-z0-9]+)\b/i.exec(header);
  if (wh) return `warehouse:${wh[1].toLowerCase()}`;
  const tier = /\b(\d+\s*[-–to]+\s*\d+|\d+\+|tier\s*[a-z0-9]+|moq\s*\d+)\b/i.exec(header);
  if (tier) return `tier:${tier[1].toLowerCase()}`;
  return null;
}

export function layoutFingerprint(categorySlug: string, columns: readonly RegionColumn[]): string {
  const headers = columns.map((col) => normalizeHeader(col.headerPath.join(' / '))).join('|');
  return createHash('sha256').update(`${categorySlug}::${headers}`).digest('hex').slice(0, 32);
}

/** A family of uploads of "the same" file over time (e.g. Rate_Card_Mar26.xlsx → rate card). */
export function sourceFamily(fileName: string): string {
  return (
    fileName
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/, '')
      .replace(/(19|20)\d{2}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|v\d+|\bfinal\b|\bcopy\b|\(\d+\)|\d+/g, ' ')
      .replace(/[^a-z]+/g, ' ')
      .trim() || 'untitled'
  );
}

/** Material change between the profile a template was approved on and now. */
export function profileDrift(approved: ValueProfile, current: ValueProfile): string | null {
  const share = (n: number, p: ValueProfile) => (p.total - p.blank > 0 ? n / (p.total - p.blank) : 0);
  if (Math.abs(share(approved.numeric, approved) - share(current.numeric, current)) > 0.35) return 'values are no longer mostly numbers';
  const newCurrencies = current.currencies.filter((c) => !approved.currencies.includes(c));
  if (newCurrencies.length) return `new currency ${newCurrencies.join(', ')}`;
  const newBases = current.bases.filter((b) => !approved.bases.includes(b));
  if (newBases.length) return `new billing basis ${newBases.join(', ')}`;
  const newUnits = current.units.filter((u) => !approved.units.includes(u));
  if (approved.units.length && newUnits.length) return `new unit ${newUnits.join(', ')}`;
  return null;
}

export function headerHints(header: string): { currency: Currency | null; basis: BillingBasis | null; unit: string | null } {
  const currency = detectCurrencyIn(header);
  const basis = parseBasis(header);
  const unitMatch = /\(([^)]+)\)\s*$/.exec(header) ?? /\[([^\]]+)\]\s*$/.exec(header);
  let unit = unitMatch?.[1]?.trim().toLowerCase() ?? null;
  if (unit && (detectCurrencyIn(unit) || parseBasis(unit))) unit = null;
  return { currency, basis, unit };
}

/** Stable attribute key; a header with no Latin letters falls back to its column letter. */
export function attributeKeyFor(header: string, col: RegionColumn): string {
  const base = normalizeHeader(header.replace(/\(.*?\)|\[.*?\]/g, ' ')).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return `attr.${base || `column_${col.letter.toLowerCase()}`}`.slice(0, 60);
}

/** Two columns never share one attribute key: the second would overwrite the first. */
export function uniqueAttributeKeys(proposals: Array<ColumnProposal | null>): void {
  const seen = new Set<string>();
  for (const p of proposals) {
    if (!p?.attributeKey) continue;
    let key = p.attributeKey;
    for (let n = 2; seen.has(key); n += 1) key = `${p.attributeKey.slice(0, 56)}_${n}`;
    seen.add(key);
    p.attributeKey = key;
  }
}

export function inferAttributeType(profile: ValueProfile): FieldType {
  const present = profile.total - profile.blank - profile.unknown;
  if (present === 0) return 'text';
  if (profile.durationLike / present >= 0.6) return 'duration';
  if (profile.withCurrency / present >= 0.6) return 'money';
  if (profile.dateLike / present >= 0.8) return 'date';
  if (profile.leadingZero > 0) return 'identifier';
  if (profile.numeric / present >= 0.8) return 'quantity';
  return 'text';
}

export interface ProposalContext {
  categorySlug: string;
  fields: readonly TargetField[];
  templates: readonly TemplateDecision[];
  fingerprint: string;
  templateFingerprint: string | null;
}

export function proposeColumns(
  columns: readonly RegionColumn[],
  rows: readonly StagedRow[],
  ctx: ProposalContext,
): Array<ColumnProposal & { profile: ValueProfile }> {
  const used = new Set<string>();
  const profiles = columns.map((col) => profileColumn(rows, col.ordinal));
  const out: Array<(ColumnProposal & { profile: ValueProfile }) | null> = columns.map(() => null);
  const blankProposal = (profile: ValueProfile): ColumnProposal & { profile: ValueProfile } => ({
    outcome: 'unresolved',
    targetField: null,
    origin: 'fuzzy',
    confident: false,
    attributeKey: null,
    attributeType: null,
    ignoreReason: null,
    unit: null,
    currency: null,
    basis: null,
    question: null,
    profile,
  });

  // 1. Approved template for the same layout (or same header in this category).
  columns.forEach((col, i) => {
    const header = col.headerPath.at(-1) ?? col.display;
    const headerNorm = normalizeHeader(col.headerPath.join(' / '));
    // A header with no readable text identifies nothing: never reuse a decision for it.
    if (!headerNorm) return;
    if (isSensitiveHeader(header)) return;
    const template =
      ctx.templates.find((t) => ctx.templateFingerprint === ctx.fingerprint && t.columnOrdinal === col.ordinal && t.headerNorm === headerNorm) ??
      ctx.templates.find((t) => t.headerNorm === headerNorm);
    if (!template) return;
    const d = template.decision;
    if (d.targetField && used.has(d.targetField)) return;
    if (d.targetField && !ctx.fields.some((field) => field.key === d.targetField)) return;
    const drift = profileDrift(template.valueProfile, profiles[i]);
    const targetObj = ctx.fields.find((field) => field.key === d.targetField);
    const bareHeaderNorm = normalizeHeader(header.replace(/\(.*?\)|\[.*?\]/g, ' '));
    const isAmbiguous = Boolean(targetObj?.ambiguous?.map(normalizeHeader).includes(bareHeaderNorm));
    if (d.targetField) used.add(d.targetField);
    out[i] = {
      ...blankProposal(profiles[i]),
      outcome: d.outcome,
      targetField: d.targetField,
      attributeKey: d.attributeKey,
      attributeType: d.attributeType,
      ignoreReason: d.ignoreReason,
      unit: d.unit,
      currency: d.currency,
      basis: d.basis,
      origin: 'template',
      confident: drift === null && !isAmbiguous,
      question: drift
        ? `You approved this mapping before, but ${drift}. Confirm it still applies.`
        : isAmbiguous
          ? `Column "${header}" was mapped from a previous template; confirm its commercial meaning still applies.`
          : null,
    };
  });

  // 2-4. Sensitive isolation, tax rule, exact aliases, containment.
  columns.forEach((col, i) => {
    if (out[i]) return;
    const header = col.headerPath.at(-1) ?? col.display;
    const profile = profiles[i];
    const present = profile.total - profile.blank - profile.unknown;
    if (present > 0 && isSensitiveHeader(header)) {
      const type = inferAttributeType(profile);
      const hints = headerHints(header);
      out[i] = {
        ...blankProposal(profile),
        outcome: 'attribute',
        origin: 'attribute',
        confident: false,
        sensitive: true,
        visibilityOverride: 'internal_only',
        attributeKey: attributeKeyFor(header, col),
        attributeType: type,
        unit: hints.unit,
        currency: hints.currency,
        basis: hints.basis,
        question: `"${header}" looks like internal or cost data and was kept internal-only until reviewed.`,
      };
    }
  });
  for (const exact of [true, false]) {
    columns.forEach((col, i) => {
      if (out[i]) return;
      const header = col.headerPath.at(-1) ?? col.display;
      const h = normalizeHeader(header.replace(/\(.*?\)|\[.*?\]/g, ' '));
      if (!h) return;
      if (exact && TAX_RATE_HEADERS.includes(h)) {
        out[i] = {
          ...blankProposal(profiles[i]),
          outcome: 'ignored',
          origin: 'tax_rule',
          confident: true,
          ignoreReason: TAX_RATE_IGNORE_REASON,
        };
        return;
      }
      for (const field of ctx.fields) {
        if (used.has(field.key)) continue;
        const synonyms = field.synonyms.map(normalizeHeader);
        const hit = exact
          ? synonyms.includes(h)
          : synonyms.some((s) => s.length >= 3 && (` ${h} `.includes(` ${s} `) || ` ${s} `.includes(` ${h} `)));
        if (!hit) continue;
        const ambiguous = field.ambiguous?.map(normalizeHeader).includes(h) ?? false;
        const hints = headerHints(header);
        used.add(field.key);
        out[i] = {
          ...blankProposal(profiles[i]),
          outcome: 'mapped',
          targetField: field.key,
          origin: exact ? 'exact' : 'fuzzy',
          confident: exact && !ambiguous,
          currency: hints.currency,
          basis: hints.basis,
          unit: hints.unit,
          question:
            exact && !ambiguous
              ? null
              : `Matched "${header}" to ${field.label}. Confirm it, or choose another field.`,
        };
        return;
      }
    });
  }

  // 5. Value profile for what is still open.
  columns.forEach((col, i) => {
    if (out[i]) return;
    const profile = profiles[i];
    const header = col.headerPath.at(-1) ?? col.display;
    const present = profile.total - profile.blank - profile.unknown;
    if (present === 0) {
      out[i] = { ...blankProposal(profile), outcome: 'ignored', origin: 'empty', confident: true, ignoreReason: 'Column is empty' };
      return;
    }
    const hints = headerHints(header);
    const type = inferAttributeType(profile);
    out[i] = {
      ...blankProposal(profile),
      outcome: 'attribute',
      origin: 'attribute',
      confident: false,
      attributeKey: attributeKeyFor(header, col),
      attributeType: type,
      unit: hints.unit ?? (type === 'duration' ? 'min' : null),
      currency: hints.currency,
      basis: hints.basis,
      question: `"${header}" is kept as a ${type} detail. Map it to a standard field if it is one.`,
    };
  });

  uniqueAttributeKeys(out);
  return out.map((proposal, i) => proposal ?? blankProposal(profiles[i]));
}
