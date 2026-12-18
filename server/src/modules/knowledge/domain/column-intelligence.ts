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
import { z } from 'zod';
import type { AiService } from '../../../infrastructure/ai/ai.service.js';
import type { StagedRow } from '../parsing/types.js';
import type { RegionColumn } from '../parsing/types.js';
import {
  type TargetField,
  fieldPolicyGroup,
  isSensitiveHeader,
  normalizeHeader,
} from './field-schema.js';
import {
  type ColumnProposal,
  type ValueProfile,
  attributeKeyFor,
  detectColumnQualifier,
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
const COMMERCIAL_EXTRA = 0.03;
const COMMERCIAL_MIN_MARGIN = 0.018;

const scoreNeeded = (field: TargetField) => {
  const group = fieldPolicyGroup(field);
  if (group === 'commercial') return ACCEPT_SCORE + COMMERCIAL_EXTRA;
  if (STRICT_FIELDS.has(field.key) || field.critical) return ACCEPT_SCORE + STRICT_EXTRA;
  return ACCEPT_SCORE;
};

const marginNeeded = (field: TargetField) =>
  fieldPolicyGroup(field) === 'commercial' ? COMMERCIAL_MIN_MARGIN : MIN_MARGIN;

/** Base header text (`columnText`) preserved for embedding compatibility. */
export function columnText(col: RegionColumn): string {
  return `query: ${col.headerPath.join(' ').slice(0, 200)}`;
}

/** Enriched Layer-3 column representation combining hierarchy, category, units, samples and neighbors. */
export function enrichedColumnText(
  col: RegionColumn,
  profile: ValueProfile,
  context?: { categorySlug?: string; neighboringHeaders?: readonly string[] },
): string {
  const parts: string[] = [col.headerPath.join(' > ')];
  if (context?.categorySlug) parts.push(`category: ${context.categorySlug}`);
  if (profile.currencies.length) parts.push(`currency: ${profile.currencies.join(',')}`);
  if (profile.units.length) parts.push(`units: ${profile.units.slice(0, 4).join(',')}`);
  if (profile.bases.length) parts.push(`basis: ${profile.bases.slice(0, 3).join(',')}`);
  const present = Math.max(1, profile.total - profile.blank - profile.unknown);
  const typeHint =
    profile.withCurrency / present >= 0.5
      ? 'money'
      : profile.durationLike / present >= 0.5
        ? 'duration'
        : profile.dateLike / present >= 0.6
          ? 'date'
          : profile.numeric / present >= 0.7
            ? 'numeric'
            : profile.identifierLike / present >= 0.5
              ? 'identifier'
              : 'text';
  parts.push(`type: ${typeHint}`);
  if (!isSensitiveHeader(col.headerPath.join(' ')) && profile.samples.length > 0) {
    const safeSamples = profile.samples.filter((s) => s.length <= 40).slice(0, 4);
    if (safeSamples.length) parts.push(`samples: ${safeSamples.join(' | ')}`);
  }
  if (context?.neighboringHeaders?.length) {
    parts.push(`neighbors: ${context.neighboringHeaders.slice(0, 5).join(', ')}`);
  }
  return `query: ${parts.join(' ; ').slice(0, 420)}`;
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

export interface AutoMapOptions {
  categorySlug?: string;
}

/**
 * Resolves every column without a person. `embedder` null = rules only
 * (model unavailable): fuzzy matches that fit their type are kept, the rest
 * become new fields. Ambiguous commercial/drifted/sensitive headers stay
 * unconfident so grouped HITL review can confirm them safely.
 */
export async function autoMapColumns(
  columns: readonly RegionColumn[],
  rows: readonly StagedRow[],
  ruleProposals: readonly Proposal[],
  fields: readonly TargetField[],
  embedder: TextEmbedder | null,
  fieldVectors?: Map<string, number[][]>,
  options: AutoMapOptions = {},
): Promise<AutoMapResult> {
  void rows;
  const out: Proposal[] = ruleProposals.map((p) => ({ ...p }));
  const used = new Set(out.filter((p) => LOCKED_ORIGINS.has(p.origin) && p.targetField).map((p) => p.targetField!));
  const usedQualifiers = new Map<string, Set<string>>();
  for (let idx = 0; idx < out.length; idx += 1) {
    const p = out[idx];
    if (LOCKED_ORIGINS.has(p.origin) && p.targetField) {
      const qual = detectColumnQualifier(columns[idx].headerPath.join(' '), p.profile);
      if (qual) {
        const set = usedQualifiers.get(p.targetField) ?? new Set<string>();
        set.add(qual);
        usedQualifiers.set(p.targetField, set);
      }
    }
  }

  const open = out
    .map((p, i) => (LOCKED_ORIGINS.has(p.origin) || p.sensitive ? -1 : i))
    .filter((i) => i >= 0);
  for (const p of out) {
    if (p.origin === 'tax_rule' || p.origin === 'empty' || p.origin === 'reviewer') {
      p.confident = true;
      p.question = null;
    } else if (LOCKED_ORIGINS.has(p.origin) && p.confident) {
      p.question = null;
    }
  }

  const neighborBonus = (colIndex: number, fieldKey: string): number => {
    const neighborProposals = [out[colIndex - 1], out[colIndex + 1]].filter(Boolean);
    const neighborHeaders = [columns[colIndex - 1], columns[colIndex + 1]]
      .filter(Boolean)
      .map((c) => normalizeHeader(c.headerPath.join(' ')));
    if (fieldKey.startsWith('price.') || fieldKey === 'service.rate' || fieldKey === 'catalog.price_or_rate') {
      if (neighborProposals.some((n) => n.targetField === 'price.currency') || neighborHeaders.some((h) => /\b(currency|curr|ccy|basis)\b/.test(h))) {
        return 0.01;
      }
    }
    if (fieldKey.startsWith('stock.') && neighborHeaders.some((h) => /\b(warehouse|godown|location|depot|sku|code)\b/.test(h))) {
      return 0.008;
    }
    if (fieldKey === 'service.rate' && neighborHeaders.some((h) => /\b(billing|hourly|visit|duration|service)\b/.test(h))) {
      return 0.01;
    }
    return 0;
  };

  let modelUsed = false;
  const assigned = new Map<number, { field: TargetField; score: number; alternatives: string[]; qualifierTag: string | null }>();
  if (embedder && open.length) {
    const candidates = fields.filter(
      (f) => !used.has(f.key) || (fieldPolicyGroup(f) === 'commercial' && f.type === 'money') || f.key.startsWith('stock.'),
    );
    const missing = candidates.filter((f) => !fieldVectors?.has(f.key));
    const missingTexts = missing.map(fieldTexts);
    const baseQueries = open.map((i) => columnText(columns[i]));
    const richQueries = open.map((i) => {
      const neighbors = [columns[i - 1]?.display, columns[i + 1]?.display].filter((x): x is string => Boolean(x));
      return enrichedColumnText(columns[i], out[i].profile, {
        categorySlug: options.categorySlug,
        neighboringHeaders: neighbors,
      });
    });
    const vectors = await embedder.embed([...baseQueries, ...richQueries, ...missingTexts.flat()]);
    const colVec = new Map(open.map((i, k) => [i, vectors[k]]));
    const colRichVec = new Map(open.map((i, k) => [i, vectors[open.length + k]]));
    const fieldVec = new Map(fieldVectors ?? []);
    let cursor = open.length * 2;
    missing.forEach((f, k) => {
      fieldVec.set(f.key, vectors.slice(cursor, cursor + missingTexts[k].length));
      cursor += missingTexts[k].length;
    });
    modelUsed = true;

    const pairs: Array<{
      col: number;
      field: TargetField;
      score: number;
      margin: number;
      alternatives: string[];
      qualifierTag: string | null;
    }> = [];
    for (const i of open) {
      const colHeader = columns[i].headerPath.join(' ');
      if (isSensitiveHeader(colHeader)) continue;
      const qualifier = detectColumnQualifier(colHeader, out[i].profile);
      const ruleField = out[i].outcome === 'mapped' ? out[i].targetField : null;
      const scored = candidates
        .map((field) => {
          const fit = typeFit(field, out[i].profile);
          if (fit < 0) return null;
          const fvs = fieldVec.get(field.key)!;
          const baseSim = Math.max(...fvs.map((v) => dot(colVec.get(i)!, v)));
          const richSim = Math.max(...fvs.map((v) => dot(colRichVec.get(i)!, v)));
          const sim = Math.max(baseSim, richSim * 0.96);
          const ruleBonus = field.key === ruleField ? RULE_AGREES : 0;
          const nBonus = neighborBonus(i, field.key);
          const penalty = used.has(field.key) && !qualifier ? -1 : 0;
          const total = sim + fit + ruleBonus + nBonus + penalty;
          return { field, score: total };
        })
        .filter((x): x is { field: TargetField; score: number } => x !== null && x.score > 0)
        .sort((a, b) => b.score - a.score);
      if (!scored.length) continue;
      const margin = scored.length > 1 ? scored[0].score - scored[1].score : 1;
      const alternatives = scored.slice(1, 3).map((s) => s.field.key);
      for (const s of scored.slice(0, 3)) {
        pairs.push({ col: i, field: s.field, score: s.score, margin, alternatives, qualifierTag: qualifier });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    for (const pair of pairs) {
      if (assigned.has(pair.col)) continue;
      if (used.has(pair.field.key)) {
        const seenQuals = usedQualifiers.get(pair.field.key);
        if (!pair.qualifierTag || !seenQuals || seenQuals.size === 0 || seenQuals.has(pair.qualifierTag)) {
          continue;
        }
      }
      if (pair.score < scoreNeeded(pair.field)) continue;
      const top = pairs.find((p) => p.col === pair.col);
      if (top?.field.key !== pair.field.key || pair.margin < marginNeeded(pair.field)) continue;
      assigned.set(pair.col, {
        field: pair.field,
        score: pair.score,
        alternatives: pair.alternatives,
        qualifierTag: pair.qualifierTag,
      });
      used.add(pair.field.key);
      if (pair.qualifierTag) {
        const set = usedQualifiers.get(pair.field.key) ?? new Set<string>();
        set.add(pair.qualifierTag);
        usedQualifiers.set(pair.field.key, set);
      }
    }
  } else {
    // Rules only: a fuzzy match is kept when its values fit the field's type.
    for (const i of open) {
      const p = out[i];
      const field = fields.find((f) => f.key === p.targetField);
      if (p.outcome === 'mapped' && field && typeFit(field, p.profile) >= 0) {
        assigned.set(i, {
          field,
          score: 0,
          alternatives: [],
          qualifierTag: detectColumnQualifier(columns[i].headerPath.join(' '), p.profile),
        });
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
      const headerNorm = normalizeHeader(col.headerPath.at(-1) ?? header);
      const isAmbiguousHeader = Boolean(hit.field.ambiguous?.some((a) => normalizeHeader(a) === headerNorm));
      const safeFuzzyFallback = !modelUsed && p.origin === 'fuzzy' && !hit.field.critical && !isAmbiguousHeader;
      const confident = !isAmbiguousHeader && (modelUsed || p.confident || safeFuzzyFallback);
      const isRepeatedQualified =
        hit.qualifierTag !== null &&
        out.some((prev, prevIdx) => prevIdx !== i && prev.targetField === hit.field.key);
      if (isRepeatedQualified) {
        out[i] = {
          ...p,
          outcome: 'attribute',
          targetField: null,
          origin: 'attribute',
          confident: true,
          attributeKey: attributeKeyFor(header, col),
          attributeType: hit.field.type,
          unit: hints.unit,
          currency: hints.currency,
          basis: hints.basis,
          qualifierTag: hit.qualifierTag,
          alternatives: [hit.field.key, ...hit.alternatives],
          question: `"${header}" was saved as a new ${hit.field.label} detail (${hit.qualifierTag}).`,
        };
        continue;
      }
      out[i] = {
        ...p,
        outcome: 'mapped',
        targetField: hit.field.key,
        attributeKey: null,
        attributeType: null,
        origin: modelUsed ? 'model' : p.origin,
        confident,
        currency: hints.currency,
        basis: hints.basis,
        unit: hints.unit,
        alternatives: hit.alternatives.length ? hit.alternatives : undefined,
        qualifierTag: hit.qualifierTag ?? undefined,
        question: confident
          ? `Mapped "${header}" to ${hit.field.label} automatically.`
          : p.question ?? `Is column ${col.letter} "${header}" meant to be ${hit.field.label}?`,
      };
      continue;
    }
    const present = p.profile.total - p.profile.blank - p.profile.unknown;
    if (present === 0) {
      out[i] = { ...p, outcome: 'ignored', origin: 'empty', confident: true, ignoreReason: 'Column is empty', question: null, targetField: null };
      continue;
    }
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

const llmDisambiguationItemSchema = z.object({
  columnId: z.string().min(1),
  candidateField: z.string().nullable(),
  alternatives: z.array(z.string()).max(4),
  evidence: z.array(z.string()).max(5),
  contradictions: z.array(z.string()).max(5),
  requiresConfirmation: z.boolean(),
  suggestedQuestion: z.string().max(240),
});

export const llmColumnDisambiguationSchema = z.object({
  decisions: z.array(llmDisambiguationItemSchema),
});

/**
 * Layer 5: Selective schema-validated LLM disambiguation ONLY for unresolved or
 * unconfident columns. Sends sanitized schema descriptions and minimal
 * representative samples; validates output strictly against allowed target fields
 * and observed value types; never auto-confirms commercial ambiguities.
 */
export async function disambiguateColumnsWithLlm(
  ai: AiService | null | undefined,
  columns: ReadonlyArray<{
    columnId: string;
    header: string;
    profile: ValueProfile;
    currentCandidate: string | null;
  }>,
  fields: readonly TargetField[],
): Promise<Array<z.infer<typeof llmDisambiguationItemSchema>>> {
  if (!ai || ai.provider === 'mock' || columns.length === 0) return [];
  const safeCols = columns
    .filter((c) => !isSensitiveHeader(c.header))
    .slice(0, 12)
    .map((c) => ({
      columnId: c.columnId,
      header: c.header.slice(0, 120),
      samples: c.profile.samples.slice(0, 4).map((s) => s.slice(0, 60)),
      currencies: c.profile.currencies,
      units: c.profile.units,
      numericRatio: c.profile.total > 0 ? Number((c.profile.numeric / c.profile.total).toFixed(2)) : 0,
      currentCandidate: c.currentCandidate,
    }));
  if (safeCols.length === 0) return [];

  const allowedKeys = new Set(fields.map((f) => f.key));
  const fieldList = fields.map((f) => `${f.key} (${f.label}, type=${f.type})`).join('\n');
  try {
    const res = await ai.generateStructured({
      schemaName: 'column_disambiguation',
      systemPrompt:
        'You disambiguate uncertain spreadsheet column headers for a multi-tenant catalog schema. ' +
        'Return only valid target field keys from the supplied registry or null if it should stay a custom attr.* detail. ' +
        'Ambiguous pricing/stock headers (Price, Rate, Amount, Cost, Value, Stock, Available, Balance) must keep requiresConfirmation=true.',
      userPrompt: `Allowed target fields:\n${fieldList}\n\nAmbiguous columns:\n${JSON.stringify(safeCols)}`,
      outputSchema: llmColumnDisambiguationSchema,
    });
    const out: Array<z.infer<typeof llmDisambiguationItemSchema>> = [];
    for (const d of res.output.decisions) {
      const col = columns.find((c) => c.columnId === d.columnId);
      if (!col) continue;
      let candidateField = d.candidateField && (allowedKeys.has(d.candidateField) || d.candidateField.startsWith('attr.'))
        ? d.candidateField
        : null;
      if (candidateField && !candidateField.startsWith('attr.')) {
        const tf = fields.find((f) => f.key === candidateField);
        if (!tf || typeFit(tf, col.profile) < 0) candidateField = null;
      }
      out.push({
        columnId: d.columnId,
        candidateField,
        alternatives: d.alternatives.filter((a) => allowedKeys.has(a) || a.startsWith('attr.')),
        evidence: d.evidence,
        contradictions: d.contradictions,
        requiresConfirmation: true,
        suggestedQuestion: d.suggestedQuestion,
      });
    }
    return out;
  } catch {
    return [];
  }
}
