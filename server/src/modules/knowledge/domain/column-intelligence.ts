/**
 * Automatic column mapping: no manual mapping step.
 *
 * 1. Certain rules stay first: an approved template, an exact header alias,
 *    tax-rate columns and empty columns.
 * 2. Every other column is compared with every unused field by a local
 *    multilingual embedding model (header + sample values vs. field label +
 *    synonyms), combined with a value-type check, so a "Brand" column of
 *    company names can never land on a numeric or category field by name alone.
 * 3. A column no field fits becomes a NEW typed field of its own (an attribute
 *    with a stable key), so no data is ever dropped and nothing waits for a
 *    person.
 *
 * Every decision is confident and explained in `question` (kept as a note), so
 * the review screen shows what was decided instead of asking.
 */
import type { StagedRow } from '../parsing/types.js';
import type { RegionColumn } from '../parsing/types.js';
import type { TargetField } from './field-schema.js';
import {
  type ColumnProposal,
  type ValueProfile,
  attributeKeyFor,
  headerHints,
  inferAttributeType,
  uniqueAttributeKeys,
} from './mapping.js';

/** Turns texts into unit-length vectors (cosine = dot product). */
export interface TextEmbedder {
  embed(texts: string[]): Promise<number[][]>;
}

type Proposal = ColumnProposal & { profile: ValueProfile };

/** Decisions that rules make with certainty and the model never overrides. */
const LOCKED_ORIGINS = new Set(['template', 'exact', 'tax_rule', 'empty', 'reviewer']);

/** e5 similarities sit in a narrow band; these were calibrated on real headers. */
export const ACCEPT_SCORE = 0.875;
export const MIN_MARGIN = 0.012;
const RULE_AGREES = 0.03;
/**
 * Fields that shape the catalogue (identity, grouping, prices, stock): a wrong
 * guess regroups or misprices items, so the model needs a clearly higher score.
 */
const STRICT_FIELDS = new Set([
  'product.sku', 'product.name', 'product.family', 'product.variant', 'service.code', 'service.name',
  'catalog.code', 'catalog.name', 'catalog.item_type', 'offer.code', 'faq.question', 'faq.answer',
]);
const STRICT_EXTRA = 0.025;
const scoreNeeded = (field: TargetField) => ACCEPT_SCORE + (STRICT_FIELDS.has(field.key) || field.critical ? STRICT_EXTRA : 0);

/** The header alone carries the meaning; values are judged by `typeFit`. */
export function columnText(col: RegionColumn): string {
  return `query: ${col.headerPath.join(' ').slice(0, 200)}`;
}

/** One text per name a field is known by; a column scores its best match. */
export function fieldTexts(field: TargetField): string[] {
  const names = [field.label, ...field.synonyms.filter((s) => s.length > 1)];
  return [...new Set(names.map((n) => n.replace(/_/g, ' ').toLowerCase()))].slice(0, 16).map((n) => `passage: ${n}`);
}

/**
 * Does the column's content fit the field's value type? Negative = never map;
 * small positive = supporting evidence added to the similarity.
 */
export function typeFit(field: TargetField, p: ValueProfile): number {
  const present = p.total - p.blank - p.unknown;
  if (present === 0) return 0;
  const numeric = p.numeric / present;
  const money = p.withCurrency / present;
  const ids = p.identifierLike / present;
  const unique = p.distinct / present;
  switch (field.type) {
    case 'money':
      return numeric >= 0.6 || money >= 0.6 ? 0.03 : -1;
    case 'quantity':
    case 'integer':
    case 'percent':
      return numeric >= 0.6 ? 0.02 : -1;
    case 'duration':
      return p.durationLike / present >= 0.5 || numeric >= 0.8 ? 0.02 : -1;
    case 'date':
      return p.dateLike / present >= 0.6 ? 0.03 : -1;
    case 'identifier':
      // Codes are mostly distinct; a column repeating a few values is a category, not a code.
      if (unique < 0.5 && present >= 10) return -1;
      return ids >= 0.6 || numeric >= 0.6 ? 0.02 : unique >= 0.9 ? 0 : -1;
    case 'currency':
      return p.samples.every((s) => /^(inr|usd|eur|gbp|aed|₹|\$|€|£|rs\.?)$/i.test(s.trim())) ? 0.03 : -1;
    case 'text':
    case 'longtext':
    case 'list':
      return numeric >= 0.8 ? -1 : 0;
    default:
      return 0;
  }
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

export interface AutoMapResult {
  proposals: Proposal[];
  modelUsed: boolean;
}

/**
 * Resolves every column without a person. `embedder` null = rules only
 * (model unavailable): fuzzy matches that fit their type are kept, the rest
 * become new fields.
 */
export async function autoMapColumns(
  columns: readonly RegionColumn[],
  rows: readonly StagedRow[],
  ruleProposals: readonly Proposal[],
  fields: readonly TargetField[],
  embedder: TextEmbedder | null,
  fieldVectors?: Map<string, number[][]>,
): Promise<AutoMapResult> {
  void rows;
  const out: Proposal[] = ruleProposals.map((p) => ({ ...p }));
  const used = new Set(out.filter((p) => LOCKED_ORIGINS.has(p.origin) && p.targetField).map((p) => p.targetField!));
  const open = out.map((p, i) => (LOCKED_ORIGINS.has(p.origin) ? -1 : i)).filter((i) => i >= 0);
  for (const p of out) {
    if (LOCKED_ORIGINS.has(p.origin)) {
      p.confident = true;
      p.question = null;
    }
  }

  let modelUsed = false;
  const assigned = new Map<number, { field: TargetField; score: number }>();
  if (embedder && open.length) {
    const candidates = fields.filter((f) => !used.has(f.key));
    const missing = candidates.filter((f) => !fieldVectors?.has(f.key));
    const missingTexts = missing.map(fieldTexts);
    const vectors = await embedder.embed([...open.map((i) => columnText(columns[i])), ...missingTexts.flat()]);
    const colVec = new Map(open.map((i, k) => [i, vectors[k]]));
    const fieldVec = new Map(fieldVectors ?? []);
    let cursor = open.length;
    missing.forEach((f, k) => {
      fieldVec.set(f.key, vectors.slice(cursor, cursor + missingTexts[k].length));
      cursor += missingTexts[k].length;
    });
    modelUsed = true;

    const pairs: Array<{ col: number; field: TargetField; score: number; margin: number }> = [];
    for (const i of open) {
      const ruleField = out[i].outcome === 'mapped' ? out[i].targetField : null;
      const scored = candidates
        .map((field) => ({ field, fit: typeFit(field, out[i].profile), sim: Math.max(...fieldVec.get(field.key)!.map((v) => dot(colVec.get(i)!, v))) }))
        .filter((x) => x.fit >= 0)
        // A rule-based near match that also fits the values is supporting evidence.
        .map((x) => ({ field: x.field, score: x.sim + x.fit + (x.field.key === ruleField ? RULE_AGREES : 0) }))
        .sort((a, b) => b.score - a.score);
      if (!scored.length) continue;
      const margin = scored.length > 1 ? scored[0].score - scored[1].score : 1;
      for (const s of scored.slice(0, 3)) pairs.push({ col: i, field: s.field, score: s.score, margin });
    }
    // Best pairs first; each field and each column is used once.
    pairs.sort((a, b) => b.score - a.score);
    for (const pair of pairs) {
      if (assigned.has(pair.col) || used.has(pair.field.key)) continue;
      if (pair.score < scoreNeeded(pair.field)) continue;
      const top = pairs.find((p) => p.col === pair.col);
      // Only the column's own best field, clearly ahead of its runner-up.
      if (top?.field.key !== pair.field.key || pair.margin < MIN_MARGIN) continue;
      assigned.set(pair.col, { field: pair.field, score: pair.score });
      used.add(pair.field.key);
    }
  } else {
    // Rules only: a fuzzy match is kept when its values fit the field's type.
    for (const i of open) {
      const p = out[i];
      const field = fields.find((f) => f.key === p.targetField);
      if (p.outcome === 'mapped' && field && typeFit(field, p.profile) >= 0) {
        assigned.set(i, { field, score: 0 });
        used.add(field.key);
      }
    }
  }

  for (const i of open) {
    const p = out[i];
    const col = columns[i];
    const header = col.headerPath.at(-1) ?? col.display;
    const hit = assigned.get(i);
    const hints = headerHints(header);
    if (hit) {
      out[i] = {
        ...p,
        outcome: 'mapped',
        targetField: hit.field.key,
        attributeKey: null,
        attributeType: null,
        origin: modelUsed ? 'model' : p.origin,
        confident: true,
        currency: hints.currency,
        basis: hints.basis,
        unit: hints.unit,
        question: `Mapped "${header}" to ${hit.field.label} automatically.`,
      };
      continue;
    }
    const present = p.profile.total - p.profile.blank - p.profile.unknown;
    if (present === 0) {
      out[i] = { ...p, outcome: 'ignored', origin: 'empty', confident: true, ignoreReason: 'Column is empty', question: null, targetField: null };
      continue;
    }
    // No standard field fits: the column becomes a new field of its own.
    const type = inferAttributeType(p.profile);
    out[i] = {
      ...p,
      outcome: 'attribute',
      targetField: null,
      origin: 'attribute',
      confident: true,
      attributeKey: p.attributeKey ?? attributeKeyFor(header, col),
      attributeType: p.attributeType ?? type,
      unit: p.unit ?? hints.unit ?? (type === 'duration' ? 'min' : null),
      currency: hints.currency,
      basis: hints.basis,
      question: `"${header}" was saved as a new ${p.attributeType ?? type} field.`,
    };
  }
  uniqueAttributeKeys(out);
  return { proposals: out, modelUsed };
}
