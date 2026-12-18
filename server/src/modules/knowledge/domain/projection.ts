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
  factId?: string;
  fieldKey: string;
  label: string;
  display: string;
  visibility: Visibility;
  qualifier: string | null;
  conditions: Record<string, unknown>;
  evidenceId: string;
}

export interface ProjectionCapability {
  label: string;
  role: string;
  polarity: string;
  evidenceId?: string | null;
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
  capabilities?: ProjectionCapability[];
  evidenceId: string | null;
}

export interface ChunkEvidenceLink {
  factId: string | null;
  fieldKey: string | null;
  evidenceId: string;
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
  evidenceLinks: ChunkEvidenceLink[];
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
function hardSplit(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const cut = window.lastIndexOf(' ');
    const at = cut > maxChars * 0.5 ? cut : maxChars;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Every piece is at most maxChars: split on line / sentence ends first,
 * then on whitespace, so no single chunk can exceed the embedding input limit.
 */
export function splitLong(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let current = '';
  const sentences = text.split(/(?<=[.!?।])\s+|\n+/).flatMap((s) => (s.length > maxChars ? hardSplit(s, maxChars) : [s]));
  for (const sentence of sentences) {
    if (current && current.length + 1 + sentence.length > maxChars) {
      parts.push(current.trim());
      current = '';
    }
    current = current ? `${current}\n${sentence}` : sentence;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export type SemanticFacet =
  | 'specifications'
  | 'applications'
  | 'restrictions'
  | 'service_scope'
  | 'details';

const FACET_ORDER: SemanticFacet[] = [
  'service_scope',
  'specifications',
  'applications',
  'restrictions',
  'details',
];

const FACET_HEADINGS: Record<SemanticFacet, string> = {
  service_scope: 'Service scope & delivery',
  specifications: 'Technical specifications',
  applications: 'Applications & compatibility',
  restrictions: 'Restrictions & exclusions',
  details: 'Additional details',
};

function classifyFactFacet(fact: ProjectionFact): SemanticFacet {
  const k = fact.fieldKey.toLowerCase();
  const l = fact.label.toLowerCase();
  if (/exclusion|restrict|limit|warning|prohibit|not_included|not_supported|caution|caveat/.test(k) || /exclusion|restrict|not included|limitation/.test(l)) {
    return 'restrictions';
  }
  if (/compatib|application|use_case|industry|suitable|environment|mounting|install/.test(k) || /compatib|application|suitable|mounting|use case/.test(l)) {
    return 'applications';
  }
  if (k.startsWith('service.') || k.startsWith('order.') || /delivery|lead_time|sla|turnaround|warranty|coverage|area|location|eligibility/.test(k)) {
    return 'service_scope';
  }
  if (k.startsWith('details.') || k.startsWith('attr.') || k.startsWith('product.') || /spec|power|watt|volt|capacity|dimension|size|weight|material|speed|duration|grade|noise|ip_rating/.test(k)) {
    return 'specifications';
  }
  return 'details';
}

interface IndexedLineEntry {
  text: string;
  link: ChunkEvidenceLink | null;
}

/**
 * Splits structured facet lines into token/char-bounded chunks while preserving
 * exact evidence links even when a single long fact spans multiple chunks.
 */
function packLinesIntoChunks(
  entries: IndexedLineEntry[],
  maxBodyChars: number,
): Array<{ text: string; links: ChunkEvidenceLink[] }> {
  if (!entries.length) return [{ text: '', links: [] }];
  const chunks: Array<{ text: string; links: ChunkEvidenceLink[] }> = [];
  let currentLines: string[] = [];
  let currentLen = 0;
  let currentLinks: ChunkEvidenceLink[] = [];

  const flush = () => {
    if (!currentLines.length) return;
    chunks.push({ text: currentLines.join('\n').trim(), links: currentLinks });
    currentLines = [];
    currentLen = 0;
    currentLinks = [];
  };

  for (const entry of entries) {
    if (entry.text.length > maxBodyChars) {
      flush();
      const pieces = splitLong(entry.text, maxBodyChars);
      for (const piece of pieces) {
        chunks.push({
          text: piece,
          links: entry.link ? [entry.link] : [],
        });
      }
      continue;
    }
    const added = currentLen === 0 ? entry.text.length : entry.text.length + 1;
    if (currentLines.length > 0 && currentLen + added > maxBodyChars) {
      flush();
    }
    currentLines.push(entry.text);
    currentLen += currentLines.length === 1 ? entry.text.length : entry.text.length + 1;
    if (entry.link) currentLinks.push(entry.link);
  }
  flush();
  return chunks.length ? chunks : [{ text: '', links: [] }];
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
    const approvedCaps = (entity.capabilities ?? []).filter((c) => c.polarity !== 'excludes');
    const excludedCaps = (entity.capabilities ?? []).filter((c) => c.polarity === 'excludes');
    if (approvedCaps.length) {
      head.push(`Capabilities: ${approvedCaps.slice(0, 10).map((c) => c.label).join(', ')}`);
    }
    if (excludedCaps.length) {
      head.push(`Excludes: ${excludedCaps.slice(0, 6).map((c) => c.label).join(', ')}`);
    }
    const derivedHints = entity.attributes.derivedSearchHints;
    if (Array.isArray(derivedHints) && derivedHints.length) {
      head.push(
        `Search hints (derived, non-authoritative): ${derivedHints
          .slice(0, 8)
          .map((h) => String(h).slice(0, 60))
          .join(', ')}`,
      );
    }

    const byFacet = new Map<SemanticFacet, IndexedLineEntry[]>();
    for (const fact of facts) {
      const qualifier = fact.qualifier && fact.qualifier !== 'exact' ? ` (${fact.qualifier.replace('_', ' ')})` : '';
      const conditions = Object.entries(fact.conditions ?? {})
        .filter(([k]) => k !== 'appliesToClause' && k !== 'heading')
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join('; ');
      const facet = classifyFactFacet(fact);
      const bucket = byFacet.get(facet) ?? [];
      bucket.push({
        text: `${fact.label}: ${fact.display}${qualifier}${conditions ? ` [${conditions}]` : ''}`,
        link: {
          factId: fact.factId ?? null,
          fieldKey: fact.fieldKey,
          evidenceId: fact.evidenceId,
        },
      });
      byFacet.set(facet, bucket);
    }

    const lineEntries: IndexedLineEntry[] = [];
    const activeFacets = FACET_ORDER.filter((f) => (byFacet.get(f)?.length ?? 0) > 0);
    for (const facet of activeFacets) {
      const entries = byFacet.get(facet) ?? [];
      if (activeFacets.length > 1) {
        lineEntries.push({ text: `[${FACET_HEADINGS[facet]}]`, link: null });
      }
      lineEntries.push(...entries);
    }
    if (entity.kind === 'brand_block' && entity.attributes.samplePriceNote) {
      lineEntries.push({ text: String(entity.attributes.samplePriceNote), link: null });
    }

    const headText = head.join('\n').trim();
    const maxBodyChars = Math.max(400, MAX_CHUNK_CHARS - headText.length - 1);
    const packed = packLinesIntoChunks(lineEntries, maxBodyChars);

    packed.forEach((piece, index) => {
      const content = piece.text ? `${headText}\n${piece.text}`.trim() : headText;
      const pieceLinks: ChunkEvidenceLink[] = [];
      const seen = new Set<string>();
      if (entity.evidenceId) {
        seen.add(`entity|${entity.evidenceId}`);
        pieceLinks.push({ factId: null, fieldKey: '_entity', evidenceId: entity.evidenceId });
      }
      for (const link of piece.links) {
        const k = `${link.fieldKey ?? ''}|${link.evidenceId}`;
        if (!seen.has(k)) {
          seen.add(k);
          pieceLinks.push(link);
        }
      }
      for (const cap of entity.capabilities ?? []) {
        if (cap.evidenceId) {
          const k = `capability|${cap.evidenceId}`;
          if (!seen.has(k)) {
            seen.add(k);
            pieceLinks.push({ factId: null, fieldKey: '_capability', evidenceId: cap.evidenceId });
          }
        }
      }
      chunks.push({
        entityId: entity.id,
        evidenceId: entity.evidenceId,
        chunkKey: `${entity.kind}:${entity.key}:${projection}:${index}`,
        projection,
        audience: entity.audience,
        language: entity.language,
        content,
        contentHash: contentHash(content),
        evidenceLinks: pieceLinks,
      });
    });
  }
  return chunks;
}

export function manifestHash(chunks: Array<{ chunkKey: string; contentHash: string }>): string {
  const lines = chunks.map((c) => `${c.chunkKey}=${c.contentHash}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
