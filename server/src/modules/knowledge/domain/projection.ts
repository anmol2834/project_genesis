/**
 * Search projections: the text that gets embedded for an approved entity.
 *
 * - Price and stock values never enter chunk text: they are read from typed
 *   observations, so a price- or stock-only update keeps the same content
 *   hash and does not re-embed.
 * - Buyer projections only use public / buyer-facing entities and facts;
 *   internal-only facts appear in the internal projection only.
 * - Long text is split on paragraph / sentence boundaries; every chunk keeps
 *   its parent headings.
 */
import { createHash } from 'node:crypto';
import { PREPROCESSING_VERSION, type Visibility } from './categories.js';
import { normalizeText } from './values.js';

export interface ProjectionFact {
  fieldKey: string;
  label: string;
  display: string;
  visibility: Visibility;
  qualifier: string | null;
  conditions: Record<string, unknown>;
  evidenceId: string;
}

export interface ProjectionEntity {
  id: string;
  kind: string;
  key: string;
  title: string;
  summary: string;
  visibility: Visibility;
  audience: string;
  language: string;
  familyTitle: string | null;
  aliases: string[];
  attributes: Record<string, unknown>;
  facts: ProjectionFact[];
  evidenceId: string | null;
}

export interface ChunkDraft {
  entityId: string;
  evidenceId: string | null;
  chunkKey: string;
  projection: 'buyer' | 'internal';
  audience: string;
  language: string;
  content: string;
  contentHash: string;
}

/** Commercial values live in observations, not in embedded text. */
const COMMERCIAL_FIELDS = /^(price\.|stock\.|service\.rate$|service\.capacity$|catalog\.price_or_rate$|catalog\.stock_or_area$|offer\.discount_value$|offer\.min_order$|offer\.max_discount$)/;

const KIND_LABEL: Record<string, string> = {
  company_profile: 'Company profile',
  product_family: 'Product family',
  product_variant: 'Product',
  service_offering: 'Service',
  policy_clause: 'Policy clause',
  offer: 'Offer',
  faq: 'FAQ',
  playbook_step: 'Sales playbook step',
  brand_block: 'Template block',
  reference_passage: 'Reference',
};

const MAX_CHUNK_CHARS = 1_800;

export function contentHash(content: string): string {
  return createHash('sha256').update(`${PREPROCESSING_VERSION}\n${normalizeText(content)}`).digest('hex');
}

/** Splits one oversized sentence on whitespace (or hard, for unbroken text). */
function hardSplit(text: string): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_CHUNK_CHARS) {
    const window = rest.slice(0, MAX_CHUNK_CHARS);
    const cut = window.lastIndexOf(' ');
    const at = cut > MAX_CHUNK_CHARS * 0.5 ? cut : MAX_CHUNK_CHARS;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Every piece is at most MAX_CHUNK_CHARS: split on line / sentence ends first,
 * then on whitespace, so no single chunk can exceed the embedding input limit.
 */
export function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const parts: string[] = [];
  let current = '';
  const sentences = text.split(/(?<=[.!?।])\s+|\n+/).flatMap((s) => (s.length > MAX_CHUNK_CHARS ? hardSplit(s) : [s]));
  for (const sentence of sentences) {
    if (current && current.length + 1 + sentence.length > MAX_CHUNK_CHARS) {
      parts.push(current.trim());
      current = '';
    }
    current = current ? `${current}\n${sentence}` : sentence;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function buildChunks(entity: ProjectionEntity): ChunkDraft[] {
  // Emit a separate 'internal' projection ONLY when the entity itself is
  // internal_only OR contains non-commercial internal_only facts. When buyer
  // and internal text would be byte-for-byte identical, emit the 'buyer'
  // chunk once; internal search falls back to 'buyer' chunks for entities
  // without a distinct 'internal' override (buyer search NEVER sees 'internal').
  const hasInternalDiff =
    entity.visibility !== 'internal_only' &&
    entity.facts.some((fact) => !COMMERCIAL_FIELDS.test(fact.fieldKey) && fact.visibility === 'internal_only');
  const projections: Array<'buyer' | 'internal'> =
    entity.visibility === 'internal_only' ? ['internal'] : hasInternalDiff ? ['buyer', 'internal'] : ['buyer'];
  const chunks: ChunkDraft[] = [];
  for (const projection of projections) {
    const facts = entity.facts.filter(
      (fact) => !COMMERCIAL_FIELDS.test(fact.fieldKey) && (projection === 'internal' || fact.visibility !== 'internal_only'),
    );
    const head: string[] = [`${KIND_LABEL[entity.kind] ?? entity.kind}: ${entity.title}`];
    if (entity.familyTitle) head.push(`Family: ${entity.familyTitle}`);
    const headingPath = entity.attributes.headingPath;
    if (Array.isArray(headingPath) && headingPath.length) head.push(`Section: ${headingPath.join(' > ')}`);
    if (entity.aliases.length) head.push(`Also known as: ${entity.aliases.slice(0, 12).map((a) => a.slice(0, 80)).join(', ')}`);

    const lines = facts.map((fact) => {
      const qualifier = fact.qualifier && fact.qualifier !== 'exact' ? ` (${fact.qualifier.replace('_', ' ')})` : '';
      const conditions = Object.entries(fact.conditions ?? {})
        .filter(([k]) => k !== 'appliesToClause' && k !== 'heading')
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join('; ');
      return `${fact.label}: ${fact.display}${qualifier}${conditions ? ` [${conditions}]` : ''}`;
    });
    if (entity.kind === 'brand_block' && entity.attributes.samplePriceNote) {
      lines.push(String(entity.attributes.samplePriceNote));
    }
    const body = lines.join('\n');
    const pieces = splitLong(body);
    pieces.forEach((piece, index) => {
      const content = `${head.join('\n')}\n${piece}`.trim();
      chunks.push({
        entityId: entity.id,
        evidenceId: entity.evidenceId,
        chunkKey: `${entity.kind}:${entity.key}:${projection}:${index}`,
        projection,
        audience: entity.audience,
        language: entity.language,
        content,
        contentHash: contentHash(content),
      });
    });
  }
  return chunks;
}

export function manifestHash(chunks: Array<{ chunkKey: string; contentHash: string }>): string {
  const lines = chunks.map((c) => `${c.chunkKey}=${c.contentHash}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
