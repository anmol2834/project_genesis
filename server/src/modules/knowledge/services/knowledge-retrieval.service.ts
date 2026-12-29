/**
 * Retrieval core: typed, workspace-scoped, access-controlled queries for
 * workspace chat, RFQ batch resolution, and quoting consumers.
 *
 * Invariants:
 *  - Every query filters by workspace_id AND runs inside DatabaseService.withTenant.
 *  - Reads only ACTIVE entities of LIVE (deleted_at IS NULL) sources.
 *  - Buyer projection NEVER returns internal_only sources, entities, facts,
 *    observations, capabilities, or chunks.
 *  - Prices and stock always come from typed commercial observations (Decimal),
 *    never from vector chunks.
 *  - Lexical, exact, typed SQL, and capability routes are completely decoupled
 *    from embedding generation so an embedding outage never breaks them.
 *  - Entity-level weighted 1-based RRF collapses duplicate chunks per entity
 *    within each route group; absent routes contribute 0.
 *  - Active-evidence rehydration prevents superseded/withdrawn v1 claims from
 *    leaking during index lag.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql, type SQL } from 'drizzle-orm';
import { SingleflightMap } from '../../../common/utils/resilience.js';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { CacheService } from '../../../infrastructure/cache/cache.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import {
  BUILTIN_MEASURES,
  evaluateMeasureFact,
  fromWorkspaceMeasureRow,
  type MeasureDefinitionSpec,
  type MeasureEvaluationResult,
  type MeasurePredicate,
} from '../domain/measure-registry.js';
import {
  type PriceObservationCandidate,
  selectEligiblePriceObservations,
} from '../../pricing/dto/pricing.contracts.js';
import { queryVariants } from '../domain/transliterate.js';
import {
  analyzeRequestedDemand,
  expandQuerySynonymsForSearch,
  extractCoreLexicalPhrases,
  verifyCandidateRelevance,
} from '../domain/relevance-verifier.js';
import {
  buildIdentifierLookupVariants,
  decideIdentifierMatch,
  normalizeCompoundWords,
  type IdentifierCandidate,
} from '../domain/identifier-fuzzy.js';
import { type BillingBasis, type Currency, normalizeText, parseDuration } from '../domain/values.js';
import { one, q, slices, textArray, type Tx, uuidArray } from '../knowledge.db.js';
import {
  type CapabilityDiscoveryHit,
  type CapabilityDiscoveryResult,
  type CapabilityRole,
  inferOfferingRole,
  KnowledgeCapabilityService,
} from './knowledge-capability.service.js';

export type Projection = 'buyer' | 'internal';

export type RetrievalRouteName = 'exact' | 'typed_sql' | 'capability' | 'lexical' | 'semantic' | 'related';

export interface RouteOutcome {
  route: RetrievalRouteName;
  status: 'ok' | 'empty' | 'degraded' | 'error' | 'skipped';
  hitCount: number;
  durationMs: number;
  safeError: string | null;
}

export interface RehydratedFact {
  factId: string;
  fieldKey: string;
  valueState: string;
  valueText: string | null;
  valueNumeric: string | null;
  rangeMin: string | null;
  rangeMax: string | null;
  qualifier: string | null;
  unit: string | null;
  currency: string | null;
  basis: string | null;
  conditions: Record<string, unknown>;
  visibility: string;
  evidenceId: string;
  sourceVersionId: string;
}

export interface RehydratedObservation {
  id: string;
  kind: string;
  valueState: string;
  amount: string | null;
  currency: string | null;
  quantity: string | null;
  unit: string | null;
  basis: string | null;
  scope: string | null;
  location: string | null;
  minQuantity: string | null;
  reservationsDeducted: boolean | null;
  validFrom: string | null;
  validTo: string | null;
  observedAt: string;
  visibility: string;
  evidenceId: string;
  sourceVersionId: string;
}

export interface DiscoveryCandidate {
  entityId: string | null;
  entityKind: string | null;
  code: string | null;
  title: string | null;
  categorySlug: string | null;
  sourceId: string | null;
  sourceVersionId: string | null;
  visibility: string | null;
  score: number;
  routes: Partial<Record<RetrievalRouteName, number>>;
  contentSnippets: string[];
  evidenceIds: string[];
  chunkIds: string[];
  indexLag: boolean;
  capabilities: Array<{
    conceptKey: string;
    conceptLabel: string;
    role: CapabilityRole;
    polarity: string;
    conditions: Record<string, unknown>;
    evidenceId: string;
  }>;
  facts: RehydratedFact[];
  observations: RehydratedObservation[];
}

export interface DiscoverResult {
  model: string;
  queryVariants: string[];
  routes: RouteOutcome[];
  recoveryApplied: boolean;
  recoveryReason: string | null;
  capabilityStatus: 'mapped' | 'unmapped' | 'skipped';
  matchedConcepts: Array<{ conceptId: string; conceptKey: string; label: string; score: number; matchedPhrase: string }>;
  candidates: DiscoveryCandidate[];
  sourceVersions: string[];
  degraded: boolean;
}

const STALE_PRICE_DAYS = 90;
/** Batch size for bulk trigram lookup — all unresolved items are processed in waves of 500 (never truncated!). */
const BULK_FUZZY_BATCH = 500;
const BASE_LEXICAL_BUDGET = 40;
const BASE_SEMANTIC_BUDGET = 60;
const MAX_LEXICAL_BUDGET = 250;
const MAX_SEMANTIC_BUDGET = 300;
const MAX_DIVERSE_CANDIDATES = 24;
const RRF_K = 60;

export function computeAdaptiveRetrievalBudgets(input: {
  k: number;
  constraintSelectivity?: 'low' | 'medium' | 'high';
  isRecoveryPass?: boolean;
}): { lexical: number; semantic: number; capability: number } {
  const multiplier = input.constraintSelectivity === 'high' ? 2.5 : input.constraintSelectivity === 'medium' ? 1.6 : 1.0;
  const recoveryBoost = input.isRecoveryPass ? 1.75 : 1.0;
  const lexical = Math.min(
    MAX_LEXICAL_BUDGET,
    Math.max(BASE_LEXICAL_BUDGET, Math.round(input.k * 2 * multiplier * recoveryBoost)),
  );
  const semantic = Math.min(
    MAX_SEMANTIC_BUDGET,
    Math.max(BASE_SEMANTIC_BUDGET, Math.round(input.k * 2.5 * multiplier * recoveryBoost)),
  );
  const capability = Math.min(120, Math.max(MAX_DIVERSE_CANDIDATES, Math.round(input.k * 1.5 * recoveryBoost)));
  return { lexical, semantic, capability };
}
const ROUTE_WEIGHTS: Record<RetrievalRouteName, number> = {
  exact: 3.0,
  capability: 2.2,
  typed_sql: 2.0,
  lexical: 1.5,
  semantic: 1.4,
  related: 0.8,
};

/** Entity is live and visible to the projection. */
const liveEntity = (alias: string, projection: Projection): SQL =>
  sql.raw(
    `${alias}.status = 'active' AND EXISTS (SELECT 1 FROM knowledge_sources ls WHERE ls.workspace_id = ${alias}.workspace_id AND ls.id = ${alias}.owner_source_id AND ls.deleted_at IS NULL AND ls.active_version_id IS NOT NULL)` +
      (projection === 'buyer' ? ` AND ${alias}.visibility <> 'internal_only'` : ''),
  );

const obsVisible = (alias: string, projection: Projection): SQL =>
  sql.raw(projection === 'buyer' ? `${alias}.visibility <> 'internal_only'` : 'true');

export interface Cursor {
  amount?: string;
  key: string;
  id: string;
}

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decodeCursor = (s?: string | null): Cursor | null => {
  if (!s) return null;
  try {
    return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Cursor;
  } catch {
    return null;
  }
};

/** Normalizes Unicode dashes/hyphens and whitespace while preserving leading zeros and case-insensitive code structure. */
export function normalizeIdentifierCode(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

export interface WorkspaceOfferingFamily {
  family: string;
  count: number;
  sampleTitle: string;
}

export interface WorkspaceKnowledgeProfile {
  workspaceId: string;
  projection: Projection;
  categories: Array<{ categorySlug: string; sourceCount: number; entityCount: number; chunkCount: number }>;
  catalogCategories: Array<{ name: string; count: number }>;
  /** Data-driven distinct offering families clustered automatically from this workspace's active catalog titles/codes. */
  offeringFamilies?: WorkspaceOfferingFamily[];
  /** Representative offering archetypes sampled across distinct categories (scales to 100k+ rows via bounded index scan). */
  sampleOfferings?: Array<{ category: string | null; title: string; kind: string }>;
  brands: string[];
  entityKinds: Array<{ kind: string; count: number }>;
  nonCatalogTitles: Array<{ categorySlug: string; kind: string; title: string }>;
}

const FAMILY_NOISE_TOKENS = new Set([
  'with', 'for', 'and', 'the', 'in', 'of', 'to', 'by', 'on', 'at', 'from', 'without', 'not', 'included',
  'black', 'white', 'silver', 'gold', 'rose', 'rosegold', 'bronze', 'copper', 'chrome', 'grey', 'gray', 'ivory', 'brown', 'blue', 'red', 'green', 'yellow',
  'matte', 'matt', 'glossy', 'satin', 'polished', 'brushed', 'finish', 'plated', 'coated', 'color', 'colour',
  'size', 'height', 'width', 'weight', 'length', 'capacity', 'warranty', 'year', 'years', 'battery', 'adapter', 'operated', 'operator', 'power',
  'left', 'right', 'side', 'use', 'type', 'model', 'series', 'new', 'heavy', 'duty', 'standard', 'normal', 'logo', 'only',
  'ss', 'ss304', '304', 'ss202', '202', 'abs', 'pvc', 'stainless', 'steel', 'plastic', 'wood', 'wooden', 'cherry', 'lotus', 'glass', 'brass', 'aluminum', 'aluminium',
  'ac', 'dc', 'led', 'pcs', 'unit', 'units', 'set', 'sets', 'ltr', 'liter', 'litre', 'ml', 'mm', 'cm', 'mtr', 'inch', 'kg', 'watt',
]);

function cleanRepresentativeOfferingTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\([^)]{2,80}\)/g, ' ')
    .replace(/\b(?:size|height|width|weight|belt\s+length|warranty)\s*[:=-]?\s*[^,;]+/gi, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mm|cm|m|mtrs?|inch|in|ml|l|ltrs?|liters?|litres?|w|kw|kg|g|db|x\d+(?:x\d+)?)\b/gi, ' ')
    .replace(/\b(?:with\s+[a-z0-9]+\s+logo)\b/gi, ' ')
    .replace(/\s*[-–—/|,]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts up to `maxFamilies` distinct offering families purely from an isolated
 * workspace's active catalog rows (zero industry hardcoding). Works even when an
 * uploaded spreadsheet puts generic ERP labels like "Finish Goods" in its Category column.
 */
export function extractWorkspaceOfferingFamilies(
  rows: Array<{ code: string; title: string; kind: string }>,
  maxFamilies = 65,
): WorkspaceOfferingFamily[] {
  const clusters = new Map<
    string,
    {
      count: number;
      cleanTitles: string[];
      tokenFreq: Map<string, number>;
    }
  >();

  for (const row of rows) {
    const rawTitle = (row.title ?? '').trim();
    if (!rawTitle || rawTitle.length < 2) continue;
    const clean = cleanRepresentativeOfferingTitle(rawTitle) || rawTitle;
    const lowerTokens = clean
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !/^\d+$/.test(t));
    const coreTokens = lowerTokens.filter((t) => !FAMILY_NOISE_TOKENS.has(t));

    // Cluster key: clean ERP alphabetic SKU prefix (e.g. "DAHD", "DSDR", "DMMR", "SVC-WEB") when present,
    // otherwise core normalized title signature (first 2 + last 1 core tokens).
    const codeClean = (row.code ?? '').trim().toUpperCase();
    const alphaPrefixMatch = /^([A-Z]{3,6})(?:\d|[-_/]\d)/.exec(codeClean);
    let clusterKey: string;
    if (alphaPrefixMatch?.[1]) {
      clusterKey = `sku:${alphaPrefixMatch[1]}`;
    } else if (coreTokens.length >= 2) {
      const head = coreTokens.slice(0, 2).join(' ');
      const tail = coreTokens[coreTokens.length - 1];
      clusterKey = tail !== coreTokens[1] && tail !== coreTokens[0] ? `txt:${head}|${tail}` : `txt:${head}`;
    } else if (coreTokens.length === 1) {
      clusterKey = `txt:${coreTokens[0]}`;
    } else {
      clusterKey = `txt:${lowerTokens.slice(0, 3).join(' ') || rawTitle.toLowerCase().slice(0, 30)}`;
    }

    let bucket = clusters.get(clusterKey);
    if (!bucket) {
      bucket = { count: 0, cleanTitles: [], tokenFreq: new Map() };
      clusters.set(clusterKey, bucket);
    }
    bucket.count += 1;
    if (bucket.cleanTitles.length < 12) bucket.cleanTitles.push(clean);
    const seenInRow = new Set<string>();
    for (const tok of coreTokens) {
      if (seenInRow.has(tok)) continue;
      seenInRow.add(tok);
      bucket.tokenFreq.set(tok, (bucket.tokenFreq.get(tok) ?? 0) + 1);
    }
  }

  // Merge clusters that resolved to the exact same canonical family label
  const mergedByLabel = new Map<string, WorkspaceOfferingFamily>();
  for (const bucket of clusters.values()) {
    // Pick the cleanest concise title (preferring 2-7 words without noisy suffixes)
    const sortedTitles = [...bucket.cleanTitles].sort((a, b) => {
      const aw = a.split(/\s+/).length;
      const bw = b.split(/\s+/).length;
      const aIdeal = aw >= 2 && aw <= 6 ? 0 : 1;
      const bIdeal = bw >= 2 && bw <= 6 ? 0 : 1;
      if (aIdeal !== bIdeal) return aIdeal - bIdeal;
      return a.length - b.length;
    });
    const bestSample = (sortedTitles[0] ?? '').slice(0, 68).trim();
    if (!bestSample) continue;
    const mergeKey = bestSample.toLowerCase();
    const existing = mergedByLabel.get(mergeKey);
    if (existing) {
      existing.count += bucket.count;
    } else {
      mergedByLabel.set(mergeKey, {
        family: bestSample,
        count: bucket.count,
        sampleTitle: bestSample,
      });
    }
  }

  return [...mergedByLabel.values()]
    .sort((a, b) => b.count - a.count || a.family.localeCompare(b.family))
    .slice(0, maxFamilies);
}

/**
 * Formats an isolated workspace's knowledge profile into a compact, prompt-safe
 * summary (~500-850 tokens) for the schema-constrained intent planner so AI #1
 * knows EVERY product/service family uploaded in this organization's catalog.
 */
export function formatWorkspaceKnowledgeProfileForPrompt(
  profile: WorkspaceKnowledgeProfile | null | undefined,
): string | null {
  if (!profile) return null;
  const lines: string[] = [];
  if (profile.categories.length > 0) {
    lines.push(
      `Uploaded knowledge categories: ${profile.categories
        .map((c) => `${c.categorySlug} (${c.entityCount} items, ${c.chunkCount} indexed chunks)`)
        .join('; ')}`,
    );
  } else {
    lines.push('Uploaded knowledge categories: none yet.');
  }
  if (profile.offeringFamilies && profile.offeringFamilies.length > 0) {
    lines.push(
      `Distinct product/service families in this workspace (${profile.offeringFamilies.length} families): ${profile.offeringFamilies
        .slice(0, 65)
        .map((f) => `${f.family} (${f.count})`)
        .join(', ')}`,
    );
  }
  if (profile.catalogCategories.length > 0) {
    lines.push(
      `Catalog category tags: ${profile.catalogCategories
        .slice(0, 40)
        .map((c) => `${c.name} (${c.count})`)
        .join(', ')}`,
    );
  }
  if ((!profile.offeringFamilies || profile.offeringFamilies.length === 0) && profile.sampleOfferings && profile.sampleOfferings.length > 0) {
    lines.push(
      `Representative offerings across categories: ${profile.sampleOfferings
        .slice(0, 24)
        .map((o) => (o.category ? `[${o.category}] ${o.title}` : o.title))
        .join('; ')}`,
    );
  }
  if (profile.brands.length > 0) {
    lines.push(`Catalog brands: ${profile.brands.slice(0, 10).join(', ')}`);
  }
  if (profile.nonCatalogTitles.length > 0) {
    lines.push(
      `Company/Policy/FAQ/Offer topics available: ${profile.nonCatalogTitles
        .slice(0, 12)
        .map((t) => `[${t.categorySlug}] ${t.title}`)
        .join('; ')}`,
    );
  }
  return lines.join('\n');
}

@Injectable()
export class KnowledgeRetrievalService {
  private readonly logger = new Logger(KnowledgeRetrievalService.name);
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly profileCache = new Map<string, CacheEntry<WorkspaceKnowledgeProfile>>();
  private readonly profileInFlight = new SingleflightMap<WorkspaceKnowledgeProfile>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly fingerprintCache = new Map<string, { fp: string; expiresAt: number }>();
  private readonly fingerprintInFlight = new SingleflightMap<string>();
  private readonly workspaceEpoch = new Map<string, number>();
  private readonly cacheMaxEntries = 400;
  private readonly cacheTtlMs = 20_000;
  private readonly profileTtlMs = 180_000;
  private readonly fingerprintTtlMs = 2_000;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(KnowledgeCapabilityService) private readonly capabilities: KnowledgeCapabilityService,
    @Optional() @Inject(CacheService) private readonly redisCache?: CacheService,
  ) {}

  private run<T>(ws: string, fn: (tx: Tx) => Promise<T>) {
    return this.database.withTenant(ws, fn);
  }

  /** Invalidates all cached retrieval results & advances the workspace epoch immediately. */
  invalidateWorkspaceCache(ws: string): void {
    this.workspaceEpoch.set(ws, (this.workspaceEpoch.get(ws) ?? 0) + 1);
    this.fingerprintCache.delete(ws);
    const prefix = `${ws}|`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
    for (const key of this.profileCache.keys()) {
      if (key.startsWith(prefix)) this.profileCache.delete(key);
    }
    // Evict L2 Redis profile cache across all horizontal API replicas (non-blocking)
    void this.redisCache?.del(`wkprof:v1:${ws}:buyer`, `wkprof:v1:${ws}:internal`).catch(() => undefined);
  }

  /**
   * Builds a compact, strictly tenant- and audience-isolated summary of what
   * exists in this workspace's pgvector & structured knowledge base so the
   * intent planner understands the organization's exact categories, brands,
   * policies, and FAQs before planning retrieval.
   */
  async getWorkspaceKnowledgeProfile(
    ws: string,
    projection: Projection,
  ): Promise<WorkspaceKnowledgeProfile> {
    const cacheKey = `${ws}|${projection}`;
    const now = Date.now();
    const cached = this.profileCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    // Coalesce concurrent cache misses for the same workspace+projection into a single DB/Redis fetch
    // so 500 simultaneous chats don't trigger 500 identical 7-query profile scans (thundering herd).
    return this.profileInFlight.run(cacheKey, async () => {
      const rechecked = this.profileCache.get(cacheKey);
      if (rechecked && rechecked.expiresAt > Date.now()) {
        return rechecked.value;
      }

      const redisKey = `wkprof:v1:${ws}:${projection}`;
      if (this.redisCache) {
        const l2 = await this.redisCache.getJson<WorkspaceKnowledgeProfile>(redisKey);
        if (l2 && l2.workspaceId === ws && l2.projection === projection) {
          if (this.profileCache.size >= 200) {
            const oldest = this.profileCache.keys().next().value;
            if (oldest) this.profileCache.delete(oldest);
          }
          this.profileCache.set(cacheKey, { expiresAt: Date.now() + this.profileTtlMs, value: l2 });
          return l2;
        }
      }

      const projectionFilter = this.projectionChunkFilter(projection);
      const visFilter = projection === 'buyer' ? sql`AND s.visibility <> 'internal_only'` : sql``;
      const entVisFilter = projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``;

      const profile = await this.run(ws, async (tx) => {
      const [categories, catalogCategories, catalogTitleSample, sampleOfferings, brands, entityKinds, nonCatalogTitles] = await Promise.all([
        q<{ category_slug: string; source_count: number; entity_count: number; chunk_count: number }>(
          tx,
          sql`SELECT s.category_slug,
                     count(DISTINCT s.id)::int AS source_count,
                     (SELECT count(*)::int FROM knowledge_entities e
                      WHERE e.workspace_id = ${ws} AND e.category_slug = s.category_slug
                        AND e.status = 'active' ${entVisFilter}
                        AND EXISTS (SELECT 1 FROM knowledge_sources ks WHERE ks.workspace_id = e.workspace_id AND ks.id = e.owner_source_id AND ks.deleted_at IS NULL)) AS entity_count,
                     (SELECT count(*)::int FROM knowledge_chunks c
                      JOIN knowledge_sources ks ON ks.workspace_id = c.workspace_id AND ks.id = c.source_id
                      WHERE c.workspace_id = ${ws} AND ks.category_slug = s.category_slug
                        AND ks.deleted_at IS NULL AND c.status = 'active' AND c.generation = ks.active_generation
                        AND ${projectionFilter}) AS chunk_count
              FROM knowledge_sources s
              WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL ${visFilter}
              GROUP BY s.category_slug
              ORDER BY entity_count DESC`,
        ),
        q<{ name: string; cnt: number }>(
          tx,
          sql`SELECT f.value_text AS name, count(*)::int AS cnt
              FROM knowledge_facts f
              JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE f.workspace_id = ${ws}
                AND f.field_key IN ('product.category', 'product.subcategory', 'product.family', 'service.category', 'service.subcategory', 'attr.subcategory', 'attr.product_type')
                AND f.is_current AND f.value_text IS NOT NULL AND btrim(f.value_text) <> ''
                AND e.status = 'active' AND s.deleted_at IS NULL ${visFilter} ${entVisFilter}
              GROUP BY f.value_text
              ORDER BY cnt DESC
              LIMIT 60`,
        ),
        q<{ code: string; title: string; kind: string }>(
          tx,
          sql`SELECT e.entity_key AS code,
                     left(e.title, 110) AS title,
                     e.entity_kind AS kind
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws} AND e.status = 'active' AND s.deleted_at IS NULL
                AND e.entity_kind IN ('product_variant', 'service_offering', 'product_family', 'offer')
                ${visFilter} ${entVisFilter}
              ORDER BY e.entity_key ASC
              LIMIT 1500`,
        ),
        q<{ category: string | null; title: string; kind: string }>(
          tx,
          sql`SELECT DISTINCT ON (COALESCE(f.value_text, e.entity_kind))
                     f.value_text AS category,
                     left(e.title, 80) AS title,
                     e.entity_kind AS kind
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              LEFT JOIN knowledge_facts f ON f.workspace_id = e.workspace_id AND f.entity_id = e.id
                AND f.field_key IN ('product.category', 'service.category') AND f.is_current
              WHERE e.workspace_id = ${ws} AND e.status = 'active' AND s.deleted_at IS NULL
                AND e.entity_kind IN ('product_variant', 'service_offering', 'product_family', 'offer')
                ${visFilter} ${entVisFilter}
              ORDER BY COALESCE(f.value_text, e.entity_kind), e.updated_at DESC
              LIMIT 24`,
        ),
        q<{ name: string; cnt: number }>(
          tx,
          sql`SELECT f.value_text AS name, count(*)::int AS cnt
              FROM knowledge_facts f
              JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE f.workspace_id = ${ws}
                AND f.field_key IN ('attr.brand', 'product.brand', 'brand')
                AND f.is_current AND f.value_text IS NOT NULL AND btrim(f.value_text) <> ''
                AND e.status = 'active' AND s.deleted_at IS NULL ${visFilter} ${entVisFilter}
              GROUP BY f.value_text
              ORDER BY cnt DESC
              LIMIT 10`,
        ),
        q<{ kind: string; cnt: number }>(
          tx,
          sql`SELECT e.entity_kind AS kind, count(*)::int AS cnt
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws} AND e.status = 'active' AND s.deleted_at IS NULL ${visFilter} ${entVisFilter}
              GROUP BY e.entity_kind
              ORDER BY cnt DESC`,
        ),
        q<{ category_slug: string; entity_kind: string; title: string }>(
          tx,
          sql`SELECT e.category_slug, e.entity_kind, left(e.title, 100) AS title
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws} AND e.status = 'active' AND s.deleted_at IS NULL ${visFilter} ${entVisFilter}
                AND e.entity_kind IN ('company_profile', 'policy_clause', 'faq', 'offer', 'playbook_step')
              ORDER BY e.updated_at DESC
              LIMIT 15`,
        ),
      ]);

      const offeringFamilies = extractWorkspaceOfferingFamilies(catalogTitleSample, 65);

      return {
        workspaceId: ws,
        projection,
        categories: categories.map((r) => ({
          categorySlug: r.category_slug,
          sourceCount: r.source_count,
          entityCount: r.entity_count,
          chunkCount: r.chunk_count,
        })),
        catalogCategories: catalogCategories.map((r) => ({ name: r.name, count: r.cnt })),
        offeringFamilies,
        sampleOfferings: sampleOfferings.map((r) => ({ category: r.category, title: r.title, kind: r.kind })),
        brands: brands.map((r) => r.name),
        entityKinds: entityKinds.map((r) => ({ kind: r.kind, count: r.cnt })),
        nonCatalogTitles: nonCatalogTitles.map((r) => ({
          categorySlug: r.category_slug,
          kind: r.entity_kind,
          title: r.title,
        })),
      };
    });

      if (this.profileCache.size >= 200) {
        const oldest = this.profileCache.keys().next().value;
        if (oldest) this.profileCache.delete(oldest);
      }
      this.profileCache.set(cacheKey, { expiresAt: Date.now() + this.profileTtlMs, value: profile });
      if (this.redisCache) {
        void this.redisCache.setJson(redisKey, profile, this.profileTtlMs);
      }
      return profile;
    });
  }

  private async getWorkspaceRevisionFingerprint(ws: string): Promise<string> {
    const now = Date.now();
    const cachedFp = this.fingerprintCache.get(ws);
    if (cachedFp && cachedFp.expiresAt > now) {
      return cachedFp.fp;
    }
    return this.fingerprintInFlight.run(ws, async () => {
      const rechecked = this.fingerprintCache.get(ws);
      if (rechecked && rechecked.expiresAt > Date.now()) {
        return rechecked.fp;
      }
      const epoch = this.workspaceEpoch.get(ws) ?? 0;
      const fp = await this.run(ws, async (tx) => {
        const row = await one<{ fp: string }>(
          tx,
          sql`SELECT concat_ws(':',
                COALESCE((SELECT max(active_generation) FROM knowledge_sources WHERE workspace_id = ${ws} AND deleted_at IS NULL), 0),
                COALESCE((SELECT max(extract(epoch from updated_at))::bigint FROM knowledge_sources WHERE workspace_id = ${ws} AND deleted_at IS NULL), 0),
                COALESCE((SELECT max(extract(epoch from updated_at))::bigint FROM entity_capabilities WHERE workspace_id = ${ws} AND review_state = 'approved'), 0)
              ) AS fp`,
        );
        return `${epoch}:${row?.fp ?? '0:0:0'}`;
      });
      if (this.fingerprintCache.size > 500) {
        const first = this.fingerprintCache.keys().next().value;
        if (first) this.fingerprintCache.delete(first);
      }
      this.fingerprintCache.set(ws, { fp, expiresAt: Date.now() + this.fingerprintTtlMs });
      return fp;
    });
  }

  private async cached<T>(ws: string, projection: Projection, op: string, payload: unknown, loader: () => Promise<T>): Promise<T> {
    const fp = await this.getWorkspaceRevisionFingerprint(ws);
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
    const key = `${ws}|${projection}|${fp}|${op}|${hash}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
    const pending = this.inFlight.get(key);
    if (pending) {
      return pending as Promise<T>;
    }
    const promise = loader()
      .then((value) => {
        const isDegraded =
          Boolean(value && typeof value === 'object' && 'degraded' in (value as Record<string, unknown>) && (value as { degraded?: boolean }).degraded);
        if (!isDegraded) {
          if (this.cache.size >= this.cacheMaxEntries) {
            const firstKey = this.cache.keys().next().value;
            if (firstKey) this.cache.delete(firstKey);
          }
          this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, value });
        }
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  /* -------- “₹2,000 se ₹5,000 ke beech kaun si services hain?” ---------- */

  async servicesByRate(
    ws: string,
    input: { min: string; max: string; currency: Currency; basis?: BillingBasis | null; projection: Projection; asOf?: string; cursor?: string | null; limit?: number },
  ) {
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const asOf = input.asOf ?? new Date().toISOString();
    const cursor = decodeCursor(input.cursor);
    return this.run(ws, async (tx) => {
      const base = sql`
        FROM knowledge_entities e
        JOIN knowledge_commercial_observations o ON o.workspace_id = e.workspace_id AND o.entity_id = e.id
        WHERE e.workspace_id = ${ws} AND e.entity_kind = 'service_offering' AND ${liveEntity('e', input.projection)}
          AND o.observation_kind = 'price' AND o.is_current AND o.value_state IN ('value','zero') AND ${obsVisible('o', input.projection)}
          AND o.currency = ${input.currency}
          AND o.amount BETWEEN ${input.min}::numeric AND ${input.max}::numeric
          AND (o.valid_from IS NULL OR o.valid_from <= ${asOf}::timestamptz)
          AND (o.valid_to IS NULL OR o.valid_to >= ${asOf}::timestamptz)
          ${input.basis ? sql`AND o.basis = ${input.basis}` : sql``}`;
      const counts = await q<{ basis: string | null; n: number; min: string; max: string }>(
        tx,
        sql`SELECT o.basis, count(*)::int AS n, min(o.amount)::text AS min, max(o.amount)::text AS max ${base} GROUP BY o.basis ORDER BY o.basis`,
      );
      const items = await q<{ id: string; entity_key: string; title: string; amount: string; currency: string; basis: string | null; observed_at: string; evidence_id: string }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, o.amount::text, o.currency, o.basis, o.observed_at, o.evidence_id ${base}
            ${cursor ? sql`AND (o.amount, e.entity_key, e.id) > (${cursor.amount}::numeric, ${cursor.key}, ${cursor.id}::uuid)` : sql``}
            ORDER BY o.amount, e.entity_key, e.id LIMIT ${limit + 1}`,
      );
      const page = items.slice(0, limit);
      const last = page.at(-1);
      return {
        total: counts.reduce((n, c) => n + c.n, 0),
        byBasis: counts.map((c) => ({ basis: c.basis ?? 'unstated', count: c.n, minAmount: c.min, maxAmount: c.max })),
        items: page.map((i) => ({ entityId: i.id, code: i.entity_key, title: i.title, amount: i.amount, currency: i.currency, basis: i.basis, observedAt: i.observed_at, evidenceId: i.evidence_id })),
        nextCursor: items.length > limit && last ? encodeCursor({ amount: last.amount, key: last.entity_key, id: last.id }) : null,
      };
    });
  }

  /* -------------------------- entity resolution (code / alias) ---------- */

  async resolve(
    ws: string,
    query: string,
    projection: Projection,
    kinds: string[] = ['product_variant', 'service_offering', 'product_family', 'offer'],
    options?: { description?: string | null },
  ) {
    const cleanCode = normalizeIdentifierCode(query);
    const norm = normalizeText(cleanCode);
    const idVariants = buildIdentifierLookupVariants(cleanCode);
    const compactCode = idVariants.compact;
    return this.run(ws, async (tx) => {
      const kindList = sql.join(kinds.map((k) => sql`${k}`), sql`, `);
      const exact = await q<{
        id: string;
        entity_kind: string;
        entity_key: string;
        title: string;
        via: string;
        score?: number;
        correctedFrom?: string;
        correctionReason?: string;
      }>(
        tx,
        sql`SELECT DISTINCT e.id, e.entity_kind, e.entity_key, e.title, 'exact' AS via
            FROM knowledge_entities e
            LEFT JOIN knowledge_aliases a ON a.workspace_id = e.workspace_id AND a.entity_id = e.id
            WHERE e.workspace_id = ${ws} AND e.entity_kind IN (${kindList}) AND ${liveEntity('e', projection)}
              AND (
                lower(e.entity_key) = ${idVariants.lower}
                OR lower(e.title) = ${idVariants.lower}
                OR a.alias_norm = ${norm}
                OR (length(${compactCode}) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = ${compactCode})
              )
            LIMIT 20`,
      );
      if (exact.length) return exact;
      if (norm.length < 3) return [];

      // Stage 2: Fault-tolerant SKU/code & alias recovery (OCR lookalikes O<->0, I/L<->1,
      // missing leading zeros, single-character transpositions/typos, and pg_trgm similarity
      // on BOTH entity_key and knowledge_aliases).
      await tx.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.25', true)`);
      const prefixPattern = idVariants.alphaPrefix.length >= 3 ? `${idVariants.alphaPrefix.slice(0, 4)}%` : null;
      const prefixPrefix3 = idVariants.alphaPrefix.length >= 3 ? `${idVariants.alphaPrefix.slice(0, 3)}%` : null;

      const fuzzyRows = await q<{ id: string; entity_kind: string; entity_key: string; title: string; score: number }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title,
                   GREATEST(
                     similarity(lower(e.entity_key), ${idVariants.lower}),
                     similarity(regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g'), ${idVariants.ocrCompact}),
                     COALESCE((SELECT max(similarity(a.alias_norm, ${norm})) FROM knowledge_aliases a WHERE a.workspace_id = e.workspace_id AND a.entity_id = e.id), 0)
                   )::float AS score
            FROM knowledge_entities e
            WHERE e.workspace_id = ${ws} AND e.entity_kind IN (${kindList}) AND ${liveEntity('e', projection)}
              AND (
                (length(${idVariants.zeroCollapsed}) >= 4 AND regexp_replace(regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g'), '0+(\\d)', '\\1', 'g') = ${idVariants.zeroCollapsed})
                OR (length(${idVariants.ocrCompact}) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = ${idVariants.ocrCompact})
                OR lower(e.entity_key) % ${idVariants.lower}
                OR (length(${idVariants.ocrCompact}) >= 4 AND lower(e.entity_key) % ${idVariants.ocrCompact})
                OR (${prefixPattern !== null} AND lower(e.entity_key) LIKE ${prefixPattern ?? ''})
                OR (${prefixPrefix3 !== null} AND length(${compactCode}) >= 6 AND lower(e.entity_key) LIKE ${prefixPrefix3 ?? ''} AND similarity(lower(e.entity_key), ${idVariants.lower}) >= 0.20)
                OR EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = e.workspace_id AND a.entity_id = e.id AND a.alias_norm % ${norm})
              )
            ORDER BY score DESC
            LIMIT 25`,
      );

      if (!fuzzyRows.length) return [];

      // If input looks like a code/SKU (contains digits or hyphen/underscore, <= 32 chars, no long sentence),
      // run strict precision identifier recovery (OCR / zero-padding / single-typo with anti-hallucination tie guard).
      const looksLikeCode = compactCode.length >= 4 && compactCode.length <= 32 && /\d/.test(compactCode) && !/\s{1,}.*\s{1,}.*\s{1,}/.test(cleanCode);
      if (looksLikeCode) {
        const descDemand =
          options?.description && options.description.trim().length >= 5
            ? analyzeRequestedDemand(options.description.trim())
            : null;
        const decision = decideIdentifierMatch(
          cleanCode,
          fuzzyRows.map<IdentifierCandidate>((r) => ({
            entityId: r.id,
            code: r.entity_key,
            title: r.title,
            entityKind: r.entity_kind,
            trgmScore: r.score,
          })),
          descDemand
            ? {
                isDescriptionCompatible: (cand) =>
                  verifyCandidateRelevance(descDemand, {
                    entityId: cand.entityId,
                    entityKind: cand.entityKind,
                    code: cand.code,
                    title: cand.title,
                  }).accepted,
              }
            : undefined,
        );
        if (decision.status === 'exact') {
          return [
            {
              id: decision.match.entityId,
              entity_kind: decision.match.entityKind ?? 'product_variant',
              entity_key: decision.match.code,
              title: decision.match.title,
              via: 'exact',
              score: 1,
            },
          ];
        }
        if (decision.status === 'corrected') {
          return [
            {
              id: decision.match.entityId,
              entity_kind: decision.match.entityKind ?? 'product_variant',
              entity_key: decision.match.code,
              title: decision.match.title,
              via: 'corrected',
              score: decision.confidence,
              correctedFrom: decision.correctedFrom,
              correctionReason: decision.reason,
            },
          ];
        }
        if (decision.status === 'ambiguous') {
          return decision.candidates.map((c) => ({
            id: c.entityId,
            entity_kind: c.entityKind ?? 'product_variant',
            entity_key: c.code,
            title: c.title,
            via: 'similar',
            score: Number(Math.max(0.35, 1 - c.weightedDistance * 0.2).toFixed(3)),
          }));
        }
      }

      return fuzzyRows.slice(0, 10).map((r) => ({
        id: r.id,
        entity_kind: r.entity_kind,
        entity_key: r.entity_key,
        title: r.title,
        via: 'similar',
        score: r.score,
      }));
    });
  }

  /* ------------- RFQ with 1,000+ lines: set-based, batched (NO 500 cap!) -- */

  /**
   * Resolves arbitrarily many RFQ lines:
   *  1. Bulk exact join on entity_key (case-insensitive & Unicode-hyphen normalized) and alias_norm.
   *  2. Short-code (<3 char) exact key route (never silently dropped).
   *  3. ALL remaining unmatched rows (>=3 chars) processed in 500-row batches (500 + 500 + 200...)
   *     across BOTH entity_key (OCR / zero-padding / single-edit typo recovery) AND knowledge_aliases,
   *     strictly refusing to guess on ambiguous ties.
   *  4. Typed commercial observations (prices + sellable/physical stock) fetched with evidence IDs.
   *     Physical-only stock never claims sellable sufficiency.
   */
  async bulkLookup(
    ws: string,
    input: {
      items: Array<{ ref?: string; query: string; description?: string | null; quantity?: string }>;
      projection: Projection;
    },
  ) {
    const projection = input.projection;
    const kinds = sql`'product_variant', 'service_offering', 'offer'`;
    const req = input.items.map((it, i) => {
      const code = normalizeIdentifierCode(it.query);
      const idv = buildIdentifierLookupVariants(code);
      return {
        i,
        code,
        codeLower: idv.lower,
        compact: idv.compact,
        zeroCollapsed: idv.zeroCollapsed,
        ocrCompact: idv.ocrCompact,
        alphaPrefix: idv.alphaPrefix,
        norm: normalizeText(code).slice(0, 300),
        description: it.description?.trim() || null,
        qty: it.quantity ?? null,
      };
    });

    return this.run(ws, async (tx) => {
      const byItem = new Map<
        number,
        Array<{ id: string; entity_kind: string; entity_key: string; title: string; score: number; via: 'exact' | 'similar' }>
      >();

      // 1) Bulk exact join in bounded JSONB chunks so 5,000+ line RFQs stay fast
      for (const batch of slices(req, 1000)) {
        const reqJson = JSON.stringify(batch.map(({ i, codeLower, compact, norm }) => ({ i, code_lower: codeLower, compact, norm })));
        const exact = await q<{ i: number; id: string; entity_key: string; title: string; entity_kind: string }>(
          tx,
          sql`WITH r AS (SELECT * FROM jsonb_to_recordset(${reqJson}::jsonb) AS x(i int, code_lower text, compact text, norm text)),
              hits AS (
                SELECT r.i, e.id FROM r
                JOIN knowledge_entities e ON e.workspace_id = ${ws}
                  AND (lower(e.entity_key) = r.code_lower OR (length(r.compact) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = r.compact))
                  AND e.entity_kind IN (${kinds})
                UNION
                SELECT r.i, a.entity_id FROM r
                JOIN knowledge_aliases a ON a.workspace_id = ${ws} AND a.alias_norm = r.norm
              )
              SELECT h.i, e.id, e.entity_key, e.title, e.entity_kind FROM hits h
              JOIN knowledge_entities e ON e.workspace_id = ${ws} AND e.id = h.id
              WHERE e.entity_kind IN (${kinds}) AND ${liveEntity('e', projection)}
              ORDER BY h.i, e.entity_key`,
        );
        for (const h of exact) {
          const list = byItem.get(h.i) ?? [];
          if (list.length < 5 && !list.some((x) => x.id === h.id)) {
            list.push({ id: h.id, entity_kind: h.entity_kind, entity_key: h.entity_key, title: h.title, score: 1, via: 'exact' });
          }
          byItem.set(h.i, list);
        }
      }

      // 2) Short-code route (< 3 chars): exact prefix/title token match so short SKU codes are never skipped
      const shortUnmatched = req.filter((r) => !byItem.has(r.i) && r.norm.length > 0 && r.norm.length < 3);
      if (shortUnmatched.length) {
        const shortHits = await q<{ i: number; id: string; entity_kind: string; entity_key: string; title: string }>(
          tx,
          sql`WITH r AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(shortUnmatched.map(({ i, codeLower }) => ({ i, code_lower: codeLower })))}::jsonb) AS x(i int, code_lower text))
              SELECT r.i, e.id, e.entity_kind, e.entity_key, e.title
              FROM r
              JOIN knowledge_entities e ON e.workspace_id = ${ws} AND e.entity_kind IN (${kinds}) AND ${liveEntity('e', projection)}
                AND (lower(e.entity_key) = r.code_lower OR lower(e.title) = r.code_lower)
              ORDER BY r.i, e.entity_key`,
        );
        for (const h of shortHits) {
          const list = byItem.get(h.i) ?? [];
          if (list.length < 5 && !list.some((x) => x.id === h.id)) {
            list.push({ id: h.id, entity_kind: h.entity_kind, entity_key: h.entity_key, title: h.title, score: 1, via: 'exact' });
          }
          byItem.set(h.i, list);
        }
      }

      // 3) Batched fault-tolerant code & trigram lookup across ALL remaining unmatched items (NO first-500 truncation!)
      //    Searches BOTH knowledge_entities.entity_key (OCR/zero-collapsed/prefix/trigram) AND knowledge_aliases!
      const leftAll = req.filter((r) => !byItem.has(r.i) && r.norm.length >= 3);
      let fuzzyBatches = 0;
      if (leftAll.length > 0) {
        await tx.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.25', true)`);
      }
      for (const batch of slices(leftAll, BULK_FUZZY_BATCH)) {
        fuzzyBatches += 1;
        const batchPayload = batch.map(({ i, codeLower, norm, zeroCollapsed, ocrCompact, alphaPrefix }) => ({
          i,
          code_lower: codeLower,
          norm,
          zero_collapsed: zeroCollapsed,
          ocr_compact: ocrCompact,
          prefix_pat: alphaPrefix.length >= 3 ? `${alphaPrefix.slice(0, 4)}%` : '',
        }));
        const fuzzy = await q<{ i: number; id: string; entity_kind: string; entity_key: string; title: string; score: number }>(
          tx,
          sql`WITH r AS (
                SELECT * FROM jsonb_to_recordset(${JSON.stringify(batchPayload)}::jsonb)
                  AS x(i int, code_lower text, norm text, zero_collapsed text, ocr_compact text, prefix_pat text)
              )
              SELECT r.i, m.id, m.entity_kind, m.entity_key, m.title, m.score FROM r
              CROSS JOIN LATERAL (
                SELECT e.id, e.entity_kind, e.entity_key, e.title,
                       GREATEST(
                         similarity(lower(e.entity_key), r.code_lower),
                         similarity(regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g'), r.ocr_compact),
                         COALESCE((SELECT max(similarity(a.alias_norm, r.norm)) FROM knowledge_aliases a WHERE a.workspace_id = e.workspace_id AND a.entity_id = e.id), 0)
                       )::float AS score
                FROM knowledge_entities e
                WHERE e.workspace_id = ${ws} AND e.entity_kind IN (${kinds}) AND ${liveEntity('e', projection)}
                  AND (
                    (length(r.zero_collapsed) >= 4 AND regexp_replace(regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g'), '0+(\\d)', '\\1', 'g') = r.zero_collapsed)
                    OR (length(r.ocr_compact) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = r.ocr_compact)
                    OR lower(e.entity_key) % r.code_lower
                    OR (length(r.ocr_compact) >= 4 AND lower(e.entity_key) % r.ocr_compact)
                    OR (r.prefix_pat <> '' AND lower(e.entity_key) LIKE r.prefix_pat AND similarity(lower(e.entity_key), r.code_lower) >= 0.22)
                    OR EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = e.workspace_id AND a.entity_id = e.id AND a.alias_norm % r.norm)
                  )
                ORDER BY score DESC LIMIT 12
              ) m`,
        );
        for (const h of fuzzy) {
          const list = byItem.get(h.i) ?? [];
          if (!list.some((x) => x.id === h.id)) {
            list.push({ id: h.id, entity_kind: h.entity_kind, entity_key: h.entity_key, title: h.title, score: h.score, via: 'similar' });
          }
          byItem.set(h.i, list);
        }
      }

      const chosen = new Map<
        number,
        {
          id: string;
          entity_kind: string;
          entity_key: string;
          title: string;
          via: string;
          score: number;
          correctedFrom?: string | null;
          correctionReason?: string | null;
        }
      >();
      const refinedAmbiguous = new Map<
        number,
        Array<{ entityId: string; code: string; title: string; score: number }>
      >();

      for (const [i, list] of byItem) {
        const exactOnes = list.filter((c) => c.via === 'exact');
        if (exactOnes.length === 1) {
          chosen.set(i, exactOnes[0]);
          continue;
        }
        // For code-like queries without an exact match, run the strict anti-hallucination identifier
        // recovery engine (OCR O<->0 / I<->1, zero-padding, unambiguous single-edit typo, or
        // description-disambiguated tie-breaker). Ambiguous ties NEVER auto-promote!
        const r = req[i];
        const looksLikeCode = r.compact.length >= 4 && r.compact.length <= 32 && /\d/.test(r.compact) && !/\s{1,}.*\s{1,}.*\s{1,}/.test(r.code);
        if (exactOnes.length === 0 && looksLikeCode && list.length > 0) {
          const hasUsefulDesc =
            Boolean(r.description) &&
            r.description!.length >= 5 &&
            normalizeText(r.description!) !== r.norm;
          const descDemand = hasUsefulDesc ? analyzeRequestedDemand(r.description!) : null;
          const decision = decideIdentifierMatch(
            r.code,
            list.map<IdentifierCandidate>((c) => ({
              entityId: c.id,
              code: c.entity_key,
              title: c.title,
              entityKind: c.entity_kind,
              trgmScore: c.score,
            })),
            descDemand
              ? {
                  isDescriptionCompatible: (cand) =>
                    verifyCandidateRelevance(descDemand, {
                      entityId: cand.entityId,
                      entityKind: cand.entityKind,
                      code: cand.code,
                      title: cand.title,
                    }).accepted,
                }
              : undefined,
          );
          if (decision.status === 'exact') {
            chosen.set(i, {
              id: decision.match.entityId,
              entity_kind: decision.match.entityKind ?? 'product_variant',
              entity_key: decision.match.code,
              title: decision.match.title,
              via: 'exact',
              score: 1,
            });
          } else if (decision.status === 'corrected') {
            chosen.set(i, {
              id: decision.match.entityId,
              entity_kind: decision.match.entityKind ?? 'product_variant',
              entity_key: decision.match.code,
              title: decision.match.title,
              via: 'corrected',
              score: decision.confidence,
              correctedFrom: decision.correctedFrom,
              correctionReason: decision.reason,
            });
          } else if (decision.status === 'ambiguous') {
            refinedAmbiguous.set(
              i,
              decision.candidates.map((c) => ({
                entityId: c.entityId,
                code: c.code,
                title: c.title,
                score: Number(Math.max(0.35, 1 - c.weightedDistance * 0.2).toFixed(3)),
              })),
            );
          } else {
            refinedAmbiguous.set(i, []);
          }
        }
      }

      const ids = [...new Set([...chosen.values()].map((c) => c.id))];
      const obs: Array<{
        entity_id: string;
        observation_kind: string;
        value_state: string;
        amount: string | null;
        currency: string | null;
        basis: string | null;
        scope: string | null;
        location: string | null;
        quantity: string | null;
        unit: string | null;
        min_quantity: string | null;
        reservations_deducted: boolean | null;
        valid_from: string | null;
        valid_to: string | null;
        observed_at: string | null;
        evidence_id: string;
      }> = [];

      for (const idBatch of slices(ids, 1000)) {
        const rows = await q<(typeof obs)[number]>(
          tx,
          sql`SELECT DISTINCT ON (o.entity_id, o.observation_kind, coalesce(o.price_list_scope, ''), coalesce(o.min_quantity, 0))
                o.entity_id, o.observation_kind, o.value_state, o.amount::text, o.currency, o.basis, o.price_list_scope AS scope,
                o.location, o.quantity::text, o.unit, o.min_quantity::text, o.reservations_deducted, o.valid_from, o.valid_to, o.observed_at, o.evidence_id
              FROM knowledge_commercial_observations o
              WHERE o.workspace_id = ${ws} AND o.entity_id = ANY(${uuidArray(idBatch)}) AND o.is_current
                AND o.observation_kind IN ('price', 'stock_sellable', 'stock_physical') AND ${obsVisible('o', projection)}
              ORDER BY o.entity_id, o.observation_kind, coalesce(o.price_list_scope, ''), coalesce(o.min_quantity, 0), o.observed_at DESC`,
        );
        obs.push(...rows);
      }

      const obsBy = new Map<string, typeof obs>();
      for (const o of obs) obsBy.set(o.entity_id, [...(obsBy.get(o.entity_id) ?? []), o]);

      let matched = 0;
      const results = req.map((r) => {
        const item = input.items[r.i];
        const hit = chosen.get(r.i);
        if (!hit) {
          const candidates = refinedAmbiguous.has(r.i)
            ? refinedAmbiguous.get(r.i)!
            : (byItem.get(r.i) ?? []).slice(0, 5).map((c) => ({
                entityId: c.id,
                code: c.entity_key,
                title: c.title,
                score: Number(c.score.toFixed(3)),
              }));
          return {
            ref: item.ref ?? null,
            query: item.query,
            status: candidates.length ? ('ambiguous' as const) : ('not_found' as const),
            candidates,
          };
        }
        matched += 1;
        const o = obsBy.get(hit.id) ?? [];
        const prices = o
          .filter((x) => x.observation_kind === 'price')
          .map((x) => ({
            scope: x.scope,
            state: x.value_state,
            amount: x.amount,
            currency: x.currency,
            basis: x.basis,
            minQuantity: x.min_quantity,
            validFrom: x.valid_from,
            validTo: x.valid_to,
            observedAt: x.observed_at,
            evidenceId: x.evidence_id,
          }));
        const stockRow = o.find((x) => x.observation_kind === 'stock_sellable') ?? o.find((x) => x.observation_kind === 'stock_physical');
        const stock = stockRow
          ? {
              kind: stockRow.observation_kind,
              state: stockRow.value_state,
              quantity: stockRow.value_state === 'zero' ? '0' : stockRow.quantity,
              unit: stockRow.unit,
              location: stockRow.location ?? null,
              reservationsDeducted: stockRow.reservations_deducted,
              observedAt: stockRow.observed_at ?? null,
              evidenceId: stockRow.evidence_id,
            }
          : null;

        let stockCovers: boolean | null = null;
        let stockStatus: 'sufficient' | 'insufficient' | 'on_hand_only' | 'unknown' = 'unknown';
        if (r.qty && stock && stock.quantity !== null && stock.state !== 'unknown') {
          const have = new Decimal(stock.quantity);
          const need = new Decimal(r.qty);
          const isSellable = stock.kind === 'stock_sellable' || stock.reservationsDeducted === true;
          if (have.lessThan(need)) {
            stockCovers = false;
            stockStatus = 'insufficient';
          } else if (isSellable) {
            stockCovers = true;
            stockStatus = 'sufficient';
          } else {
            // Physical-only stock cannot prove sellable availability
            stockCovers = null;
            stockStatus = 'on_hand_only';
          }
        }
        return {
          ref: item.ref ?? null,
          query: item.query,
          status: 'matched' as const,
          via: hit.via,
          score: Number(hit.score.toFixed(3)),
          correctedFrom: hit.correctedFrom ?? null,
          correctionReason: hit.correctionReason ?? null,
          entity: { entityId: hit.id, entityKind: hit.entity_kind, code: hit.entity_key, title: hit.title },
          prices,
          stock,
          requestedQuantity: r.qty,
          stockCovers,
          stockStatus,
        };
      });
      return { total: req.length, matched, unmatched: req.length - matched, fuzzyBatches, results };
    });
  }

  /* ---------------------------------------- “XYZ ka price kya hai?” ------ */

  async priceOf(
    ws: string,
    query: string,
    projection: Projection,
    options?: { quantity?: string; asOf?: string; buyerScope?: string },
  ) {
    const subject = priceSubject(query) || query;
    const candidates = await this.resolve(ws, subject, projection);
    if (!candidates.length) return { status: 'not_found' as const, query };
    const variants = candidates.filter((c) => c.entity_kind !== 'product_family');
    const families = candidates.filter((c) => c.entity_kind === 'product_family');
    const exactOrCorrected = candidates.filter((c) => c.via === 'exact' || c.via === 'corrected');

    if (families.length && !variants.length) {
      const children = await this.run(ws, (tx) =>
        q<{ id: string; entity_kind: string; entity_key: string; title: string }>(
          tx,
          sql`SELECT v.id, v.entity_kind, v.entity_key, v.title FROM knowledge_entities v WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${families[0].id}
              AND ${liveEntity('v', projection)} ORDER BY v.entity_key, v.id LIMIT 10`,
        ),
      );
      return {
        status: 'ambiguous' as const,
        reason: 'This name is a product family; choose a variant.',
        candidates: children.map((c) => ({ entityId: c.id, entityKind: c.entity_kind, code: c.entity_key, title: c.title })),
      };
    }
    if (variants.length !== 1 || (exactOrCorrected.length === 0 && variants.length === 1 && (candidates[0] as { score?: number }).score! < 0.6)) {
      return {
        status: 'ambiguous' as const,
        reason: variants.length > 1 ? 'Several items match.' : 'Only a similar name matched; confirm the item.',
        candidates: variants.map((c) => ({ entityId: c.id, entityKind: c.entity_kind, code: c.entity_key, title: c.title })),
      };
    }

    const entity = variants[0];
    const correctedFrom = (entity as { correctedFrom?: string }).correctedFrom ?? null;
    const correctionReason = (entity as { correctionReason?: string }).correctionReason ?? null;
    const asOfMs = options?.asOf ? new Date(options.asOf).getTime() : Date.now();
    const requestedQty = options?.quantity ? new Decimal(options.quantity) : null;

    const rows = await this.run(ws, (tx) =>
      q<{
        value_state: string;
        amount: string | null;
        currency: string | null;
        basis: string | null;
        price_list_scope: string | null;
        min_quantity: string | null;
        valid_from: string | null;
        valid_to: string | null;
        observed_at: string;
        evidence_id: string;
      }>(
        tx,
        sql`SELECT value_state, amount::text, currency, basis, price_list_scope, min_quantity::text, valid_from, valid_to, observed_at, evidence_id
            FROM knowledge_commercial_observations o
            WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id} AND o.observation_kind = 'price' AND o.is_current AND ${obsVisible('o', projection)}
            ORDER BY o.observed_at DESC`,
      ),
    );

    const candidatesForPricing: PriceObservationCandidate[] = rows.map((r) => ({
      valueState: r.value_state,
      amount: r.amount,
      currency: r.currency,
      basis: r.basis,
      priceListScope: r.price_list_scope,
      minQuantity: r.min_quantity,
      validFrom: r.valid_from,
      validTo: r.valid_to,
      observedAt: r.observed_at,
      evidenceId: r.evidence_id,
    }));

    const outcome = selectEligiblePriceObservations(candidatesForPricing, {
      asOfMs,
      requestedQty,
      buyerScope: options?.buyerScope ?? null,
      staleAfterDays: STALE_PRICE_DAYS,
    });

    if (outcome.status === 'missing') {
      return {
        status: 'unknown' as const,
        entity: { entityId: entity.id, entityKind: entity.entity_kind, code: entity.entity_key, title: entity.title },
      };
    }
    if (outcome.status === 'ineligible') {
      return {
        status: 'ineligible' as const,
        reasonCode: outcome.reasonCode,
        reason: outcome.reason,
        entity: { entityId: entity.id, entityKind: entity.entity_kind, code: entity.entity_key, title: entity.title },
      };
    }
    if (outcome.status === 'conflicting') {
      return {
        status: 'conflicting' as const,
        reason: outcome.reason,
        entity: { entityId: entity.id, entityKind: entity.entity_kind, code: entity.entity_key, title: entity.title },
        conflicts: outcome.conflicts.map((c) => ({
          amount: c.valueState === 'zero' ? '0' : c.amount,
          currency: c.currency,
          basis: c.basis,
          scope: c.priceListScope,
          minQuantity: c.minQuantity,
          validTo: c.validTo,
          observedAt: c.observedAt,
          evidenceId: c.evidenceId,
        })),
      };
    }
    if (outcome.status === 'stale') {
      return {
        status: 'stale' as const,
        staleReason: outcome.reason,
        entity: { entityId: entity.id, entityKind: entity.entity_kind, code: entity.entity_key, title: entity.title },
        price: {
          amount: outcome.effectiveAmount,
          currency: outcome.chosen.currency,
          basis: outcome.chosen.basis,
          scope: outcome.chosen.priceListScope,
          minQuantity: outcome.chosen.minQuantity,
          validTo: outcome.chosen.validTo,
          observedAt: outcome.chosen.observedAt,
          evidenceId: outcome.chosen.evidenceId,
          lineTotal: null,
          requestedQuantity: options?.quantity ?? null,
        },
      };
    }

    return {
      status: 'ok' as const,
      staleReason: null,
      correctedFrom,
      correctionReason,
      entity: { entityId: entity.id, entityKind: entity.entity_kind, code: entity.entity_key, title: entity.title },
      price: {
        amount: outcome.effectiveAmount,
        currency: outcome.chosen.currency,
        basis: outcome.chosen.basis,
        scope: outcome.chosen.priceListScope,
        minQuantity: outcome.chosen.minQuantity,
        validTo: outcome.chosen.validTo,
        observedAt: outcome.chosen.observedAt,
        evidenceId: outcome.chosen.evidenceId,
        lineTotal: outcome.lineTotal,
        requestedQuantity: options?.quantity ?? null,
      },
    };
  }

  /* ------------------- “Kya is product ke 1,000 variants hain?” -------- */

  async variants(ws: string, input: { familyId?: string; family?: string; projection: Projection; cursor?: string | null; limit?: number }) {
    const limit = Math.min(500, Math.max(1, input.limit ?? 100));
    const cursor = decodeCursor(input.cursor);
    return this.run(ws, async (tx) => {
      let familyId = input.familyId ?? null;
      if (!familyId && input.family) {
        const fam = await one<{ id: string }>(
          tx,
          sql`SELECT e.id FROM knowledge_entities e WHERE e.workspace_id = ${ws} AND e.entity_kind = 'product_family' AND ${liveEntity('e', input.projection)}
              AND (e.entity_key = ${`fam:${normalizeText(input.family)}`} OR lower(e.title) = ${input.family.trim().toLowerCase()}) LIMIT 1`,
        );
        familyId = fam?.id ?? null;
      }
      if (!familyId) return { status: 'not_found' as const, total: 0, items: [], nextCursor: null };
      const total = await one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM knowledge_entities v WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${familyId}
            AND v.entity_kind = 'product_variant' AND ${liveEntity('v', input.projection)}`,
      );
      const rows = await q<{ id: string; entity_key: string; title: string }>(
        tx,
        sql`SELECT v.id, v.entity_key, v.title FROM knowledge_entities v
            WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${familyId} AND v.entity_kind = 'product_variant' AND ${liveEntity('v', input.projection)}
            ${cursor ? sql`AND (v.entity_key, v.id) > (${cursor.key}, ${cursor.id}::uuid)` : sql``}
            ORDER BY v.entity_key, v.id LIMIT ${limit + 1}`,
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        status: 'ok' as const,
        familyId,
        total: total?.n ?? 0,
        items: page.map((r) => ({ entityId: r.id, code: r.entity_key, title: r.title })),
        nextCursor: rows.length > limit && last ? encodeCursor({ key: last.entity_key, id: last.id }) : null,
      };
    });
  }

  /* ---------------- “Kya is variant ki 1,000 units available hain?” ----- */

  async availability(
    ws: string,
    input: { entityId?: string; query?: string; quantity: string; projection: Projection; location?: string },
  ) {
    let entityId = input.entityId ?? null;
    if (!entityId && input.query) {
      const c = await this.resolve(ws, input.query, input.projection, ['product_variant', 'service_offering']);
      if (c.length !== 1) {
        return {
          status: c.length ? ('ambiguous' as const) : ('not_found' as const),
          candidates: c.map((x) => ({ entityId: x.id, code: x.entity_key, title: x.title })),
        };
      }
      entityId = c[0].id;
    }
    return this.run(ws, async (tx) => {
      const entity = await one<{ id: string; entity_kind: string; entity_key: string; title: string }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title FROM knowledge_entities e WHERE e.workspace_id = ${ws} AND e.id = ${entityId} AND ${liveEntity('e', input.projection)}`,
      );
      if (!entity) return { status: 'not_found' as const };
      // Check human-verified / ERP current stock projections first (scoped to location when specified, checking freshness!)
      const locFilter = input.location ? sql`AND location = ${input.location}` : sql``;
      const verifiedProj = await one<{
        quantity: string;
        unit: string;
        location: string;
        basis: string;
        source_kind: string;
        verified_at: string;
        freshness_hours: number;
        observation_id: string;
        conflict_flagged: boolean;
      }>(
        tx,
        sql`SELECT quantity::text, unit, location, basis, source_kind, verified_at, freshness_hours, observation_id, conflict_flagged
            FROM stock_current_projections
            WHERE workspace_id = ${ws} AND entity_id = ${entity.id} ${locFilter}
            ORDER BY (basis = 'available_to_sell') DESC, verified_at DESC
            LIMIT 1`,
      );
      if (verifiedProj) {
        const qty = new Decimal(verifiedProj.quantity);
        const requested = new Decimal(input.quantity);
        const isPhysicalOnly = verifiedProj.basis === 'physical_on_hand';
        const freshnessMs = (verifiedProj.freshness_hours ?? 24) * 3_600_000;
        const isStale = Date.now() - new Date(verifiedProj.verified_at).getTime() > freshnessMs;
        const status: 'sufficient' | 'insufficient' | 'on_hand_only' | 'stale' = isStale
          ? 'stale'
          : qty.lessThan(requested)
            ? 'insufficient'
            : isPhysicalOnly
              ? 'on_hand_only'
              : 'sufficient';
        return {
          status,
          entity: { entityId: entity.id, code: entity.entity_key, title: entity.title },
          requested: input.quantity,
          quantity: verifiedProj.quantity,
          unit: verifiedProj.unit,
          location: verifiedProj.location,
          basis:
            verifiedProj.basis === 'available_to_sell'
              ? `verified sellable (${verifiedProj.source_kind.replace(/_/g, ' ')})`
              : verifiedProj.basis === 'service_capacity'
                ? 'verified service capacity'
                : 'physical on hand (reservations NOT deducted)',
          observedAt: verifiedProj.verified_at,
          evidenceId: verifiedProj.observation_id,
          caveat: verifiedProj.conflict_flagged
            ? 'Manual stock verification conflicts with ERP stock; reconcile before committing.'
            : isStale
              ? `Stock verification is stale (older than ${verifiedProj.freshness_hours ?? 24}h); re-verify before promising fulfillment.`
              : isPhysicalOnly
                ? 'Physical on-hand stock only; reserved units are not deducted.'
                : null,
        };
      }
      const kinds = entity.entity_kind === 'service_offering' ? ['service_capacity'] : ['stock_sellable', 'stock_physical'];
      const rows = await q<{
        observation_kind: string;
        value_state: string;
        quantity: string | null;
        unit: string | null;
        location: string | null;
        reservations_deducted: boolean | null;
        observed_at: string;
        evidence_id: string;
      }>(
        tx,
        sql`SELECT observation_kind, value_state, quantity::text, unit, location, reservations_deducted, observed_at, evidence_id
            FROM knowledge_commercial_observations o
            WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id} AND o.is_current AND ${obsVisible('o', input.projection)}
              AND o.observation_kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
            ORDER BY (o.observation_kind = 'stock_sellable') DESC, o.observed_at DESC`,
      );
      const best = rows.find((r) => r.value_state !== 'unknown');
      if (!best) {
        return {
          status: 'unknown' as const,
          entity: { entityId: entity.id, code: entity.entity_key, title: entity.title },
          reason: 'No quantity was reported for this item.',
        };
      }
      const qty = best.value_state === 'zero' ? new Decimal(0) : new Decimal(best.quantity ?? '0');
      const requested = new Decimal(input.quantity);
      const isPhysicalOnly = best.observation_kind === 'stock_physical' && best.reservations_deducted !== true;

      let status: 'sufficient' | 'insufficient' | 'on_hand_only';
      if (qty.lessThan(requested)) {
        status = 'insufficient';
      } else if (isPhysicalOnly) {
        // Physical-only stock supports an on-hand statement, NEVER verified sellable sufficiency.
        status = 'on_hand_only';
      } else {
        status = 'sufficient';
      }

      return {
        status,
        entity: { entityId: entity.id, code: entity.entity_key, title: entity.title },
        requested: input.quantity,
        quantity: best.value_state === 'zero' ? '0' : best.quantity,
        unit: best.unit,
        location: best.location,
        basis:
          best.observation_kind === 'stock_sellable'
            ? 'sellable (reservations deducted)'
            : best.observation_kind === 'stock_physical'
              ? 'physical on hand (reservations NOT deducted)'
              : 'service capacity',
        observedAt: best.observed_at,
        evidenceId: best.evidence_id,
        caveat: isPhysicalOnly
          ? 'Physical on-hand stock only; reserved units are not deducted, so sellable availability is unverified.'
          : null,
      };
    });
  }

  /* -------------- Generalized typed measure evaluation ------------------ */

  async loadMeasureDefinition(ws: string, measureKey: string): Promise<MeasureDefinitionSpec | null> {
    const custom = await this.run(ws, (tx) =>
      one<{
        measure_key: string;
        label: string;
        subject_role: string;
        dimension: string;
        canonical_unit: string;
        allowed_operators: string[];
        unit_conversions: Record<string, number> | null;
        qualifier_policy: string;
        field_aliases: string[];
        excluded_field_aliases: string[];
      }>(
        tx,
        sql`SELECT measure_key, label, subject_role, dimension, canonical_unit, allowed_operators, unit_conversions,
                   qualifier_policy, field_aliases, excluded_field_aliases
            FROM measure_definitions
            WHERE workspace_id = ${ws} AND measure_key = ${measureKey}`,
      ),
    );
    if (custom) return fromWorkspaceMeasureRow(custom);
    return BUILTIN_MEASURES[measureKey] ?? null;
  }

  async evaluateMeasure(
    ws: string,
    input: {
      predicate: MeasurePredicate;
      projection: Projection;
      entityIds?: string[];
    },
  ): Promise<{
    status: 'ok' | 'unknown_measure';
    measure: MeasureDefinitionSpec | null;
    verified: MeasureEvaluationResult[];
    considered: MeasureEvaluationResult[];
  }> {
    const definition = await this.loadMeasureDefinition(ws, input.predicate.measureKey);
    if (!definition) return { status: 'unknown_measure', measure: null, verified: [], considered: [] };

    const compatibleUnits = Object.keys(definition.unitConversions);
    return this.run(ws, async (tx) => {
      const rows = await q<{
        entity_id: string;
        entity_key: string;
        title: string;
        field_key: string;
        value_state: string;
        value_numeric: string | null;
        range_min: string | null;
        range_max: string | null;
        min_inclusive: boolean | null;
        max_inclusive: boolean | null;
        qualifier: string | null;
        unit: string | null;
        conditions: Record<string, unknown>;
        evidence_id: string;
        raw: string | null;
        header: string[];
      }>(
        tx,
        sql`SELECT e.id AS entity_id, e.entity_key, e.title, f.field_key, f.value_state,
                   f.value_numeric::text, f.range_min::text, f.range_max::text, f.min_inclusive, f.max_inclusive,
                   f.qualifier, f.unit, f.conditions, f.evidence_id, ev.display_value AS raw, ev.header_path AS header
            FROM knowledge_facts f
            JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
            JOIN knowledge_evidence ev ON ev.workspace_id = f.workspace_id AND ev.id = f.evidence_id
            WHERE f.workspace_id = ${ws} AND f.is_current AND f.value_state IN ('value','zero')
              AND ${liveEntity('e', input.projection)}
              ${input.projection === 'buyer' ? sql`AND f.visibility <> 'internal_only'` : sql``}
              ${input.entityIds?.length ? sql`AND e.id = ANY(${uuidArray(input.entityIds)})` : sql``}
              ${compatibleUnits.length ? sql`AND (f.unit IS NULL OR lower(replace(f.unit, ' ', '')) = ANY(${textArray(compatibleUnits)}))` : sql``}
            ORDER BY e.entity_key, f.field_key`,
      );

      const considered: MeasureEvaluationResult[] = [];
      for (const r of rows) {
        const matchesAny =
          definition.fieldAliases.some((re) => re.test(r.field_key) || re.test((r.header ?? []).join(' '))) ||
          definition.excludedFieldAliases.some((re) => re.test(r.field_key) || re.test((r.header ?? []).join(' ')));
        if (!matchesAny) continue;

        const evaluated = evaluateMeasureFact(
          {
            entityId: r.entity_id,
            code: r.entity_key,
            title: r.title,
            fieldKey: r.field_key,
            valueState: r.value_state,
            valueNumeric: r.value_numeric,
            rangeMin: r.range_min,
            rangeMax: r.range_max,
            minInclusive: r.min_inclusive,
            maxInclusive: r.max_inclusive,
            qualifier: r.qualifier,
            unit: r.unit,
            conditions: r.conditions ?? {},
            evidenceId: r.evidence_id,
            raw: r.raw,
            header: r.header ?? [],
          },
          input.predicate,
          definition,
        );
        considered.push(evaluated);
      }

      return {
        status: 'ok' as const,
        measure: definition,
        verified: considered.filter((c) => c.verdict === 'verified'),
        considered,
      };
    });
  }

  /**
   * Backward-compatible wrapper delegating to the generalized measure engine.
   */
  async continuousAirborne(ws: string, input: { minMinutes?: number; query?: string; projection: Projection }) {
    const minMinutes = input.minMinutes ?? Number(parseDuration(input.query ?? '').numeric ?? NaN);
    if (!Number.isFinite(minMinutes)) return { status: 'invalid_query' as const, items: [] };
    const evaluated = await this.evaluateMeasure(ws, {
      predicate: {
        measureKey: 'continuous_airborne_duration',
        operator: '>=',
        value: minMinutes,
        unit: 'min',
        requiresContinuous: true,
      },
      projection: input.projection,
    });
    const toLegacy = (c: MeasureEvaluationResult) => ({
      entityId: c.entityId,
      code: c.code,
      title: c.title,
      fieldKey: c.fieldKey,
      minutes: Number(c.canonicalValue ?? c.canonicalRangeMin ?? 0),
      qualifier: c.qualifier,
      rawValue: c.rawValue,
      verdict: c.verdict,
      evidenceId: c.evidenceId,
    });
    const considered = evaluated.considered.map(toLegacy);
    return {
      status: 'ok' as const,
      minMinutes,
      verified: considered.filter((i) => i.verdict === 'verified'),
      considered,
    };
  }

  /* -------- Multi-route decoupled retrieval + Entity 1-based RRF -------- */

  private projectionChunkFilter(projection: Projection): SQL {
    return projection === 'buyer'
      ? sql`c.projection = 'buyer'`
      : sql`(c.projection = 'internal' OR (c.projection = 'buyer' AND (c.entity_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM knowledge_chunks ci
              WHERE ci.workspace_id = c.workspace_id AND ci.source_id = c.source_id
                AND ci.generation = c.generation AND ci.entity_id = c.entity_id
                AND ci.projection = 'internal'
            ))))`;
  }

  /**
   * Independent multi-route discovery engine with:
   *  - decoupled exact, typed SQL, capability, lexical, semantic, and related routes
   *  - entity-level weighted 1-based RRF (absent route = 0)
   *  - active-evidence rehydration (defeats v2 withdrawal lag)
   *  - bounded single-pass search recovery when coverage is weak
   */
  async discover(
    ws: string,
    input: {
      query: string;
      projection: Projection;
      k?: number;
      categoryHint?: string | null;
      entityKinds?: string[];
      lexicalQueries?: string[];
      semanticQueries?: string[];
      constraintSelectivity?: 'low' | 'medium' | 'high';
      disableSemantic?: boolean;
      disableCapability?: boolean;
      allowRecovery?: boolean;
      routeTimeoutMs?: number;
      asOf?: string;
    },
  ): Promise<DiscoverResult> {
    return this.cached(
      ws,
      input.projection,
      'discover',
      {
        q: input.query,
        k: input.k ?? MAX_DIVERSE_CANDIDATES,
        cat: input.categoryHint ?? null,
        kinds: input.entityKinds ?? null,
        lq: input.lexicalQueries ?? null,
        sq: input.semanticQueries ?? null,
        cs: input.constraintSelectivity ?? 'low',
        ds: Boolean(input.disableSemantic),
        dc: Boolean(input.disableCapability),
        ar: input.allowRecovery !== false,
      },
      () => this.executeDiscover(ws, input),
    );
  }

  private async executeDiscover(
    ws: string,
    input: {
      query: string;
      projection: Projection;
      k?: number;
      categoryHint?: string | null;
      entityKinds?: string[];
      lexicalQueries?: string[];
      semanticQueries?: string[];
      constraintSelectivity?: 'low' | 'medium' | 'high';
      disableSemantic?: boolean;
      disableCapability?: boolean;
      allowRecovery?: boolean;
      routeTimeoutMs?: number;
      asOf?: string;
    },
  ): Promise<DiscoverResult> {
    const k = Math.min(250, Math.max(1, input.k ?? MAX_DIVERSE_CANDIDATES));
    const model = this.ai.embeddingModel;
    const timeoutMs = input.routeTimeoutMs ?? 8_000;
    const variants = [...new Set([...queryVariants(input.query), ...(input.lexicalQueries ?? []).map((s) => s.trim()).filter(Boolean)])].slice(0, 6);
    const routes: RouteOutcome[] = [];

    const runPass = async (passVariants: string[], categoryHint: string | null, isRecoveryPass = false) => {
      const budgets = computeAdaptiveRetrievalBudgets({
        k,
        constraintSelectivity: input.constraintSelectivity,
        isRecoveryPass,
      });
      const projectionFilter = this.projectionChunkFilter(input.projection);
      const kindFilter = input.entityKinds?.length ? sql`AND e.entity_kind = ANY(${textArray(input.entityKinds)})` : sql``;
      const catFilter = categoryHint ? sql`AND e.category_slug = ${categoryHint}` : sql``;

      // 1+3) Exact identity + Lexical (FTS + pg_trgm + token-level fuzzy rescue) in ONE single
      //      tenant transaction so a single discover() call never opens unnecessary parallel DB sessions!
      const exactAndLexicalPromise = (async () => {
        const started = Date.now();
        const CONVERSATIONAL_FILLER = new Set([
          'i', 'we', 'me', 'my', 'our', 'you', 'your', 'want', 'need', 'looking', 'look', 'for',
          'show', 'give', 'tell', 'find', 'search', 'get', 'list', 'please', 'pls', 'plz', 'can',
          'could', 'would', 'do', 'does', 'have', 'has', 'is', 'are', 'a', 'an', 'the', 'some',
          'any', 'something', 'anything', 'about', 'us', 'sir', 'bhai', 'hello', 'hi', 'hey',
          'mujhe', 'hume', 'hum', 'mera', 'meri', 'mere', 'chahiye', 'chaiye', 'batao', 'bataiye',
          'dikhao', 'dikhaiye', 'kya', 'koi', 'ek', 'hai', 'hain', 'ho', 'ka', 'ki', 'ke', 'ko',
        ]);
        const stripFiller = (text: string): string => {
          const kept = normalizeText(normalizeCompoundWords(text))
            .split(/\s+/)
            .filter((tok) => tok.length >= 2 && !CONVERSATIONAL_FILLER.has(tok));
          return kept.join(' ').trim();
        };

        type ExactRow = { entity_id: string; entity_key: string; title: string; evidence_id: string | null };
        type LexRow = {
          chunk_id: string;
          entity_id: string | null;
          title: string | null;
          content: string;
          evidence_id: string | null;
          source_id: string;
          source_version_id: string;
          active_version_id: string | null;
          rank: number;
        };

        try {
          const clean = normalizeIdentifierCode(input.query);
          const idv = buildIdentifierLookupVariants(clean);
          const exactNorm = normalizeText(clean);
          const tokens = clean.match(/\b[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+)+\b/g) ?? [];
          const needles = [...new Set([idv.lower, ...tokens.map((t) => t.toLowerCase())])].slice(0, 6);
          const normNeedles = [...new Set([exactNorm, ...tokens.map((t) => normalizeText(t))])].filter(Boolean).slice(0, 6);

          const safeVariants = [...new Set(
            passVariants
              .flatMap((v) => {
                const compoundNorm = normalizeCompoundWords(v);
                const stripped = stripFiller(compoundNorm);
                return stripped ? [stripped] : [compoundNorm.trim()];
              })
              .filter((v) => v.length > 0),
          )];

          const { exactRows, lexicalRows } = await this.run(ws, async (tx) => {
            const exRows = await q<ExactRow>(
              tx,
              sql`SELECT DISTINCT e.id AS entity_id, e.entity_key, e.title, e.evidence_id
                  FROM knowledge_entities e
                  LEFT JOIN knowledge_aliases a ON a.workspace_id = e.workspace_id AND a.entity_id = e.id
                  WHERE e.workspace_id = ${ws} AND ${liveEntity('e', input.projection)} ${kindFilter}
                    AND (
                      lower(e.entity_key) = ANY(${textArray(needles)})
                      OR a.alias_norm = ANY(${textArray(normNeedles)})
                      OR (length(${idv.compact}) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = ${idv.compact})
                      OR (length(${idv.ocrCompact}) >= 4 AND regexp_replace(lower(e.entity_key), '[\\s\\-_/.]+', '', 'g') = ${idv.ocrCompact})
                    )
                  ORDER BY e.entity_key
                  LIMIT 20`,
            );

            if (!safeVariants.length) {
              return { exactRows: exRows, lexicalRows: [] as LexRow[] };
            }

            const tsQuerySimple = sql`(${sql.join(safeVariants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`;
            const tsQueryEnglish = sql`(${sql.join(safeVariants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`;
            const synVariants = [...new Set(safeVariants.flatMap((v) => expandQuerySynonymsForSearch(v, 3)))].slice(0, 4);
            const hasSyn = synVariants.length > 0;
            const tsQuerySynSimple = hasSyn
              ? sql`(${sql.join(synVariants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`
              : null;
            const tsQuerySynEnglish = hasSyn
              ? sql`(${sql.join(synVariants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`
              : null;
            const coreVariants = [
              ...new Set(
                safeVariants
                  .flatMap((v) => extractCoreLexicalPhrases(v))
                  .filter((p) => !safeVariants.includes(p) && !synVariants.includes(p)),
              ),
            ].slice(0, 4);
            const hasCore = coreVariants.length > 0;
            const tsQueryCoreSimple = hasCore
              ? sql`(${sql.join(coreVariants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`
              : null;
            const tsQueryCoreEnglish = hasCore
              ? sql`(${sql.join(coreVariants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`
              : null;
            const synRankExpr =
              tsQuerySynSimple && tsQuerySynEnglish
                ? sql`+ GREATEST(
                        ts_rank(to_tsvector('simple', c.content), ${tsQuerySynSimple}),
                        ts_rank(to_tsvector('english', c.content), ${tsQuerySynEnglish})
                      ) * 0.55`
                : sql``;
            const coreRankExpr =
              tsQueryCoreSimple && tsQueryCoreEnglish
                ? sql`+ GREATEST(
                        ts_rank(to_tsvector('simple', c.content), ${tsQueryCoreSimple}),
                        ts_rank(to_tsvector('english', c.content), ${tsQueryCoreEnglish})
                      ) * 0.35`
                : sql``;
            const synWhereExpr =
              tsQuerySynSimple && tsQuerySynEnglish
                ? sql`OR to_tsvector('simple', c.content) @@ ${tsQuerySynSimple}
                      OR to_tsvector('english', c.content) @@ ${tsQuerySynEnglish}`
                : sql``;
            const coreWhereExpr =
              tsQueryCoreSimple && tsQueryCoreEnglish
                ? sql`OR to_tsvector('simple', c.content) @@ ${tsQueryCoreSimple}
                      OR to_tsvector('english', c.content) @@ ${tsQueryCoreEnglish}`
                : sql``;
            const norm = normalizeText(safeVariants[0] || safeVariants[safeVariants.length - 1]);

            if (norm.length >= 3) {
              await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.36', true)`);
            }
            let lexRows = await q<LexRow>(
              tx,
              sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                         c.source_id, c.source_version_id, s.active_version_id,
                         (GREATEST(
                            ts_rank(to_tsvector('simple', c.content), ${tsQuerySimple}),
                            ts_rank(to_tsvector('english', c.content), ${tsQueryEnglish})
                          )
                          ${synRankExpr}
                          ${coreRankExpr}
                          + COALESCE((SELECT max(word_similarity(${norm}, a.alias_norm)) FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id), 0)
                          + COALESCE(word_similarity(${norm}, e.title), 0) * 0.70)::float AS rank
                  FROM knowledge_chunks c
                  JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                  LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                  WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
                    AND s.deleted_at IS NULL AND c.generation = s.active_generation
                    AND (c.entity_id IS NULL OR e.status = 'active')
                    ${kindFilter} ${catFilter}
                    AND (
                      to_tsvector('simple', c.content) @@ ${tsQuerySimple}
                      OR to_tsvector('english', c.content) @@ ${tsQueryEnglish}
                      ${synWhereExpr}
                      ${coreWhereExpr}
                      OR (length(${norm}) >= 3 AND EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id AND ${norm} <% a.alias_norm))
                      OR (length(${norm}) >= 3 AND e.title IS NOT NULL AND ${norm} <% e.title)
                    )
                  ORDER BY rank DESC
                  LIMIT ${budgets.lexical}`,
            );

            // Token-level pg_trgm typo rescue (runs inside the SAME transaction when primary FTS/phrase returned < 3 hits):
            // Recovers multi-word spelling mistakes like "stanless steel hand dyer" or "automatc soab dispensor 1000ml"
            // so even when embeddings are unavailable or degraded, genuine catalog matches are retrieved cleanly!
            if (lexRows.length < 3) {
              const typoTokens = norm
                .split(/\s+/)
                .filter((t) => t.length >= 4 && !/^\d+$/.test(t))
                .slice(0, 5);
              if (typoTokens.length >= 1) {
                await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.50', true)`);
                const tokConds = typoTokens.map((tok) => sql`${tok} <% e.title`);
                const tokScoreSum = sql.join(
                  typoTokens.map((tok) => sql`COALESCE(word_similarity(${tok}, e.title), 0)`),
                  sql` + `,
                );
                const rescued = await q<LexRow>(
                  tx,
                  sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                             c.source_id, c.source_version_id, s.active_version_id,
                             ((${tokScoreSum}) / ${typoTokens.length})::float AS rank
                      FROM knowledge_chunks c
                      JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                      JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                      WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
                        AND s.deleted_at IS NULL AND c.generation = s.active_generation
                        AND e.status = 'active'
                        ${kindFilter} ${catFilter}
                        AND (${sql.join(tokConds, sql` OR `)})
                      ORDER BY rank DESC
                      LIMIT ${Math.min(budgets.lexical, 30)}`,
                );
                if (rescued.length > 0) {
                  const seenChunks = new Set(lexRows.map((r) => r.chunk_id));
                  for (const row of rescued) {
                    if (!seenChunks.has(row.chunk_id)) {
                      seenChunks.add(row.chunk_id);
                      lexRows.push(row);
                    }
                  }
                }
              }
            }

            return { exactRows: exRows, lexicalRows: lexRows };
          });

          const dur = Date.now() - started;
          routes.push({ route: 'exact', status: exactRows.length ? 'ok' : 'empty', hitCount: exactRows.length, durationMs: dur, safeError: null });
          routes.push({ route: 'lexical', status: lexicalRows.length ? 'ok' : 'empty', hitCount: lexicalRows.length, durationMs: dur, safeError: null });
          return { exactRows, lexicalRows };
        } catch (err) {
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Exact/Lexical route failed');
          const dur = Date.now() - started;
          routes.push({ route: 'exact', status: 'error', hitCount: 0, durationMs: dur, safeError: 'Exact lookup temporarily unavailable' });
          routes.push({ route: 'lexical', status: 'error', hitCount: 0, durationMs: dur, safeError: 'Lexical search temporarily unavailable' });
          return { exactRows: [] as ExactRow[], lexicalRows: [] as LexRow[] };
        }
      })();

      // 2) Capability discovery route
      const capabilityPromise = (async () => {
        const started = Date.now();
        if (input.disableCapability) {
          routes.push({ route: 'capability', status: 'skipped', hitCount: 0, durationMs: 0, safeError: null });
          return { status: 'unmapped' as const, matchedConcepts: [], hits: [] as CapabilityDiscoveryHit[] };
        }
        try {
          const res = await this.capabilities.discoverByNeed(ws, passVariants.join(' '), input.projection, {
            asOf: input.asOf,
            limit: budgets.capability,
            entityKinds: input.entityKinds,
          });
          routes.push({
            route: 'capability',
            status: res.hits.length ? 'ok' : 'empty',
            hitCount: res.hits.length,
            durationMs: Date.now() - started,
            safeError: null,
          });
          return res;
        } catch (err) {
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Capability route failed');
          routes.push({ route: 'capability', status: 'error', hitCount: 0, durationMs: Date.now() - started, safeError: 'Capability discovery unavailable' });
          return { status: 'unmapped' as const, matchedConcepts: [], hits: [] as CapabilityDiscoveryHit[] };
        }
      })();

      // 4) Semantic vector route — batched, bounded, isolated failure, SINGLE tenant transaction!
      const semanticPromise = (async () => {
        const started = Date.now();
        if (input.disableSemantic) {
          routes.push({ route: 'semantic', status: 'skipped', hitCount: 0, durationMs: 0, safeError: null });
          return [];
        }
        try {
          const allQueries = [...new Set([...passVariants.map((v) => normalizeCompoundWords(v)), ...(input.semanticQueries ?? [])])]
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 4);
          if (!allQueries.length) {
            routes.push({ route: 'semantic', status: 'empty', hitCount: 0, durationMs: 0, safeError: null });
            return [];
          }
          const embedded = await this.ai.embedBatch(allQueries, { timeoutMs });
          if (embedded.model !== model) {
            throw new Error(`Embedding model mismatch: expected ${model}, got ${embedded.model}`);
          }
          const vectors = embedded.vectors.map((v) => `[${v.join(',')}]`);

          // Issue index-friendly single-vector `ORDER BY emb.embedding <=> $vec LIMIT N` queries
          // sequentially on ONE pooled tenant transaction (avoiding connection-pool fanout!).
          type SemanticRow = {
            chunk_id: string;
            entity_id: string | null;
            title: string | null;
            content: string;
            evidence_id: string | null;
            source_id: string;
            source_version_id: string;
            active_version_id: string | null;
            distance: number;
          };
          const perVectorLimit = vectors.length === 1 ? budgets.semantic : Math.max(30, Math.ceil(budgets.semantic / Math.min(vectors.length, 2)));
          const perVectorResults = await this.run(ws, async (tx) => {
            await tx.execute(sql`SELECT
              CASE WHEN current_setting('hnsw.ef_search', true) IS NOT NULL THEN set_config('hnsw.ef_search', '100', true) END,
              CASE WHEN current_setting('hnsw.iterative_scan', true) IS NOT NULL THEN set_config('hnsw.iterative_scan', 'relaxed_order', true) END`);
            const batches: SemanticRow[][] = [];
            for (const vecLit of vectors) {
              const vecRows = await q<SemanticRow>(
                tx,
                sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                           c.source_id, c.source_version_id, s.active_version_id,
                           (emb.embedding <=> ${vecLit}::vector)::float AS distance
                    FROM knowledge_embeddings emb
                    JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id
                    JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                    LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                    WHERE emb.workspace_id = ${ws} AND emb.model = ${model}
                      AND c.status = 'active' AND ${projectionFilter}
                      AND s.deleted_at IS NULL AND c.generation = s.active_generation
                      AND (c.entity_id IS NULL OR e.status = 'active')
                      ${kindFilter} ${catFilter}
                    ORDER BY emb.embedding <=> ${vecLit}::vector ASC
                    LIMIT ${perVectorLimit}`,
              );
              batches.push(vecRows);
            }
            return batches;
          });
          const bestByChunk = new Map<string, SemanticRow>();
          for (const batch of perVectorResults) {
            for (const row of batch) {
              const prev = bestByChunk.get(row.chunk_id);
              if (!prev || row.distance < prev.distance) bestByChunk.set(row.chunk_id, row);
            }
          }
          const rows = [...bestByChunk.values()]
            .sort((a, b) => a.distance - b.distance)
            .slice(0, budgets.semantic);
          routes.push({ route: 'semantic', status: rows.length ? 'ok' : 'empty', hitCount: rows.length, durationMs: Date.now() - started, safeError: null });
          return rows;
        } catch (err) {
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Semantic route degraded (lexical/structured unaffected)');
          routes.push({
            route: 'semantic',
            status: 'error',
            hitCount: 0,
            durationMs: Date.now() - started,
            safeError: 'Semantic search is temporarily unavailable; exact, structured, and keyword search remained active.',
          });
          return [];
        }
      })();

      const [{ exactRows, lexicalRows }, capabilityRes, semanticRows] = await Promise.all([
        exactAndLexicalPromise,
        capabilityPromise,
        semanticPromise,
      ]);

      return { exactRows, capabilityRes, lexicalRows, semanticRows };
    };

    // Pass 1
    let pass = await runPass(variants, input.categoryHint ?? null, false);
    let recoveryApplied = false;
    let recoveryReason: string | null = null;

    // Bounded second-pass recovery: trigger when pass 1 returned zero or weak unique-entity coverage.
    const uniquePass1Entities = new Set([
      ...pass.exactRows.map((r) => r.entity_id),
      ...pass.capabilityRes.hits.map((h) => h.entityId),
      ...pass.lexicalRows.map((r) => r.entity_id ?? r.chunk_id),
      ...pass.semanticRows.map((r) => r.entity_id ?? r.chunk_id),
    ]).size;
    const weakCoverage = uniquePass1Entities === 0 || (k >= 8 && uniquePass1Entities < Math.min(k, 3) && Boolean(input.categoryHint));
    if (input.allowRecovery !== false && weakCoverage) {
      const broadenedTokens = variants
        .flatMap((v) =>
          normalizeText(v)
            .split(/[^a-z0-9\p{Script=Devanagari}]+/u)
            .filter((t) => t.length >= 3),
        )
        .slice(0, 8);
      if (input.categoryHint || broadenedTokens.length > 1) {
        recoveryApplied = true;
        recoveryReason = input.categoryHint
          ? 'relaxed_inferred_category_and_expanded_terms'
          : 'expanded_alternate_terms';
        const extraVariants = [...new Set([...variants, ...broadenedTokens.slice(0, 4)])];
        const recovered = await runPass(extraVariants, null, true);
        const recUnique = new Set([
          ...recovered.exactRows.map((r) => r.entity_id),
          ...recovered.capabilityRes.hits.map((h) => h.entityId),
          ...recovered.lexicalRows.map((r) => r.entity_id ?? r.chunk_id),
          ...recovered.semanticRows.map((r) => r.entity_id ?? r.chunk_id),
        ]).size;
        if (recUnique >= uniquePass1Entities) {
          pass = recovered;
        }
      }
    }

    // Entity-level 1-based weighted RRF fusion:
    //   score(entity) = sum(weight[group] / (60 + bestRankInGroup))
    // Duplicate chunks for the same entity collapse to bestRankInGroup (1-based).
    interface Aggregated {
      key: string;
      entityId: string | null;
      bestRanks: Partial<Record<RetrievalRouteName, number>>;
      snippets: string[];
      chunkIds: Set<string>;
      evidenceIds: Set<string>;
      indexLag: boolean;
      capHits: CapabilityDiscoveryHit[];
    }
    const agg = new Map<string, Aggregated>();
    const touch = (key: string, entityId: string | null): Aggregated => {
      let cur = agg.get(key);
      if (!cur) {
        cur = { key, entityId, bestRanks: {}, snippets: [], chunkIds: new Set(), evidenceIds: new Set(), indexLag: false, capHits: [] };
        agg.set(key, cur);
      }
      return cur;
    };
    const recordRank = (entry: Aggregated, route: RetrievalRouteName, rankOneBased: number) => {
      const prev = entry.bestRanks[route];
      if (prev === undefined || rankOneBased < prev) entry.bestRanks[route] = rankOneBased;
    };

    // Route 1: exact
    const exactSeen = new Set<string>();
    let exactRank = 0;
    for (const r of pass.exactRows) {
      if (exactSeen.has(r.entity_id)) continue;
      exactSeen.add(r.entity_id);
      exactRank += 1;
      const e = touch(r.entity_id, r.entity_id);
      recordRank(e, 'exact', exactRank);
      if (r.evidence_id) e.evidenceIds.add(r.evidence_id);
    }

    // Route 2: capability
    const capSeen = new Set<string>();
    let capRank = 0;
    for (const h of pass.capabilityRes.hits) {
      const e = touch(h.entityId, h.entityId);
      e.capHits.push(h);
      e.evidenceIds.add(h.evidenceId);
      if (!capSeen.has(h.entityId)) {
        capSeen.add(h.entityId);
        capRank += 1;
        recordRank(e, 'capability', capRank);
      }
    }

    // Route 3: lexical (entity-level collapse)
    const lexSeen = new Set<string>();
    let lexRank = 0;
    for (const r of pass.lexicalRows) {
      const key = r.entity_id ?? `chunk:${r.chunk_id}`;
      const e = touch(key, r.entity_id);
      e.chunkIds.add(r.chunk_id);
      if (r.evidence_id) e.evidenceIds.add(r.evidence_id);
      if (e.snippets.length < 3 && !e.snippets.includes(r.content)) e.snippets.push(r.content);
      if (r.active_version_id && r.source_version_id !== r.active_version_id) e.indexLag = true;
      if (!lexSeen.has(key)) {
        lexSeen.add(key);
        lexRank += 1;
        recordRank(e, 'lexical', lexRank);
      }
    }

    // Route 4: semantic (entity-level collapse)
    const semSeen = new Set<string>();
    let semRank = 0;
    for (const r of pass.semanticRows) {
      const key = r.entity_id ?? `chunk:${r.chunk_id}`;
      const e = touch(key, r.entity_id);
      e.chunkIds.add(r.chunk_id);
      if (r.evidence_id) e.evidenceIds.add(r.evidence_id);
      if (e.snippets.length < 3 && !e.snippets.includes(r.content)) e.snippets.push(r.content);
      if (r.active_version_id && r.source_version_id !== r.active_version_id) e.indexLag = true;
      if (!semSeen.has(key)) {
        semSeen.add(key);
        semRank += 1;
        recordRank(e, 'semantic', semRank);
      }
    }

    // Compute 1-based weighted RRF scores; absent routes contribute 0
    const scored = [...agg.values()]
      .map((entry) => {
        let score = 0;
        for (const [route, rank] of Object.entries(entry.bestRanks) as Array<[RetrievalRouteName, number]>) {
          if (rank > 0) score += ROUTE_WEIGHTS[route] / (RRF_K + rank);
        }
        return { entry, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, k);

    // Active-evidence rehydration: verify every entity against LIVE DB state & pull current facts, observations & chunk_evidence
    const entityIds = scored.map((s) => s.entry.entityId).filter((id): id is string => Boolean(id));
    const chunkIds = [...new Set(scored.flatMap((s) => [...s.entry.chunkIds]))];

    const rehydrated = await this.run(ws, async (tx) => {
      const entities = entityIds.length
        ? await q<{
            id: string;
            entity_kind: string;
            entity_key: string;
            title: string;
            category_slug: string;
            owner_source_id: string;
            source_version_id: string;
            visibility: string;
            evidence_id: string | null;
          }>(
            tx,
            sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.category_slug, e.owner_source_id, e.source_version_id, e.visibility, e.evidence_id
                FROM knowledge_entities e
                WHERE e.workspace_id = ${ws} AND e.id = ANY(${uuidArray(entityIds)}) AND ${liveEntity('e', input.projection)}`,
          )
        : [];

      const liveIds = entities.map((e) => e.id);
      const facts = liveIds.length
        ? await q<{
            id: string;
            entity_id: string;
            field_key: string;
            value_state: string;
            value_text: string | null;
            value_numeric: string | null;
            range_min: string | null;
            range_max: string | null;
            qualifier: string | null;
            unit: string | null;
            currency: string | null;
            basis: string | null;
            conditions: Record<string, unknown>;
            visibility: string;
            evidence_id: string;
            source_version_id: string;
          }>(
            tx,
            sql`SELECT id, entity_id, field_key, value_state, value_text, value_numeric::text, range_min::text, range_max::text,
                       qualifier, unit, currency, basis, conditions, visibility, evidence_id, source_version_id
                FROM knowledge_facts
                WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(liveIds)}) AND is_current
                  ${input.projection === 'buyer' ? sql`AND visibility <> 'internal_only'` : sql``}
                ORDER BY field_key`,
          )
        : [];
      const obs = liveIds.length
        ? await q<{
            id: string;
            entity_id: string;
            observation_kind: string;
            value_state: string;
            amount: string | null;
            currency: string | null;
            quantity: string | null;
            unit: string | null;
            basis: string | null;
            price_list_scope: string | null;
            location: string | null;
            min_quantity: string | null;
            reservations_deducted: boolean | null;
            valid_from: string | null;
            valid_to: string | null;
            observed_at: string;
            visibility: string;
            evidence_id: string;
            source_version_id: string;
          }>(
            tx,
            sql`SELECT id, entity_id, observation_kind, value_state, amount::text, currency, quantity::text, unit, basis,
                       price_list_scope, location, min_quantity::text, reservations_deducted, valid_from, valid_to,
                       observed_at, visibility, evidence_id, source_version_id
                FROM knowledge_commercial_observations
                WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(liveIds)}) AND is_current
                  AND ${obsVisible('knowledge_commercial_observations', input.projection)}
                ORDER BY observed_at DESC`,
          )
        : [];
      const chunkEv = chunkIds.length
        ? await q<{ chunk_id: string; evidence_id: string }>(
            tx,
            sql`SELECT ce.chunk_id, ce.evidence_id
                FROM chunk_evidence ce
                JOIN knowledge_evidence ev ON ev.workspace_id = ce.workspace_id AND ev.id = ce.evidence_id
                JOIN knowledge_sources s ON s.workspace_id = ev.workspace_id AND s.id = ev.source_id
                WHERE ce.workspace_id = ${ws} AND ce.chunk_id = ANY(${uuidArray(chunkIds)})
                  AND s.deleted_at IS NULL
                  ${input.projection === 'buyer' ? sql`AND ev.visibility <> 'internal_only'` : sql``}`,
          )
        : [];

      return { entities, facts, obs, chunkEv };
    });

    const entityById = new Map(rehydrated.entities.map((e) => [e.id, e]));
    const factsByEntity = new Map<string, RehydratedFact[]>();
    for (const f of rehydrated.facts) {
      const list = factsByEntity.get(f.entity_id) ?? [];
      list.push({
        factId: f.id,
        fieldKey: f.field_key,
        valueState: f.value_state,
        valueText: f.value_text,
        valueNumeric: f.value_numeric,
        rangeMin: f.range_min,
        rangeMax: f.range_max,
        qualifier: f.qualifier,
        unit: f.unit,
        currency: f.currency,
        basis: f.basis,
        conditions: f.conditions ?? {},
        visibility: f.visibility,
        evidenceId: f.evidence_id,
        sourceVersionId: f.source_version_id,
      });
      factsByEntity.set(f.entity_id, list);
    }

    const obsByEntity = new Map<string, RehydratedObservation[]>();
    for (const o of rehydrated.obs) {
      const list = obsByEntity.get(o.entity_id) ?? [];
      list.push({
        id: o.id,
        kind: o.observation_kind,
        valueState: o.value_state,
        amount: o.amount,
        currency: o.currency,
        quantity: o.quantity,
        unit: o.unit,
        basis: o.basis,
        scope: o.price_list_scope,
        location: o.location,
        minQuantity: o.min_quantity,
        reservationsDeducted: o.reservations_deducted,
        validFrom: o.valid_from,
        validTo: o.valid_to,
        observedAt: o.observed_at,
        visibility: o.visibility,
        evidenceId: o.evidence_id,
        sourceVersionId: o.source_version_id,
      });
      obsByEntity.set(o.entity_id, list);
    }

    const evByChunk = new Map<string, string[]>();
    for (const row of rehydrated.chunkEv) {
      const list = evByChunk.get(row.chunk_id) ?? [];
      list.push(row.evidence_id);
      evByChunk.set(row.chunk_id, list);
    }

    const sourceVersions = new Set<string>();
    const candidates: DiscoveryCandidate[] = [];

    for (const { entry, score } of scored) {
      const live = entry.entityId ? entityById.get(entry.entityId) ?? null : null;
      // Drop entities that were archived or revoked between chunk generation and now!
      if (entry.entityId && !live) continue;

      const entityFacts = live ? factsByEntity.get(live.id) ?? [] : [];
      const entityObs = live ? obsByEntity.get(live.id) ?? [] : [];
      if (live) sourceVersions.add(live.source_version_id);

      const evidenceIds = new Set<string>(entry.evidenceIds);
      if (live?.evidence_id) evidenceIds.add(live.evidence_id);
      for (const cid of entry.chunkIds) {
        for (const eid of evByChunk.get(cid) ?? []) evidenceIds.add(eid);
      }
      for (const f of entityFacts) evidenceIds.add(f.evidenceId);
      for (const o of entityObs) evidenceIds.add(o.evidenceId);

      // When indexLag is true (v2 published, v1 chunk still active), rebuild snippet from active rehydrated facts
      // so withdrawn v1 text NEVER enters the answer model context!
      const safeSnippets =
        entry.indexLag && live
          ? [
              `${live.title} (${live.entity_key})\n` +
                entityFacts.map((f) => `${f.fieldKey}: ${f.valueText ?? f.valueNumeric ?? f.valueState}`).join('\n'),
            ]
          : entry.snippets;

      candidates.push({
        entityId: live?.id ?? null,
        entityKind: live?.entity_kind ?? null,
        code: live?.entity_key ?? null,
        title: live?.title ?? null,
        categorySlug: live?.category_slug ?? null,
        sourceId: live?.owner_source_id ?? null,
        sourceVersionId: live?.source_version_id ?? null,
        visibility: live?.visibility ?? null,
        score: Number(score.toFixed(6)),
        routes: entry.bestRanks,
        contentSnippets: safeSnippets,
        evidenceIds: [...evidenceIds],
        chunkIds: [...entry.chunkIds],
        indexLag: entry.indexLag,
        capabilities: entry.capHits.map((c) => ({
          conceptKey: c.conceptKey,
          conceptLabel: c.conceptLabel,
          role: c.role,
          polarity: c.polarity,
          conditions: c.conditions,
          evidenceId: c.evidenceId,
        })),
        facts: entityFacts,
        observations: entityObs,
      });
    }

    const degraded = routes.some((r) => r.status === 'error' || r.status === 'degraded');
    return {
      model,
      queryVariants: variants,
      routes,
      recoveryApplied,
      recoveryReason,
      capabilityStatus: input.disableCapability ? 'skipped' : pass.capabilityRes.status,
      matchedConcepts: pass.capabilityRes.matchedConcepts,
      candidates,
      sourceVersions: [...sourceVersions],
      degraded,
    };
  }

  /**
   * High-throughput set-based batched discovery for RFQ unresolved tails.
   *
   * Properties:
   *  - Deduplicates queries and embeds in batches of 64 (16 calls for 1,000 unique lines,
   *    1 call for 10 repeated lines, 0 calls when embeddings are disabled/absent).
   *  - Runs set-based lateral lexical and vector queries with per-group LIMIT quotas so
   *    popular items never crowd out rare matches in another group.
   *  - Runs batched capability discovery over the cached approved concept dictionary.
   *  - Rehydrates active entities, facts, observations, and evidence in ONE pass per wave.
   */
  async discoverBatch(
    ws: string,
    input: {
      queries: Array<{ key: string; query: string }>;
      projection: Projection;
      k?: number;
      disableSemantic?: boolean;
      disableCapability?: boolean;
      embedBatchSize?: number;
      routeTimeoutMs?: number;
      asOf?: string;
    },
  ): Promise<Map<string, DiscoverResult>> {
    const out = new Map<string, DiscoverResult>();
    if (!input.queries.length) return out;

    const k = Math.min(25, Math.max(1, input.k ?? 5));
    const perGroupLimit = Math.max(k * 3, 12);
    const model = this.ai.embeddingModel;
    const timeoutMs = input.routeTimeoutMs ?? 12_000;
    const embedBatchSize = Math.max(1, Math.min(128, input.embedBatchSize ?? 64));
    const projectionFilter = this.projectionChunkFilter(input.projection);

    const prepared = input.queries.map((item) => {
      const trimmed = normalizeCompoundWords(item.query.trim());
      const variants = queryVariants(trimmed);
      const qtext = variants[0] || trimmed;
      const norm = normalizeText(qtext);
      const syn = expandQuerySynonymsForSearch(qtext, 1)[0] ?? '';
      return { key: item.key, rawQuery: trimmed, qtext, norm, syn, variants };
    });

    // 1) Batched capability discovery (0 SQL when approved concepts are empty/unmatched)
    const capStarted = Date.now();
    let capMap = new Map<string, CapabilityDiscoveryResult>();
    let capError: string | null = null;
    if (!input.disableCapability) {
      try {
        capMap = await this.capabilities.discoverByNeedBatch(
          ws,
          prepared.map((p) => ({ key: p.key, query: p.variants.join(' ') })),
          input.projection,
          { asOf: input.asOf, limit: perGroupLimit },
        );
      } catch (err) {
        capError = 'Capability discovery unavailable';
        this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Batched capability discovery failed');
      }
    }
    const capDurationMs = Date.now() - capStarted;

    // 2) Set-based batched lexical lateral search (per-group quota!)
    type LexicalBatchRow = {
      qkey: string;
      chunk_id: string;
      entity_id: string | null;
      title: string | null;
      content: string;
      evidence_id: string | null;
      source_id: string;
      source_version_id: string;
      active_version_id: string | null;
      rank: number;
    };
    const lexByKey = new Map<string, LexicalBatchRow[]>();
    const lexStarted = Date.now();
    let lexError: string | null = null;
    const nonEmptyLex = prepared.filter((p) => p.qtext.length >= 2);
    if (nonEmptyLex.length > 0) {
      try {
        await this.run(ws, async (tx) => {
          await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.38', true)`);
          for (const batch of slices(nonEmptyLex, 128)) {
            const payload = batch.map((b) => ({
              qkey: b.key,
              qtext: b.qtext.slice(0, 500),
              norm: b.norm.slice(0, 200),
              syn: b.syn.slice(0, 300),
            }));
            const rows = await q<LexicalBatchRow>(
              tx,
              sql`WITH req AS (
                    SELECT qkey, qtext, norm, syn
                    FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS x(qkey text, qtext text, norm text, syn text)
                  )
                  SELECT req.qkey, m.chunk_id, m.entity_id, m.title, m.content, m.evidence_id,
                         m.source_id, m.source_version_id, m.active_version_id, m.rank
                  FROM req
                  CROSS JOIN LATERAL (
                    SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                           c.source_id, c.source_version_id, s.active_version_id,
                           (GREATEST(
                              ts_rank(to_tsvector('simple', c.content), plainto_tsquery('simple', req.qtext)),
                              ts_rank(to_tsvector('english', c.content), websearch_to_tsquery('english', req.qtext)),
                              CASE WHEN req.syn <> '' THEN ts_rank(to_tsvector('english', c.content), websearch_to_tsquery('english', req.syn)) * 0.65 ELSE 0 END
                            )
                            + COALESCE((SELECT max(word_similarity(req.norm, a.alias_norm)) FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id), 0) * 0.7
                            + COALESCE(word_similarity(req.norm, e.title), 0) * 0.65)::float AS rank
                    FROM knowledge_chunks c
                    JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                    LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                    WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
                      AND s.deleted_at IS NULL AND c.generation = s.active_generation
                      AND (c.entity_id IS NULL OR e.status = 'active')
                      AND (
                        to_tsvector('simple', c.content) @@ plainto_tsquery('simple', req.qtext)
                        OR to_tsvector('english', c.content) @@ websearch_to_tsquery('english', req.qtext)
                        OR (req.syn <> '' AND to_tsvector('english', c.content) @@ websearch_to_tsquery('english', req.syn))
                        OR (length(req.norm) >= 3 AND e.title IS NOT NULL AND req.norm <% e.title)
                        OR (length(req.norm) >= 3 AND EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id AND req.norm <% a.alias_norm))
                      )
                    ORDER BY rank DESC
                    LIMIT ${perGroupLimit}
                  ) m`,
            );
            for (const row of rows) {
              const list = lexByKey.get(row.qkey) ?? [];
              list.push(row);
              lexByKey.set(row.qkey, list);
            }
          }
        });
      } catch (err) {
        lexError = 'Lexical search temporarily unavailable';
        this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Batched lexical discovery failed');
      }
    }
    const lexDurationMs = Date.now() - lexStarted;

    // 3) Batched semantic vector search (64 inputs per embedBatch call + lateral top-k per group)
    type SemanticBatchRow = {
      qkey: string;
      chunk_id: string;
      entity_id: string | null;
      title: string | null;
      content: string;
      evidence_id: string | null;
      source_id: string;
      source_version_id: string;
      active_version_id: string | null;
      distance: number;
    };
    const semByKey = new Map<string, SemanticBatchRow[]>();
    const semStarted = Date.now();
    let semError: string | null = null;

    if (!input.disableSemantic) {
      // Deduplicate identical query texts before embedding so repeated texts are embedded once
      const uniqueTexts: string[] = [];
      const keysByText = new Map<string, string[]>();
      for (const p of prepared) {
        const txt = p.rawQuery;
        if (!txt) continue;
        const existing = keysByText.get(txt);
        if (existing) {
          existing.push(p.key);
        } else {
          keysByText.set(txt, [p.key]);
          uniqueTexts.push(txt);
        }
      }

      if (uniqueTexts.length > 0) {
        const vectorByKey: Array<{ qkey: string; vec: string }> = [];
        try {
          for (const textChunk of slices(uniqueTexts, embedBatchSize)) {
            const embedded = await this.ai.embedBatch(textChunk, { timeoutMs });
            if (embedded.model !== model) {
              throw new Error(`Embedding model mismatch: expected ${model}, got ${embedded.model}`);
            }
            for (let i = 0; i < textChunk.length; i += 1) {
              const vec = embedded.vectors[i];
              if (!vec?.length) continue;
              const vecLit = `[${vec.join(',')}]`;
              for (const qkey of keysByText.get(textChunk[i]) ?? []) {
                vectorByKey.push({ qkey, vec: vecLit });
              }
            }
          }

          if (vectorByKey.length > 0) {
            await this.run(ws, async (tx) => {
              await tx.execute(sql`SELECT
                CASE WHEN current_setting('hnsw.ef_search', true) IS NOT NULL THEN set_config('hnsw.ef_search', '100', true) END,
                CASE WHEN current_setting('hnsw.iterative_scan', true) IS NOT NULL THEN set_config('hnsw.iterative_scan', 'relaxed_order', true) END`);

              for (const vecBatch of slices(vectorByKey, 64)) {
                const rows = await q<SemanticBatchRow>(
                  tx,
                  sql`WITH req AS (
                        SELECT qkey, vec::vector AS qvec
                        FROM jsonb_to_recordset(${JSON.stringify(vecBatch)}::jsonb) AS x(qkey text, vec text)
                      )
                      SELECT req.qkey, m.chunk_id, m.entity_id, m.title, m.content, m.evidence_id,
                             m.source_id, m.source_version_id, m.active_version_id, m.distance
                      FROM req
                      CROSS JOIN LATERAL (
                        SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                               c.source_id, c.source_version_id, s.active_version_id,
                               (emb.embedding <=> req.qvec)::float AS distance
                        FROM knowledge_embeddings emb
                        JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id
                        JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                        LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                        WHERE emb.workspace_id = ${ws} AND emb.model = ${model}
                          AND c.status = 'active' AND ${projectionFilter}
                          AND s.deleted_at IS NULL AND c.generation = s.active_generation
                          AND (c.entity_id IS NULL OR e.status = 'active')
                        ORDER BY emb.embedding <=> req.qvec ASC
                        LIMIT ${perGroupLimit}
                      ) m`,
                );
                const maxSemanticDistance = 0.62;
                for (const row of rows) {
                  if (row.distance > maxSemanticDistance) continue;
                  const list = semByKey.get(row.qkey) ?? [];
                  list.push(row);
                  semByKey.set(row.qkey, list);
                }
              }
            });
          }
        } catch (err) {
          semError = 'Semantic search is temporarily unavailable; exact, structured, and keyword search remained active.';
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Batched semantic discovery degraded');
        }
      }
    }
    const semDurationMs = Date.now() - semStarted;

    // 4) Per-query 1-based weighted RRF fusion + collect union of entity/chunk IDs for single-pass rehydration
    interface BatchAgg {
      key: string;
      entityId: string | null;
      bestRanks: Partial<Record<RetrievalRouteName, number>>;
      snippets: string[];
      chunkIds: Set<string>;
      evidenceIds: Set<string>;
      indexLag: boolean;
      capHits: CapabilityDiscoveryHit[];
    }
    const scoredByQuery = new Map<string, Array<{ entry: BatchAgg; score: number }>>();
    const allEntityIds = new Set<string>();
    const allChunkIds = new Set<string>();

    for (const p of prepared) {
      const agg = new Map<string, BatchAgg>();
      const touch = (key: string, entityId: string | null): BatchAgg => {
        let cur = agg.get(key);
        if (!cur) {
          cur = { key, entityId, bestRanks: {}, snippets: [], chunkIds: new Set(), evidenceIds: new Set(), indexLag: false, capHits: [] };
          agg.set(key, cur);
        }
        return cur;
      };
      const recordRank = (entry: BatchAgg, route: RetrievalRouteName, rankOneBased: number) => {
        const prev = entry.bestRanks[route];
        if (prev === undefined || rankOneBased < prev) entry.bestRanks[route] = rankOneBased;
      };

      const capHits = capMap.get(p.key)?.hits ?? [];
      const capSeen = new Set<string>();
      let capRank = 0;
      for (const h of capHits) {
        const e = touch(h.entityId, h.entityId);
        e.capHits.push(h);
        e.evidenceIds.add(h.evidenceId);
        if (!capSeen.has(h.entityId)) {
          capSeen.add(h.entityId);
          capRank += 1;
          recordRank(e, 'capability', capRank);
        }
      }

      const lexSeen = new Set<string>();
      let lexRank = 0;
      for (const r of lexByKey.get(p.key) ?? []) {
        const key = r.entity_id ?? `chunk:${r.chunk_id}`;
        const e = touch(key, r.entity_id);
        e.chunkIds.add(r.chunk_id);
        if (r.evidence_id) e.evidenceIds.add(r.evidence_id);
        if (e.snippets.length < 3 && !e.snippets.includes(r.content)) e.snippets.push(r.content);
        if (r.active_version_id && r.source_version_id !== r.active_version_id) e.indexLag = true;
        if (!lexSeen.has(key)) {
          lexSeen.add(key);
          lexRank += 1;
          recordRank(e, 'lexical', lexRank);
        }
      }

      const semSeen = new Set<string>();
      let semRank = 0;
      for (const r of semByKey.get(p.key) ?? []) {
        const key = r.entity_id ?? `chunk:${r.chunk_id}`;
        const e = touch(key, r.entity_id);
        e.chunkIds.add(r.chunk_id);
        if (r.evidence_id) e.evidenceIds.add(r.evidence_id);
        if (e.snippets.length < 3 && !e.snippets.includes(r.content)) e.snippets.push(r.content);
        if (r.active_version_id && r.source_version_id !== r.active_version_id) e.indexLag = true;
        if (!semSeen.has(key)) {
          semSeen.add(key);
          semRank += 1;
          recordRank(e, 'semantic', semRank);
        }
      }

      const scored = [...agg.values()]
        .map((entry) => {
          let score = 0;
          for (const [route, rank] of Object.entries(entry.bestRanks) as Array<[RetrievalRouteName, number]>) {
            if (rank > 0) score += ROUTE_WEIGHTS[route] / (RRF_K + rank);
          }
          return { entry, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, k);

      scoredByQuery.set(p.key, scored);
      for (const s of scored) {
        if (s.entry.entityId) allEntityIds.add(s.entry.entityId);
        for (const cid of s.entry.chunkIds) allChunkIds.add(cid);
      }
    }

    // 5) Single-pass active-evidence rehydration across the entire wave (0 SQL if zero hits!)
    const entityIds = [...allEntityIds];
    const chunkIds = [...allChunkIds];
    const entityById = new Map<string, {
      id: string;
      entity_kind: string;
      entity_key: string;
      title: string;
      category_slug: string;
      owner_source_id: string;
      source_version_id: string;
      visibility: string;
      evidence_id: string | null;
    }>();
    const factsByEntity = new Map<string, RehydratedFact[]>();
    const obsByEntity = new Map<string, RehydratedObservation[]>();
    const evByChunk = new Map<string, string[]>();

    if (entityIds.length > 0 || chunkIds.length > 0) {
      await this.run(ws, async (tx) => {
        for (const idBatch of slices(entityIds, 500)) {
          const entities = await q<{
            id: string;
            entity_kind: string;
            entity_key: string;
            title: string;
            category_slug: string;
            owner_source_id: string;
            source_version_id: string;
            visibility: string;
            evidence_id: string | null;
          }>(
            tx,
            sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.category_slug, e.owner_source_id, e.source_version_id, e.visibility, e.evidence_id
                FROM knowledge_entities e
                WHERE e.workspace_id = ${ws} AND e.id = ANY(${uuidArray(idBatch)}) AND ${liveEntity('e', input.projection)}`,
          );
          for (const e of entities) entityById.set(e.id, e);
          const liveIds = entities.map((e) => e.id);
          if (!liveIds.length) continue;

          const obs = await q<{
            id: string;
            entity_id: string;
            observation_kind: string;
            value_state: string;
            amount: string | null;
            currency: string | null;
            quantity: string | null;
            unit: string | null;
            basis: string | null;
            price_list_scope: string | null;
            location: string | null;
            min_quantity: string | null;
            reservations_deducted: boolean | null;
            valid_from: string | null;
            valid_to: string | null;
            observed_at: string;
            visibility: string;
            evidence_id: string;
            source_version_id: string;
          }>(
            tx,
            sql`SELECT id, entity_id, observation_kind, value_state, amount::text, currency, quantity::text, unit, basis,
                       price_list_scope, location, min_quantity::text, reservations_deducted, valid_from, valid_to,
                       observed_at, visibility, evidence_id, source_version_id
                FROM knowledge_commercial_observations
                WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(liveIds)}) AND is_current
                  AND ${obsVisible('knowledge_commercial_observations', input.projection)}
                ORDER BY observed_at DESC`,
          );
          for (const o of obs) {
            const list = obsByEntity.get(o.entity_id) ?? [];
            list.push({
              id: o.id,
              kind: o.observation_kind,
              valueState: o.value_state,
              amount: o.amount,
              currency: o.currency,
              quantity: o.quantity,
              unit: o.unit,
              basis: o.basis,
              scope: o.price_list_scope,
              location: o.location,
              minQuantity: o.min_quantity,
              reservationsDeducted: o.reservations_deducted,
              validFrom: o.valid_from,
              validTo: o.valid_to,
              observedAt: o.observed_at,
              visibility: o.visibility,
              evidenceId: o.evidence_id,
              sourceVersionId: o.source_version_id,
            });
            obsByEntity.set(o.entity_id, list);
          }
        }

        for (const chunkBatch of slices(chunkIds, 500)) {
          const chunkEv = await q<{ chunk_id: string; evidence_id: string }>(
            tx,
            sql`SELECT ce.chunk_id, ce.evidence_id
                FROM chunk_evidence ce
                JOIN knowledge_evidence ev ON ev.workspace_id = ce.workspace_id AND ev.id = ce.evidence_id
                JOIN knowledge_sources s ON s.workspace_id = ev.workspace_id AND s.id = ev.source_id
                WHERE ce.workspace_id = ${ws} AND ce.chunk_id = ANY(${uuidArray(chunkBatch)})
                  AND s.deleted_at IS NULL
                  ${input.projection === 'buyer' ? sql`AND ev.visibility <> 'internal_only'` : sql``}`,
          );
          for (const ce of chunkEv) {
            const list = evByChunk.get(ce.chunk_id) ?? [];
            list.push(ce.evidence_id);
            evByChunk.set(ce.chunk_id, list);
          }
        }
      });
    }

    // 6) Assemble per-query DiscoverResult
    for (const p of prepared) {
      const capRes = capMap.get(p.key) ?? { status: 'unmapped' as const, matchedConcepts: [], hits: [] };
      const lexRows = lexByKey.get(p.key) ?? [];
      const semRows = semByKey.get(p.key) ?? [];
      const routes: RouteOutcome[] = [
        {
          route: 'capability',
          status: input.disableCapability ? 'skipped' : capError ? 'error' : capRes.hits.length ? 'ok' : 'empty',
          hitCount: capRes.hits.length,
          durationMs: capDurationMs,
          safeError: capError,
        },
        {
          route: 'lexical',
          status: lexError ? 'error' : lexRows.length ? 'ok' : 'empty',
          hitCount: lexRows.length,
          durationMs: lexDurationMs,
          safeError: lexError,
        },
        {
          route: 'semantic',
          status: input.disableSemantic ? 'skipped' : semError ? 'error' : semRows.length ? 'ok' : 'empty',
          hitCount: semRows.length,
          durationMs: semDurationMs,
          safeError: semError,
        },
      ];

      const sourceVersions = new Set<string>();
      const candidates: DiscoveryCandidate[] = [];
      for (const { entry, score } of scoredByQuery.get(p.key) ?? []) {
        const live = entry.entityId ? entityById.get(entry.entityId) ?? null : null;
        if (entry.entityId && !live) continue;
        const entityFacts = live ? factsByEntity.get(live.id) ?? [] : [];
        const entityObs = live ? obsByEntity.get(live.id) ?? [] : [];
        if (live) sourceVersions.add(live.source_version_id);

        const evidenceIds = new Set<string>(entry.evidenceIds);
        if (live?.evidence_id) evidenceIds.add(live.evidence_id);
        for (const cid of entry.chunkIds) {
          for (const eid of evByChunk.get(cid) ?? []) evidenceIds.add(eid);
        }
        for (const o of entityObs) evidenceIds.add(o.evidenceId);

        candidates.push({
          entityId: live?.id ?? null,
          entityKind: live?.entity_kind ?? null,
          code: live?.entity_key ?? null,
          title: live?.title ?? null,
          categorySlug: live?.category_slug ?? null,
          sourceId: live?.owner_source_id ?? null,
          sourceVersionId: live?.source_version_id ?? null,
          visibility: live?.visibility ?? null,
          score: Number(score.toFixed(6)),
          routes: entry.bestRanks,
          contentSnippets: entry.snippets,
          evidenceIds: [...evidenceIds],
          chunkIds: [...entry.chunkIds],
          indexLag: entry.indexLag,
          capabilities: entry.capHits.map((c) => ({
            conceptKey: c.conceptKey,
            conceptLabel: c.conceptLabel,
            role: c.role,
            polarity: c.polarity,
            conditions: c.conditions,
            evidenceId: c.evidenceId,
          })),
          facts: entityFacts,
          observations: entityObs,
        });
      }

      const degraded = routes.some((r) => r.status === 'error' || r.status === 'degraded');
      out.set(p.key, {
        model,
        queryVariants: p.variants,
        routes,
        recoveryApplied: false,
        recoveryReason: null,
        capabilityStatus: input.disableCapability ? 'skipped' : capRes.status,
        matchedConcepts: capRes.matchedConcepts,
        candidates,
        sourceVersions: [...sourceVersions],
        degraded,
      });
    }

    return out;
  }

  /**
   * Backward-compatible hybrid search endpoint used by existing retrieval API & specs.
   * Decoupled from embeddings: if embedBatch fails, lexical results still return with
   * `degraded: true` and `semanticError`. Uses 1-based RRF (`1 / (60 + rank)`).
   */
  async search(ws: string, input: { query: string; projection: Projection; k?: number }) {
    const k = Math.min(50, Math.max(1, input.k ?? 10));
    const model = this.ai.embeddingModel;
    const variants = queryVariants(input.query);
    const projectionFilter = this.projectionChunkFilter(input.projection);
    const tsQuerySimple = sql`(${sql.join(variants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`;
    const tsQueryEnglish = sql`(${sql.join(variants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`;
    const synVariants = [...new Set(variants.flatMap((v) => expandQuerySynonymsForSearch(v, 3)))].slice(0, 4);
    const hasSyn = synVariants.length > 0;
    const tsQuerySynSimple = hasSyn
      ? sql`(${sql.join(synVariants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`
      : null;
    const tsQuerySynEnglish = hasSyn
      ? sql`(${sql.join(synVariants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`
      : null;
    const coreVariants = [
      ...new Set(
        variants
          .flatMap((v) => extractCoreLexicalPhrases(v))
          .filter((p) => !variants.includes(p) && !synVariants.includes(p)),
      ),
    ].slice(0, 4);
    const hasCore = coreVariants.length > 0;
    const tsQueryCoreSimple = hasCore
      ? sql`(${sql.join(coreVariants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`
      : null;
    const tsQueryCoreEnglish = hasCore
      ? sql`(${sql.join(coreVariants.map((v) => sql`websearch_to_tsquery('english', ${v})`), sql` || `)})`
      : null;
    const synRankExpr =
      tsQuerySynSimple && tsQuerySynEnglish
        ? sql`+ GREATEST(
                ts_rank(to_tsvector('simple', c.content), ${tsQuerySynSimple}),
                ts_rank(to_tsvector('english', c.content), ${tsQuerySynEnglish})
              ) * 0.55`
        : sql``;
    const coreRankExpr =
      tsQueryCoreSimple && tsQueryCoreEnglish
        ? sql`+ GREATEST(
                ts_rank(to_tsvector('simple', c.content), ${tsQueryCoreSimple}),
                ts_rank(to_tsvector('english', c.content), ${tsQueryCoreEnglish})
              ) * 0.35`
        : sql``;
    const synWhereExpr =
      tsQuerySynSimple && tsQuerySynEnglish
        ? sql`OR to_tsvector('simple', c.content) @@ ${tsQuerySynSimple}
              OR to_tsvector('english', c.content) @@ ${tsQuerySynEnglish}`
        : sql``;
    const coreWhereExpr =
      tsQueryCoreSimple && tsQueryCoreEnglish
        ? sql`OR to_tsvector('simple', c.content) @@ ${tsQueryCoreSimple}
              OR to_tsvector('english', c.content) @@ ${tsQueryCoreEnglish}`
        : sql``;
    const norm = normalizeText(variants[variants.length - 1]);

    // Run lexical and semantic independently so an embedding outage never breaks lexical search.
    const lexicalPromise = this.run(ws, (tx) =>
      q<{ chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null; rank: number }>(
        tx,
        sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                   (GREATEST(
                      ts_rank(to_tsvector('simple', c.content), ${tsQuerySimple}),
                      ts_rank(to_tsvector('english', c.content), ${tsQueryEnglish})
                    )
                    ${synRankExpr}
                    ${coreRankExpr}
                    + COALESCE((SELECT max(similarity(a.alias_norm, ${norm})) FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id), 0))::float AS rank
            FROM knowledge_chunks c
            JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
            LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
            WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
              AND s.deleted_at IS NULL AND c.generation = s.active_generation
              AND (c.entity_id IS NULL OR e.status = 'active')
              AND (to_tsvector('simple', c.content) @@ ${tsQuerySimple}
                   OR to_tsvector('english', c.content) @@ ${tsQueryEnglish}
                   ${synWhereExpr}
                   ${coreWhereExpr}
                   OR (length(${norm}) >= 3 AND EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id AND a.alias_norm % ${norm})))
            ORDER BY rank DESC LIMIT ${Math.max(k * 3, BASE_LEXICAL_BUDGET)}`,
      ),
    );

    let semanticError: string | null = null;
    const vectorPromise = (async () => {
      try {
        const embedded = await this.ai.embedBatch(variants);
        if (embedded.model !== model) throw new Error('Query and documents must use the same embedding model');
        const vectors = embedded.vectors.map((v) => `[${v.join(',')}]`);
        const semBudget = Math.max(k * 3, BASE_SEMANTIC_BUDGET);
        const perVecLimit = vectors.length === 1 ? semBudget : Math.max(30, Math.ceil(semBudget / Math.min(vectors.length, 2)));
        type SearchVecRow = { chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null; distance: number };
        const perVec = await this.run(ws, async (tx) => {
          await tx.execute(sql`SELECT
            CASE WHEN current_setting('hnsw.ef_search', true) IS NOT NULL THEN set_config('hnsw.ef_search', '100', true) END,
            CASE WHEN current_setting('hnsw.iterative_scan', true) IS NOT NULL THEN set_config('hnsw.iterative_scan', 'relaxed_order', true) END`);
          const batches: SearchVecRow[][] = [];
          for (const vecLit of vectors) {
            const vecRows = await q<SearchVecRow>(
              tx,
              sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id, (emb.embedding <=> ${vecLit}::vector)::float AS distance
                  FROM knowledge_embeddings emb
                  JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id
                  JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                  LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                  WHERE emb.workspace_id = ${ws} AND emb.model = ${model}
                    AND c.status = 'active' AND ${projectionFilter}
                    AND s.deleted_at IS NULL AND c.generation = s.active_generation AND (c.entity_id IS NULL OR e.status = 'active')
                  ORDER BY emb.embedding <=> ${vecLit}::vector ASC
                  LIMIT ${perVecLimit}`,
            );
            batches.push(vecRows);
          }
          return batches;
        });
        const best = new Map<string, SearchVecRow>();
        for (const batch of perVec) {
          for (const row of batch) {
            const prev = best.get(row.chunk_id);
            if (!prev || row.distance < prev.distance) best.set(row.chunk_id, row);
          }
        }
        return [...best.values()].sort((a, b) => a.distance - b.distance).slice(0, semBudget);
      } catch (err) {
        semanticError = 'Semantic search temporarily unavailable; showing keyword matches.';
        this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Hybrid search semantic branch failed; lexical fallback served');
        return [];
      }
    })();

    const [lexicalHits, vectorHits] = await Promise.all([lexicalPromise, vectorPromise]);

    // 1-based Reciprocal Rank Fusion (collapse by chunk_id / entity_id)
    const scores = new Map<
      string,
      { score: number; hit: { chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null }; vectorRank?: number; lexicalRank?: number }
    >();
    vectorHits.forEach((h, i) => {
      const key = h.entity_id ?? h.chunk_id;
      if (!scores.has(key)) {
        scores.set(key, { score: ROUTE_WEIGHTS.semantic / (RRF_K + i + 1), hit: h, vectorRank: i + 1 });
      }
    });
    lexicalHits.forEach((h, i) => {
      const key = h.entity_id ?? h.chunk_id;
      const cur = scores.get(key);
      if (cur) {
        if (!cur.lexicalRank) {
          cur.score += ROUTE_WEIGHTS.lexical / (RRF_K + i + 1);
          cur.lexicalRank = i + 1;
        }
      } else {
        scores.set(key, { score: ROUTE_WEIGHTS.lexical / (RRF_K + i + 1), hit: h, lexicalRank: i + 1 });
      }
    });

    return {
      model,
      queryVariants: variants,
      degraded: semanticError !== null,
      semanticError,
      items: [...scores.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, k)
        .map((s) => ({
          chunkId: s.hit.chunk_id,
          entityId: s.hit.entity_id,
          title: s.hit.title,
          content: s.hit.content,
          evidenceId: s.hit.evidence_id,
          score: s.score,
          vectorRank: s.vectorRank ?? null,
          lexicalRank: s.lexicalRank ?? null,
        })),
    };
  }

  /* ------------------ Authorized Evidence & Entity Inspection ----------- */

  /**
   * Reauthorizes workspace + live source + visibility before returning an
   * evidence record for clickable chat citations or RFQ provenance drawers.
   */
  async getEvidenceById(ws: string, evidenceId: string, projection: Projection) {
    return this.run(ws, (tx) =>
      one<{
        id: string;
        source_id: string;
        source_version_id: string;
        source_name: string;
        category_slug: string;
        locator_type: string;
        sheet_name: string | null;
        cell_address: string | null;
        row_ordinal: number | null;
        header_path: string[];
        page: number | null;
        paragraph: number | null;
        heading_path: string[];
        field_key: string | null;
        raw_value: string | null;
        display_value: string | null;
        normalized_value: string | null;
        visibility: string;
        reviewed_at: string;
      }>(
        tx,
        sql`SELECT ev.id, ev.source_id, ev.source_version_id, s.display_name AS source_name, s.category_slug,
                   ev.locator_type, ev.sheet_name, ev.cell_address, ev.row_ordinal, ev.header_path,
                   ev.page, ev.paragraph, ev.heading_path, ev.field_key, ev.raw_value, ev.display_value,
                   ev.normalized_value, ev.visibility, ev.reviewed_at
            FROM knowledge_evidence ev
            JOIN knowledge_sources s ON s.workspace_id = ev.workspace_id AND s.id = ev.source_id
            WHERE ev.workspace_id = ${ws} AND ev.id = ${evidenceId}
              AND s.deleted_at IS NULL
              ${projection === 'buyer' ? sql`AND ev.visibility <> 'internal_only' AND s.visibility <> 'internal_only'` : sql``}`,
      ),
    );
  }

  /** Fetches live rehydrated facts & observations for a specific entity (used on follow-up re-checks). */
  async getEntitySnapshot(ws: string, entityId: string, projection: Projection) {
    return this.run(ws, async (tx) => {
      const entity = await one<{
        id: string;
        entity_kind: string;
        entity_key: string;
        title: string;
        summary: string;
        category_slug: string;
        owner_source_id: string;
        source_version_id: string;
        visibility: string;
        evidence_id: string | null;
      }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.summary, e.category_slug, e.owner_source_id, e.source_version_id, e.visibility, e.evidence_id
            FROM knowledge_entities e
            WHERE e.workspace_id = ${ws} AND e.id = ${entityId} AND ${liveEntity('e', projection)}`,
      );
      if (!entity) return null;
      const facts = await q<{
        id: string;
        field_key: string;
        value_state: string;
        value_text: string | null;
        value_numeric: string | null;
        range_min: string | null;
        range_max: string | null;
        qualifier: string | null;
        unit: string | null;
        currency: string | null;
        basis: string | null;
        conditions: Record<string, unknown>;
        visibility: string;
        evidence_id: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT id, field_key, value_state, value_text, value_numeric::text, range_min::text, range_max::text,
                   qualifier, unit, currency, basis, conditions, visibility, evidence_id, source_version_id
            FROM knowledge_facts
            WHERE workspace_id = ${ws} AND entity_id = ${entity.id} AND is_current
              ${projection === 'buyer' ? sql`AND visibility <> 'internal_only'` : sql``}
            ORDER BY field_key`,
      );
      const observations = await q<{
        id: string;
        observation_kind: string;
        value_state: string;
        amount: string | null;
        currency: string | null;
        quantity: string | null;
        unit: string | null;
        basis: string | null;
        price_list_scope: string | null;
        location: string | null;
        min_quantity: string | null;
        reservations_deducted: boolean | null;
        valid_from: string | null;
        valid_to: string | null;
        observed_at: string;
        visibility: string;
        evidence_id: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT id, observation_kind, value_state, amount::text, currency, quantity::text, unit, basis,
                   price_list_scope, location, min_quantity::text, reservations_deducted, valid_from, valid_to,
                   observed_at, visibility, evidence_id, source_version_id
            FROM knowledge_commercial_observations
            WHERE workspace_id = ${ws} AND entity_id = ${entity.id} AND is_current
              AND ${obsVisible('knowledge_commercial_observations', projection)}
            ORDER BY observed_at DESC`,
      );
      return {
        entity,
        facts: facts.map((f) => ({
          factId: f.id,
          fieldKey: f.field_key,
          valueState: f.value_state,
          valueText: f.value_text,
          valueNumeric: f.value_numeric,
          rangeMin: f.range_min,
          rangeMax: f.range_max,
          qualifier: f.qualifier,
          unit: f.unit,
          currency: f.currency,
          basis: f.basis,
          conditions: f.conditions ?? {},
          visibility: f.visibility,
          evidenceId: f.evidence_id,
          sourceVersionId: f.source_version_id,
        })),
        observations: observations.map((o) => ({
          id: o.id,
          kind: o.observation_kind,
          valueState: o.value_state,
          amount: o.amount,
          currency: o.currency,
          quantity: o.quantity,
          unit: o.unit,
          basis: o.basis,
          scope: o.price_list_scope,
          location: o.location,
          minQuantity: o.min_quantity,
          reservationsDeducted: o.reservations_deducted,
          validFrom: o.valid_from,
          validTo: o.valid_to,
          observedAt: o.observed_at,
          visibility: o.visibility,
          evidenceId: o.evidence_id,
          sourceVersionId: o.source_version_id,
        })),
      };
    });
  }

  /**
   * Exhaustive indexed SQL min/max price resolver across the FULL comparable
   * authorized catalog set (Section 5 & 10).
   *
   * Never computes a catalogue extreme from a top-K semantic shortlist:
   *  - Scans all active entities matching the category/topic terms independently
   *    of model name.
   *  - Resolves explicit approved `entity_capabilities.role` ahead of heuristics.
   *  - Excludes spare parts, components and accessories unless explicitly requested.
   *  - Never lets an unclassified generic `product_variant` silently prove
   *    `complete_equipment`; reports unclassified/missing/conflicting counts in
   *    the returned AggregateProofReceipt.
   *  - Uses the exact same `selectEligiblePriceObservations` price resolver as
   *    quotation, with deterministic tie breaking.
   */
  async findExtremePriceInScope(
    ws: string,
    input: {
      topicQuery: string;
      direction: 'min' | 'max';
      projection: Projection;
      requireCompleteEquipment?: boolean;
      includeSpares?: boolean;
      currency?: string | null;
      basis?: string | null;
      buyerScope?: string | null;
      quantity?: string | null;
      asOf?: string;
    },
  ): Promise<{
    winners: Array<{
      entityId: string;
      code: string;
      title: string;
      entityKind: string;
      priceAmount: string;
      currency: string;
      basis: string;
      evidenceId: string;
      sourceVersionId: string | null;
      observedAt: string;
      roleProven: string;
    }>;
    allRanked: Array<{
      entityId: string;
      code: string;
      title: string;
      entityKind: string;
      priceAmount: string;
      currency: string;
      basis: string;
      evidenceId: string;
      sourceVersionId: string | null;
    }>;
    proof: {
      kind: 'min_price' | 'max_price';
      scopeLabel: string;
      categoryFilter: string | null;
      roleFilter: string | null;
      verifiedCount: number;
      missingPriceCount: number;
      conflictingCount: number;
      unclassifiedCount: number;
      excludedSparesCount: number;
      completeCoverage: boolean;
      winnerEntityId: string | null;
      winnerCode: string | null;
      winnerPriceAmount: string | null;
      currency: string | null;
      asOf: string;
    };
  }> {
    const asOfIso = input.asOf ?? new Date().toISOString();
    const asOfMs = new Date(asOfIso).getTime();
    const reqQty = input.quantity ? new Decimal(input.quantity) : null;

    // Extract meaningful category/topic terms (strip superlative & filler words)
    const stripped = normalizeText(input.topicQuery ?? '')
      .replace(
        /\b(cheapest|lowest|highest|most|expensive|costliest|priced|price|rate|cost|complete|finished|equipment|unit|units|machine|sabse|sasta|sasti|saste|mehnga|kam|zyada|find|show|give|me|the|a|an|in|our|catalog|catalogue|what|is|are|which|for|please|pls|available|listed)\b/g,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim();

    const topicTokens = stripped
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 6);

    return this.run(ws, async (tx) => {
      // 1) Exhaustively scan active authorized product/service entities matching all topic tokens across title, summary, facts, aliases, or capability labels
      const tokenFilters = topicTokens.map((tok) => {
        const pat = `%${tok}%`;
        return sql`(
          lower(e.title) LIKE ${pat}
          OR lower(e.summary) LIKE ${pat}
          OR EXISTS (
            SELECT 1 FROM knowledge_facts f
            WHERE f.workspace_id = e.workspace_id AND f.entity_id = e.id AND f.is_current
              AND lower(COALESCE(f.value_text, '')) LIKE ${pat}
          )
          OR EXISTS (
            SELECT 1 FROM entity_capabilities ec
            JOIN capability_concepts cc ON cc.workspace_id = ec.workspace_id AND cc.id = ec.concept_id
            WHERE ec.workspace_id = e.workspace_id AND ec.entity_id = e.id AND ec.review_state = 'approved'
              AND (lower(cc.label) LIKE ${pat} OR lower(cc.object_noun) LIKE ${pat})
          )
        )`;
      });

      const whereTokens = tokenFilters.length > 0 ? sql`AND ${sql.join(tokenFilters, sql` AND `)}` : sql``;

      const entities = await q<{
        id: string;
        entity_kind: string;
        entity_key: string;
        title: string;
        summary: string;
        source_version_id: string | null;
      }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.summary, e.source_version_id
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws}
              AND e.status = 'active'
              AND s.deleted_at IS NULL
              AND e.entity_kind IN ('product_variant', 'service_offering')
              ${input.projection === 'buyer' ? sql`AND e.visibility <> 'internal_only' AND s.visibility <> 'internal_only'` : sql``}
              ${whereTokens}
            ORDER BY e.entity_key ASC, e.id ASC`,
      );

      if (entities.length === 0) {
        return {
          winners: [],
          allRanked: [],
          proof: {
            kind: input.direction === 'min' ? 'min_price' : 'max_price',
            scopeLabel: stripped || input.topicQuery,
            categoryFilter: stripped || null,
            roleFilter: input.requireCompleteEquipment ? 'complete_equipment' : null,
            verifiedCount: 0,
            missingPriceCount: 0,
            conflictingCount: 0,
            unclassifiedCount: 0,
            excludedSparesCount: 0,
            completeCoverage: true,
            winnerEntityId: null,
            winnerCode: null,
            winnerPriceAmount: null,
            currency: input.currency ?? null,
            asOf: asOfIso,
          },
        };
      }

      const entityIds = entities.map((e) => e.id);

      // 2) Batch load approved structured roles + role facts + all current price observations
      const [capRows, roleFactRows, priceRows] = await Promise.all([
        q<{ entity_id: string; role: CapabilityRole; polarity: string }>(
          tx,
          sql`SELECT entity_id, role, polarity
              FROM entity_capabilities
              WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(entityIds)})
                AND review_state = 'approved'`,
        ),
        q<{ entity_id: string; field_key: string; value_text: string | null }>(
          tx,
          sql`SELECT entity_id, field_key, value_text
              FROM knowledge_facts
              WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(entityIds)}) AND is_current
                AND (lower(field_key) IN ('role','offering_role','product_role','item_type','category','classification','product.category','product.role')
                     OR lower(field_key) LIKE '%role%' OR lower(field_key) LIKE '%type%')`,
        ),
        q<{
          entity_id: string;
          value_state: string;
          amount: string | null;
          currency: string | null;
          basis: string | null;
          price_list_scope: string | null;
          min_quantity: string | null;
          valid_from: string | null;
          valid_to: string | null;
          observed_at: string;
          evidence_id: string;
          source_version_id: string | null;
        }>(
          tx,
          sql`SELECT entity_id, value_state, amount::text, currency, basis, price_list_scope,
                     min_quantity::text, valid_from, valid_to, observed_at, evidence_id, source_version_id
              FROM knowledge_commercial_observations o
              WHERE o.workspace_id = ${ws} AND o.entity_id = ANY(${uuidArray(entityIds)})
                AND o.is_current AND o.observation_kind IN ('price', 'service_rate')
                AND ${obsVisible('o', input.projection)}`,
        ),
      ]);

      const capsByEntity = new Map<string, CapabilityRole[]>();
      for (const r of capRows) {
        if (r.polarity === 'excludes') continue;
        const list = capsByEntity.get(r.entity_id) ?? [];
        list.push(r.role);
        capsByEntity.set(r.entity_id, list);
      }
      const roleFactsByEntity = new Map<string, string[]>();
      for (const f of roleFactRows) {
        if (!f.value_text) continue;
        const list = roleFactsByEntity.get(f.entity_id) ?? [];
        list.push(f.value_text);
        roleFactsByEntity.set(f.entity_id, list);
      }
      const pricesByEntity = new Map<string, PriceObservationCandidate[]>();
      for (const p of priceRows) {
        const list = pricesByEntity.get(p.entity_id) ?? [];
        list.push({
          valueState: p.value_state,
          amount: p.amount,
          currency: p.currency,
          basis: p.basis,
          priceListScope: p.price_list_scope,
          minQuantity: p.min_quantity,
          validFrom: p.valid_from,
          validTo: p.valid_to,
          observedAt: p.observed_at,
          evidenceId: p.evidence_id,
          sourceVersionId: p.source_version_id,
        });
        pricesByEntity.set(p.entity_id, list);
      }

      const SPARE_ROLES = new Set(['spare_part', 'component', 'accessory']);
      const COMPLETE_ROLES = new Set(['complete_equipment', 'complete_offering']);

      let missingPriceCount = 0;
      let conflictingCount = 0;
      let unclassifiedCount = 0;
      let excludedSparesCount = 0;

      const eligible: Array<{
        entityId: string;
        code: string;
        title: string;
        entityKind: string;
        priceAmount: string;
        currency: string;
        basis: string;
        evidenceId: string;
        sourceVersionId: string | null;
        observedAt: string;
        roleProven: string;
      }> = [];

      for (const entity of entities) {
        const approvedRoles = capsByEntity.get(entity.id) ?? [];
        const factTexts = roleFactsByEntity.get(entity.id) ?? [];
        const corpus = `${entity.title} ${entity.summary} ${factTexts.join(' ')}`;

        // 1) Resolve structured authoritative role ahead of heuristics
        let resolvedRole: string = 'unknown';
        if (approvedRoles.length > 0) {
          const hasComplete = approvedRoles.some((r) => COMPLETE_ROLES.has(r));
          const hasSpare = approvedRoles.some((r) => SPARE_ROLES.has(r));
          if (hasComplete && hasSpare) {
            resolvedRole = 'unknown'; // contradictory classifications -> unknown
          } else if (hasComplete) {
            resolvedRole = 'complete_equipment';
          } else if (hasSpare) {
            resolvedRole = approvedRoles.find((r) => SPARE_ROLES.has(r)) ?? 'spare_part';
          } else {
            resolvedRole = approvedRoles[0];
          }
        } else {
          // Check structured role facts explicitly ("complete_equipment", "finished_good", "spare_part", etc.)
          const joinedFacts = factTexts.join(' ').toLowerCase();
          if (/\b(spare[_\s]?part|accessory|component)\b/.test(joinedFacts) && !/\b(complete[_\s]?equipment|finished[_\s]?good)\b/.test(joinedFacts)) {
            resolvedRole = 'spare_part';
          } else if (/\b(complete[_\s]?equipment|finished[_\s]?good|complete[_\s]?unit)\b/.test(joinedFacts) && !/\b(spare[_\s]?part|accessory|component)\b/.test(joinedFacts)) {
            resolvedRole = 'complete_equipment';
          } else {
            resolvedRole = inferOfferingRole(entity.entity_kind, corpus);
          }
        }

        if (!input.includeSpares && SPARE_ROLES.has(resolvedRole)) {
          excludedSparesCount += 1;
          continue;
        }

        if (input.requireCompleteEquipment && !COMPLETE_ROLES.has(resolvedRole)) {
          // Generic product_variant without explicit proof cannot prove complete equipment!
          unclassifiedCount += 1;
          continue;
        }

        const obs = pricesByEntity.get(entity.id) ?? [];
        const outcome = selectEligiblePriceObservations(obs, {
          asOfMs,
          requestedQty: reqQty,
          buyerScope: input.buyerScope ?? null,
          requestedCurrency: input.currency ?? null,
          requestedBasis: input.basis ?? null,
        });

        if (outcome.status === 'resolved') {
          eligible.push({
            entityId: entity.id,
            code: entity.entity_key,
            title: entity.title,
            entityKind: entity.entity_kind,
            priceAmount: outcome.effectiveAmount,
            currency: outcome.chosen.currency ?? 'INR',
            basis: outcome.chosen.basis ?? 'per_unit',
            evidenceId: outcome.chosen.evidenceId,
            sourceVersionId: outcome.chosen.sourceVersionId ?? entity.source_version_id,
            observedAt: outcome.chosen.observedAt ?? '',
            roleProven: resolvedRole,
          });
        } else if (outcome.status === 'conflicting') {
          conflictingCount += 1;
        } else {
          missingPriceCount += 1;
        }
      }

      // Deterministic sort by Decimal price (ASC for min, DESC for max), tie-breaking by code then entityId
      eligible.sort((a, b) => {
        const cmp = new Decimal(a.priceAmount).comparedTo(new Decimal(b.priceAmount));
        if (cmp !== 0) return input.direction === 'min' ? cmp : -cmp;
        const codeCmp = a.code.localeCompare(b.code);
        return codeCmp !== 0 ? codeCmp : a.entityId.localeCompare(b.entityId);
      });

      const bestPrice = eligible[0]?.priceAmount ?? null;
      const winners = bestPrice
        ? eligible.filter((e) => new Decimal(e.priceAmount).equals(new Decimal(bestPrice)))
        : [];
      const completeCoverage = missingPriceCount === 0 && conflictingCount === 0 && unclassifiedCount === 0;

      return {
        winners,
        allRanked: eligible.slice(0, 24),
        proof: {
          kind: input.direction === 'min' ? 'min_price' : 'max_price',
          scopeLabel: stripped || input.topicQuery,
          categoryFilter: stripped || null,
          roleFilter: input.requireCompleteEquipment ? 'complete_equipment' : null,
          verifiedCount: eligible.length,
          missingPriceCount,
          conflictingCount,
          unclassifiedCount,
          excludedSparesCount,
          completeCoverage,
          winnerEntityId: winners[0]?.entityId ?? null,
          winnerCode: winners[0]?.code ?? null,
          winnerPriceAmount: winners[0]?.priceAmount ?? null,
          currency: winners[0]?.currency ?? input.currency ?? null,
          asOf: asOfIso,
        },
      };
    });
  }
}

/**
 * The item named in a price question: "XYZ ka price kya hai?", "price of XYZ",
 * "XYZ ki rate?" → "XYZ". Only intent words are removed; the item text is kept.
 */
export function priceSubject(query: string): string {
  return query
    .trim()
    .replace(/[?？!.]+$/g, '')
    .replace(/^(what(?:'s| is)?\s+the\s+)?(price|rate|cost)\s+(of|for)\s+/i, '')
    .replace(/\s+(ka|ki|ke)\s+(price|rate|daam|dam|kimat|keemat|cost)(\s+(kya|kitna|kitni|kitne)(\s+(hai|h|he|hain))?)?$/i, '')
    .replace(/\s+(price|rate|cost)(\s+(kya|kitna|kitni)(\s+(hai|h|he))?)?$/i, '')
    .trim();
}
