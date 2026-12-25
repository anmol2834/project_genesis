/**
 * Workspace-scoped capability dictionary, evidence-backed offering-to-capability
 * linking, background enrichment, and need-to-offering discovery.
 *
 * Principles:
 *  - Shared vocabulary may describe a concept; ONLY workspace evidence may
 *    assert that a specific business offers it.
 *  - Every entity_capabilities row points to an exact source_version_id and
 *    evidence_id.
 *  - Sparse entities (code + price only) are flagged as
 *    `missingApplicationKnowledge: true` instead of inventing capabilities.
 *  - Only `review_state = 'approved'` concepts and links establish suitability
 *    during discovery.
 */
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { queryVariants } from '../domain/transliterate.js';
import { normalizeText } from '../domain/values.js';
import { audit, jsonb, one, q, redact, textArray, uuidArray } from '../knowledge.db.js';
import type { KnowledgeJob } from './knowledge-jobs.service.js';
import type { Projection } from './knowledge-retrieval.service.js';

export type CapabilityRole =
  | 'complete_offering'
  | 'complete_equipment'
  | 'accessory'
  | 'spare_part'
  | 'installation_service'
  | 'subscription'
  | 'support_process'
  | 'component';

export type CapabilityPolarity = 'supports' | 'excludes' | 'requires' | 'conditional';
export type CapabilityReviewState = 'proposed' | 'approved' | 'rejected';

export interface CapabilityConceptRecord {
  id: string;
  conceptKey: string;
  label: string;
  task: string;
  objectNoun: string;
  definition: string;
  language: string;
  phrases: string[];
  exclusions: string[];
  parentConceptId: string | null;
  reviewState: 'proposed' | 'approved' | 'rejected' | 'deprecated';
  version: number;
}

export interface CapabilityDiscoveryHit {
  entityId: string;
  entityKind: string;
  code: string;
  title: string;
  conceptId: string;
  conceptKey: string;
  conceptLabel: string;
  role: CapabilityRole;
  polarity: CapabilityPolarity;
  conditions: Record<string, unknown>;
  evidenceId: string;
  sourceVersionId: string;
  score: number;
  matchedPhrase: string;
}

export interface CapabilityDiscoveryResult {
  status: 'mapped' | 'unmapped';
  matchedConcepts: Array<{
    conceptId: string;
    conceptKey: string;
    label: string;
    score: number;
    matchedPhrase: string;
  }>;
  hits: CapabilityDiscoveryHit[];
}

const COMMERCIAL_ONLY_FIELD = /^(price\.|stock\.|product\.sku$|product\.name$|product\.family$|catalog\.sku|catalog\.price|catalog\.stock)/i;
const APPLICATION_FIELD = /(application|use[_ ]?case|purpose|scope|function|benefit|suitable|description|summary|feature|capability|problem|solution)/i;
const EXCLUSION_CUE = /\b(not\s+(?:suitable|recommended|meant|for)|cannot\s+be\s+used|do\s+not\s+use|excludes?|incompatible\s+with|nahi\s+chalega)\b/i;

export type InferredOfferingRole = CapabilityRole | 'unknown';

const ROLE_PATTERNS: Array<[RegExp, CapabilityRole]> = [
  [/\b(spare\s*parts?|replacement\s*parts?|seal\s*kits?|o-?rings?|gaskets?|cartridges?|impellers?|blades?|filter\s*elements?|consumables?|refills?|hepa\s*filters?|carbon\s*filters?|nozzle\s*spares?)\b/i, 'spare_part'],
  [/\b(raw\s*materials?|binding\s*wire|components?|sub-?assembl(?:y|ies)|module\s+only|motor\s+only|pcbs?\b|sensor\s+boards?|heating\s+elements?|housing\s+only|internal\s+parts?)\b/i, 'component'],
  [/\b(accessor(?:y|ies)|brackets?|mount(?:ing)?\s*kits?|adapters?|remote\s*controls?|extension\s*cables?|stands?|covers?|drip\s*trays?)\b/i, 'accessory'],
  [/\b(installation|commissioning|site\s*setup|fitting\s*service|amc|preventive\s*maintenance|on-?site\s*visit)\b/i, 'installation_service'],
  [/\b(subscription|annual\s*plan|monthly\s*retainer|saas|license\s*seat|renewal)\b/i, 'subscription'],
  [/\b(troubleshooting|support\s*process|escalation|warranty\s*claim|return\s*policy|sop)\b/i, 'support_process'],
];

const COMPLETE_EQUIPMENT_CUE_RE =
  /\b(complete\s+(?:unit|equipment|machine|system|set|dryer|dispenser)|finished\s+good|standalone\s+(?:unit|machine)|automatic\s+(?:hand\s+dryer|soap\s+dispenser|air\s+curtain|sensor\s+tap))\b/i;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'need', 'want', 'chahiye', 'chaiye',
  'wala', 'wali', 'wale', 'ke', 'ki', 'ka', 'ko', 'se', 'me', 'mein', 'par', 'pe', 'hai', 'hain',
  'kya', 'koi', 'ek', 'aur', 'ya', 'jo', 'hum', 'mera', 'meri', 'mere', 'aap', 'mujhe', 'hume',
  'product', 'service', 'item', 'best', 'good', 'something', 'anything', 'please', 'pls', 'can', 'you',
]);

function tokenize(text: string): string[] {
  return normalizeText(text)
    .split(/[^a-z0-9\p{Script=Devanagari}]+/u)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function slugifyConcept(text: string): string {
  return normalizeText(text)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

/**
 * Infers an offering role cautiously.
 *
 * Per Section 5:
 *  - Structured authoritative roles (approved entity_capabilities) always take
 *    precedence ahead of heuristics.
 *  - A generic `product_variant` without explicit complete-equipment evidence
 *    MUST NOT prove `complete_equipment`; it returns `'unknown'` instead.
 *  - Contradictory cues (e.g. both spare/component and complete unit cues)
 *    return `'unknown'` rather than guessing.
 */
const DISCLAIMER_EXCLUSION_RE =
  /\([^)]*\b(?:not\s+included|excluded|without|optional|sold\s+separately)\b[^)]*\)|\b(?:without|excludes?|excluding)\s+(?:battery|batteries|adapter|adapters|power\s+adapter|cable|cables|stand|bracket|remote|accessories?)\b|\b(?:battery|batteries|adapter|adapters|remote|cable|cables)(?:\s*(?:&|and|\/)\s*(?:battery|batteries|adapter|adapters|remote|cable|cables))*\s+not\s+included\b/gi;

export function inferOfferingRole(entityKind: string, text: string): InferredOfferingRole {
  if (entityKind === 'policy_clause' || entityKind === 'faq' || entityKind === 'playbook_step') {
    return 'support_process';
  }
  // Strip negative disclaimers like "(Battery & Adapter Not Included)" so complete equipment
  // is never misclassified as an accessory or spare part due to an excluded item note.
  const effectiveText = text.replace(DISCLAIMER_EXCLUSION_RE, ' ');
  const matchedRoles: CapabilityRole[] = [];
  for (const [pattern, role] of ROLE_PATTERNS) {
    if (pattern.test(effectiveText)) matchedRoles.push(role);
  }
  const hasCompleteCue = COMPLETE_EQUIPMENT_CUE_RE.test(effectiveText);

  if (matchedRoles.length > 0) {
    const hasNonComplete = matchedRoles.some(
      (r) => r === 'spare_part' || r === 'component' || r === 'accessory',
    );
    if (hasNonComplete && hasCompleteCue) {
      return 'unknown';
    }
    return matchedRoles[0];
  }

  if (entityKind === 'service_offering') return 'installation_service';
  if (hasCompleteCue) return 'complete_equipment';
  // Generic product_variant without explicit proof cannot assert complete_equipment!
  if (entityKind === 'product_variant') return 'unknown';
  return 'unknown';
}

interface CachedConceptRow {
  id: string;
  concept_key: string;
  label: string;
  task: string;
  object_noun: string;
  definition: string;
  phrases: string[];
  exclusions: string[];
}

@Injectable()
export class KnowledgeCapabilityService {
  private readonly logger = new Logger(KnowledgeCapabilityService.name);
  private readonly approvedConceptCache = new Map<string, { expiresAt: number; rows: CachedConceptRow[] }>();

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  invalidateConceptCache(ws: string): void {
    this.approvedConceptCache.delete(ws);
  }

  /* ------------------------------------------------ Concept Dictionary -- */

  async listConcepts(ws: string, filter?: { reviewState?: string; query?: string; limit?: number }): Promise<CapabilityConceptRecord[]> {
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 100));
    const qText = filter?.query ? normalizeText(filter.query) : null;
    return this.database.withTenant(ws, async (tx) => {
      const rows = await q<{
        id: string;
        concept_key: string;
        label: string;
        task: string;
        object_noun: string;
        definition: string;
        language: string;
        phrases: string[];
        exclusions: string[];
        parent_concept_id: string | null;
        review_state: CapabilityConceptRecord['reviewState'];
        version: number;
      }>(
        tx,
        sql`SELECT id, concept_key, label, task, object_noun, definition, language, phrases, exclusions, parent_concept_id, review_state, version
            FROM capability_concepts
            WHERE workspace_id = ${ws}
              ${filter?.reviewState ? sql`AND review_state = ${filter.reviewState}` : sql``}
              ${qText ? sql`AND (lower(label) LIKE ${`%${qText}%`} OR lower(concept_key) LIKE ${`%${qText}%`})` : sql``}
            ORDER BY review_state = 'approved' DESC, label ASC
            LIMIT ${limit}`,
      );
      return rows.map((r) => ({
        id: r.id,
        conceptKey: r.concept_key,
        label: r.label,
        task: r.task,
        objectNoun: r.object_noun,
        definition: r.definition,
        language: r.language,
        phrases: r.phrases ?? [],
        exclusions: r.exclusions ?? [],
        parentConceptId: r.parent_concept_id,
        reviewState: r.review_state,
        version: r.version,
      }));
    });
  }

  async upsertConcept(
    ws: string,
    userId: string | null,
    input: {
      conceptKey: string;
      label: string;
      task?: string;
      objectNoun?: string;
      definition?: string;
      language?: string;
      phrases?: string[];
      exclusions?: string[];
      parentConceptId?: string | null;
      reviewState?: 'proposed' | 'approved' | 'rejected' | 'deprecated';
    },
    requestId?: string,
  ): Promise<CapabilityConceptRecord> {
    const conceptKey = slugifyConcept(input.conceptKey || input.label);
    if (!conceptKey) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_concept_key', 'Concept key is required.');
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{
          id: string;
          concept_key: string;
          label: string;
          task: string;
          object_noun: string;
          definition: string;
          language: string;
          phrases: string[];
          exclusions: string[];
          parent_concept_id: string | null;
          review_state: CapabilityConceptRecord['reviewState'];
          version: number;
        }>(
          tx,
          sql`INSERT INTO capability_concepts (workspace_id, concept_key, label, task, object_noun, definition, language, phrases, exclusions, parent_concept_id, review_state, created_by)
              VALUES (${ws}, ${conceptKey}, ${input.label.trim()}, ${(input.task ?? '').trim()}, ${(input.objectNoun ?? '').trim()},
                      ${(input.definition ?? '').trim()}, ${input.language ?? 'en'}, ${textArray(input.phrases ?? [])},
                      ${textArray(input.exclusions ?? [])}, ${input.parentConceptId ?? null}, ${input.reviewState ?? 'proposed'}, ${userId})
              ON CONFLICT (workspace_id, concept_key) DO UPDATE SET
                label = EXCLUDED.label,
                task = CASE WHEN EXCLUDED.task <> '' THEN EXCLUDED.task ELSE capability_concepts.task END,
                object_noun = CASE WHEN EXCLUDED.object_noun <> '' THEN EXCLUDED.object_noun ELSE capability_concepts.object_noun END,
                definition = CASE WHEN EXCLUDED.definition <> '' THEN EXCLUDED.definition ELSE capability_concepts.definition END,
                language = EXCLUDED.language,
                phrases = CASE WHEN array_length(EXCLUDED.phrases, 1) > 0 THEN EXCLUDED.phrases ELSE capability_concepts.phrases END,
                exclusions = CASE WHEN array_length(EXCLUDED.exclusions, 1) > 0 THEN EXCLUDED.exclusions ELSE capability_concepts.exclusions END,
                parent_concept_id = COALESCE(EXCLUDED.parent_concept_id, capability_concepts.parent_concept_id),
                review_state = COALESCE(${input.reviewState ?? null}, capability_concepts.review_state),
                version = capability_concepts.version + 1,
                updated_at = now()
              RETURNING id, concept_key, label, task, object_noun, definition, language, phrases, exclusions, parent_concept_id, review_state, version`,
        );
        if (userId) {
          await audit(tx, {
            workspaceId: ws,
            userId,
            action: 'knowledge.capability_concept.upserted',
            targetType: 'capability_concept',
            targetId: row!.id,
            metadata: { conceptKey, reviewState: row!.review_state },
            requestId,
          });
        }
        this.invalidateConceptCache(ws);
        return {
          id: row!.id,
          conceptKey: row!.concept_key,
          label: row!.label,
          task: row!.task,
          objectNoun: row!.object_noun,
          definition: row!.definition,
          language: row!.language,
          phrases: row!.phrases ?? [],
          exclusions: row!.exclusions ?? [],
          parentConceptId: row!.parent_concept_id,
          reviewState: row!.review_state,
          version: row!.version,
        };
      },
      { userId: userId ?? undefined },
    );
  }

  async linkEntityCapability(
    ws: string,
    userId: string | null,
    input: {
      entityId: string;
      conceptId: string;
      role?: CapabilityRole;
      polarity?: CapabilityPolarity;
      conditions?: Record<string, unknown>;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      sourceVersionId?: string | null;
      evidenceId?: string | null;
      reviewState?: CapabilityReviewState;
      origin?: 'rule' | 'reviewer' | 'enrichment';
    },
    requestId?: string,
  ) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const entity = await one<{ id: string; entity_kind: string; source_version_id: string; evidence_id: string | null }>(
          tx,
          sql`SELECT e.id, e.entity_kind, e.source_version_id, e.evidence_id
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws} AND e.id = ${input.entityId} AND e.status = 'active' AND s.deleted_at IS NULL`,
        );
        if (!entity) throw apiError(HttpStatus.NOT_FOUND, 'entity_not_found', 'Active entity not found in this workspace.');
        const sourceVersionId = input.sourceVersionId ?? entity.source_version_id;
        let evidenceId = input.evidenceId ?? entity.evidence_id;
        if (!evidenceId) {
          const fallbackEv = await one<{ evidence_id: string }>(
            tx,
            sql`SELECT evidence_id FROM knowledge_facts WHERE workspace_id = ${ws} AND entity_id = ${entity.id} AND is_current LIMIT 1`,
          );
          evidenceId = fallbackEv?.evidence_id ?? null;
        }
        if (!evidenceId) {
          throw apiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'evidence_required',
            'An entity capability link must cite an active evidence record in this workspace.',
          );
        }
        const role: CapabilityRole = input.role ?? (entity.entity_kind === 'service_offering' ? 'installation_service' : 'complete_equipment');
        const polarity: CapabilityPolarity = input.polarity ?? 'supports';
        const row = await one<{ id: string; review_state: CapabilityReviewState }>(
          tx,
          sql`INSERT INTO entity_capabilities (workspace_id, entity_id, concept_id, role, polarity, conditions, effective_from, effective_to, source_version_id, evidence_id, review_state, origin)
              VALUES (${ws}, ${entity.id}, ${input.conceptId}, ${role}, ${polarity}, ${jsonb(input.conditions ?? {})},
                      ${input.effectiveFrom ?? null}::timestamptz, ${input.effectiveTo ?? null}::timestamptz,
                      ${sourceVersionId}, ${evidenceId}, ${input.reviewState ?? 'proposed'}, ${input.origin ?? 'reviewer'})
              ON CONFLICT (workspace_id, entity_id, concept_id, role, polarity) DO UPDATE SET
                conditions = EXCLUDED.conditions,
                effective_from = EXCLUDED.effective_from,
                effective_to = EXCLUDED.effective_to,
                source_version_id = EXCLUDED.source_version_id,
                evidence_id = EXCLUDED.evidence_id,
                review_state = EXCLUDED.review_state,
                origin = EXCLUDED.origin,
                updated_at = now()
              RETURNING id, review_state`,
        );
        if (userId) {
          await audit(tx, {
            workspaceId: ws,
            userId,
            action: 'knowledge.entity_capability.linked',
            targetType: 'entity_capability',
            targetId: row!.id,
            metadata: { entityId: entity.id, conceptId: input.conceptId, role, polarity, reviewState: row!.review_state },
            requestId,
          });
        }
        return { id: row!.id, entityId: entity.id, conceptId: input.conceptId, role, polarity, evidenceId, reviewState: row!.review_state };
      },
      { userId: userId ?? undefined },
    );
  }

  async reviewEntityCapability(ws: string, userId: string, linkId: string, reviewState: CapabilityReviewState, requestId?: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{ id: string; entity_id: string; concept_id: string; review_state: CapabilityReviewState }>(
          tx,
          sql`UPDATE entity_capabilities SET review_state = ${reviewState}, origin = 'reviewer', updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${linkId}
              RETURNING id, entity_id, concept_id, review_state`,
        );
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'capability_link_not_found', 'Capability link not found.');
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'knowledge.entity_capability.reviewed',
          targetType: 'entity_capability',
          targetId: row.id,
          metadata: { reviewState },
          requestId,
        });
        return row;
      },
      { userId },
    );
  }

  async listEntityCapabilities(ws: string, entityId: string, projection: Projection) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        concept_id: string;
        concept_key: string;
        label: string;
        role: CapabilityRole;
        polarity: CapabilityPolarity;
        conditions: Record<string, unknown>;
        effective_from: string | null;
        effective_to: string | null;
        evidence_id: string;
        review_state: CapabilityReviewState;
      }>(
        tx,
        sql`SELECT ec.id, ec.concept_id, cc.concept_key, cc.label, ec.role, ec.polarity, ec.conditions,
                   ec.effective_from, ec.effective_to, ec.evidence_id, ec.review_state
            FROM entity_capabilities ec
            JOIN capability_concepts cc ON cc.workspace_id = ec.workspace_id AND cc.id = ec.concept_id
            JOIN knowledge_entities e ON e.workspace_id = ec.workspace_id AND e.id = ec.entity_id
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE ec.workspace_id = ${ws} AND ec.entity_id = ${entityId}
              AND e.status = 'active' AND s.deleted_at IS NULL
              ${projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}
            ORDER BY ec.review_state = 'approved' DESC, cc.label ASC`,
      ),
    );
  }

  /* ---------------------------------- Background Enrichment Worker Job -- */

  async runEnrichCapabilitiesJob(job: KnowledgeJob, extendLease: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const ws = job.workspace_id;
    const sourceId = job.ref_id;
    if (!sourceId) return { skipped: 'missing_source' };

    const metrics = { entitiesScanned: 0, flaggedSparse: 0, linksProposed: 0, conceptsProposed: 0 };
    let cursorId: string | null = typeof job.checkpoint?.lastEntityId === 'string' ? job.checkpoint.lastEntityId : null;
    const batchSize = 1000;
    let leaseExtendedAt = Date.now();

    // Fast path: when a workspace has zero capability concepts and this source
    // carries zero application/scope facts, flag truly sparse entities in one
    // set-based UPDATE instead of pulling every entity and fact over the WAN.
    if (!cursorId) {
      const fastCheck = await this.database.withTenant(ws, async (tx) => {
        const src = await one<{ deleted_at: string | null }>(
          tx,
          sql`SELECT deleted_at FROM knowledge_sources WHERE workspace_id = ${ws} AND id = ${sourceId}`,
        );
        if (!src || src.deleted_at) return { done: true as const, skipped: 'source_deleted' as const, total: 0, flagged: 0 };
        const summary = await one<{ has_concepts: boolean; has_app_facts: boolean; total_entities: number }>(
          tx,
          sql`SELECT
                EXISTS (
                  SELECT 1 FROM capability_concepts
                  WHERE workspace_id = ${ws} AND review_state IN ('approved','proposed')
                ) AS has_concepts,
                EXISTS (
                  SELECT 1 FROM knowledge_facts f
                  JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
                  WHERE f.workspace_id = ${ws} AND e.owner_source_id = ${sourceId} AND e.status = 'active'
                    AND f.is_current AND f.value_text IS NOT NULL AND length(btrim(f.value_text)) >= 5
                    AND f.field_key ~* '(application|use[_ ]?case|purpose|scope|function|benefit|suitable|description|summary|feature|capability|problem|solution)'
                    AND f.field_key !~* '^(price\\.|stock\\.|product\\.sku$|product\\.name$|product\\.family$|catalog\\.sku|catalog\\.price|catalog\\.stock)'
                ) AS has_app_facts,
                (SELECT count(*)::int FROM knowledge_entities WHERE workspace_id = ${ws} AND owner_source_id = ${sourceId} AND status = 'active') AS total_entities`,
        );
        if (!summary || summary.has_concepts || summary.has_app_facts) {
          return { done: false as const, skipped: null, total: summary?.total_entities ?? 0, flagged: 0 };
        }
        const flagged = await q<{ id: string }>(
          tx,
          sql`UPDATE knowledge_entities e
              SET attributes = e.attributes || '{"missingApplicationKnowledge": true}'::jsonb,
                  updated_at = now()
              WHERE e.workspace_id = ${ws} AND e.owner_source_id = ${sourceId} AND e.status = 'active'
                AND btrim(COALESCE(e.summary, '')) = ''
                AND array_length(regexp_split_to_array(btrim(lower(e.title)), '[^a-z0-9]+'), 1) <= 2
                AND NOT EXISTS (
                  SELECT 1 FROM knowledge_facts f
                  WHERE f.workspace_id = e.workspace_id AND f.entity_id = e.id AND f.is_current
                    AND f.value_text IS NOT NULL AND btrim(f.value_text) <> ''
                    AND f.field_key !~* '^(price\\.|stock\\.|product\\.sku$|product\\.name$|product\\.family$|catalog\\.sku|catalog\\.price|catalog\\.stock)'
                )
              RETURNING e.id`,
        );
        return { done: true as const, skipped: 'fast_path' as const, total: summary.total_entities, flagged: flagged.length };
      });
      if (fastCheck.done) {
        if (fastCheck.skipped === 'source_deleted') return { skipped: 'source_deleted' };
        metrics.entitiesScanned = fastCheck.total;
        metrics.flaggedSparse = fastCheck.flagged;
        this.logger.log({ workspace: redact(ws), source: redact(sourceId), ...metrics, fastPath: true }, 'Capability enrichment finished');
        return metrics;
      }
    }

    for (;;) {
      const batchResult = await this.database.withTenant(ws, async (tx) => {
        const src = await one<{ deleted_at: string | null; active_version_id: string | null }>(
          tx,
          sql`SELECT deleted_at, active_version_id FROM knowledge_sources WHERE workspace_id = ${ws} AND id = ${sourceId}`,
        );
        if (!src || src.deleted_at) return { done: true as const, skipped: 'source_deleted' };

        const entities = await q<{
          id: string;
          entity_kind: string;
          title: string;
          summary: string;
          source_version_id: string;
          evidence_id: string | null;
          attributes: Record<string, unknown>;
        }>(
          tx,
          sql`SELECT id, entity_kind, title, summary, source_version_id, evidence_id, attributes
              FROM knowledge_entities
              WHERE workspace_id = ${ws} AND owner_source_id = ${sourceId} AND status = 'active'
                ${cursorId ? sql`AND id > ${cursorId}::uuid` : sql``}
              ORDER BY id ASC
              LIMIT ${batchSize}`,
        );
        if (!entities.length) return { done: true as const };

        const entityIds = entities.map((e) => e.id);
        const facts = await q<{ entity_id: string; field_key: string; value_text: string | null; evidence_id: string }>(
          tx,
          sql`SELECT entity_id, field_key, value_text, evidence_id
              FROM knowledge_facts
              WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(entityIds)})`,
        );
        const factsByEntity = new Map<string, typeof facts>();
        for (const f of facts) {
          const list = factsByEntity.get(f.entity_id) ?? [];
          list.push(f);
          factsByEntity.set(f.entity_id, list);
        }

        const workspaceConcepts = await q<{
          id: string;
          concept_key: string;
          label: string;
          phrases: string[];
          exclusions: string[];
          review_state: string;
        }>(
          tx,
          sql`SELECT id, concept_key, label, phrases, exclusions, review_state
              FROM capability_concepts
              WHERE workspace_id = ${ws} AND review_state IN ('approved','proposed')`,
        );

        const sparseIds: string[] = [];
        for (const entity of entities) {
          metrics.entitiesScanned += 1;
          const eFacts = factsByEntity.get(entity.id) ?? [];
          const descriptiveFacts = eFacts.filter(
            (f) => !COMMERCIAL_ONLY_FIELD.test(f.field_key) && Boolean((f.value_text ?? '').trim()),
          );
          const corpus = [entity.title, entity.summary, ...descriptiveFacts.map((f) => f.value_text ?? '')]
            .join(' \n ')
            .trim();

          // Sparse entity check: only code + price, no application/descriptive text -> flag, never fabricate capability.
          if (descriptiveFacts.length === 0 && !entity.summary.trim() && tokenize(entity.title).length <= 2) {
            sparseIds.push(entity.id);
            metrics.flaggedSparse += 1;
            continue;
          }

          const normCorpus = normalizeText(corpus);
          const inferredRole = inferOfferingRole(entity.entity_kind, corpus);
          const role: CapabilityRole = inferredRole === 'unknown' ? 'complete_offering' : inferredRole;

          // 1) Match against existing workspace capability concepts using evidence-backed text
          for (const concept of workspaceConcepts) {
            const needles = [concept.label, ...(concept.phrases ?? [])]
              .map((p) => normalizeText(p))
              .filter((p) => p.length >= 4);
            const matchedNeedle = needles.find((n) => normCorpus.includes(n));
            if (!matchedNeedle) continue;

            const excludedHit = (concept.exclusions ?? []).some((ex) => {
              const normEx = normalizeText(ex);
              return normEx.length >= 3 && normCorpus.includes(normEx);
            });
            const supportingFact =
              descriptiveFacts.find((f) => normalizeText(f.value_text ?? '').includes(matchedNeedle)) ?? descriptiveFacts[0];
            const evId = supportingFact?.evidence_id ?? entity.evidence_id;
            if (!evId) continue;

            const polarity: CapabilityPolarity =
              excludedHit || (supportingFact && EXCLUSION_CUE.test(supportingFact.value_text ?? ''))
                ? 'excludes'
                : 'supports';

            await tx.execute(sql`
              INSERT INTO entity_capabilities (workspace_id, entity_id, concept_id, role, polarity, conditions, source_version_id, evidence_id, review_state, origin)
              VALUES (${ws}, ${entity.id}, ${concept.id}, ${role}, ${polarity}, ${jsonb({ matchedPhrase: matchedNeedle })},
                      ${entity.source_version_id}, ${evId}, 'proposed', 'enrichment')
              ON CONFLICT (workspace_id, entity_id, concept_id, role, polarity) DO NOTHING`);
            metrics.linksProposed += 1;
          }

          // 2) Extract explicit structured application / scope facts into proposed concepts (never auto-approved)
          for (const f of descriptiveFacts) {
            if (!APPLICATION_FIELD.test(f.field_key)) continue;
            const rawText = (f.value_text ?? '').trim();
            if (rawText.length < 5 || rawText.length > 240) continue;
            const segments = rawText
              .split(/[;\n|]+/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 5 && s.length <= 120)
              .slice(0, 3);
            for (const seg of segments) {
              const cKey = slugifyConcept(seg);
              if (!cKey || cKey.length < 4) continue;
              const existingConcept = await one<{ id: string }>(
                tx,
                sql`INSERT INTO capability_concepts (workspace_id, concept_key, label, definition, language, phrases, review_state)
                    VALUES (${ws}, ${cKey}, ${seg}, ${seg}, 'en', ${textArray([seg])}, 'proposed')
                    ON CONFLICT (workspace_id, concept_key) DO UPDATE SET updated_at = capability_concepts.updated_at
                    RETURNING id`,
              );
              if (!existingConcept) continue;
              metrics.conceptsProposed += 1;
              const polarity: CapabilityPolarity = EXCLUSION_CUE.test(seg) ? 'excludes' : 'supports';
              await tx.execute(sql`
                INSERT INTO entity_capabilities (workspace_id, entity_id, concept_id, role, polarity, conditions, source_version_id, evidence_id, review_state, origin)
                VALUES (${ws}, ${entity.id}, ${existingConcept.id}, ${role}, ${polarity}, ${jsonb({ sourceField: f.field_key })},
                        ${entity.source_version_id}, ${f.evidence_id}, 'proposed', 'enrichment')
                ON CONFLICT (workspace_id, entity_id, concept_id, role, polarity) DO NOTHING`);
              metrics.linksProposed += 1;
            }
          }
        }

        if (sparseIds.length) {
          await tx.execute(sql`
            UPDATE knowledge_entities
            SET attributes = attributes || '{"missingApplicationKnowledge": true}'::jsonb,
                updated_at = now()
            WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(sparseIds)})`);
        }

        const lastId = entities[entities.length - 1].id;
        await tx.execute(sql`
          UPDATE knowledge_jobs SET checkpoint = ${jsonb({ lastEntityId: lastId, scanned: metrics.entitiesScanned })}
          WHERE workspace_id = ${ws} AND id = ${job.id}`);

        return { done: entities.length < batchSize, lastId };
      });

      if (batchResult.done) break;
      cursorId = batchResult.lastId ?? null;
      if (Date.now() - leaseExtendedAt > 60_000) {
        await extendLease();
        leaseExtendedAt = Date.now();
      }
    }

    this.logger.log({ workspace: redact(ws), source: redact(sourceId), ...metrics }, 'Capability enrichment finished');
    return metrics;
  }

  /* ------------------------------------- Need-to-Capability Discovery -- */

  /**
   * Maps a customer goal / problem description (EN / HI / Hinglish) to
   * workspace-approved capability concepts, then joins to approved, live,
   * projection-visible entity_capabilities links.
   */
  async discoverByNeed(
    ws: string,
    query: string,
    projection: Projection,
    options?: { asOf?: string; limit?: number; includeRoles?: CapabilityRole[]; entityKinds?: string[] },
  ): Promise<CapabilityDiscoveryResult> {
    const variants = queryVariants(query);
    const queryNorms = variants.map((v) => normalizeText(v)).filter(Boolean);
    const queryTokens = new Set(variants.flatMap(tokenize));
    if (!queryNorms.length) return { status: 'unmapped', matchedConcepts: [], hits: [] };
    const asOf = options?.asOf ?? new Date().toISOString();
    const limit = Math.min(50, Math.max(1, options?.limit ?? 24));

    return this.database.withTenant(ws, async (tx) => {
      const cachedConcepts = this.approvedConceptCache.get(ws);
      const nowMs = Date.now();
      let concepts: CachedConceptRow[];
      if (cachedConcepts && cachedConcepts.expiresAt > nowMs) {
        concepts = cachedConcepts.rows;
      } else {
        concepts = await q<CachedConceptRow>(
          tx,
          sql`SELECT id, concept_key, label, task, object_noun, definition, phrases, exclusions
              FROM capability_concepts
              WHERE workspace_id = ${ws} AND review_state = 'approved'
              LIMIT 500`,
        );
        if (this.approvedConceptCache.size > 300) {
          const first = this.approvedConceptCache.keys().next().value;
          if (first) this.approvedConceptCache.delete(first);
        }
        this.approvedConceptCache.set(ws, { expiresAt: nowMs + 30_000, rows: concepts });
      }
      if (!concepts.length) return { status: 'unmapped', matchedConcepts: [], hits: [] };

      const scoredConcepts: Array<{
        conceptId: string;
        conceptKey: string;
        label: string;
        score: number;
        matchedPhrase: string;
      }> = [];

      for (const c of concepts) {
        // Skip concept if query explicitly matches one of its exclusions
        const exclusionMatch = (c.exclusions ?? []).some((ex) => {
          const nex = normalizeText(ex);
          return nex.length >= 3 && queryNorms.some((qn) => qn.includes(nex));
        });
        if (exclusionMatch) continue;

        const candidatePhrases = [
          c.label,
          c.task && c.object_noun ? `${c.task} ${c.object_noun}` : '',
          c.definition,
          ...(c.phrases ?? []),
        ].filter(Boolean);

        let bestScore = 0;
        let bestPhrase = c.label;

        for (const phrase of candidatePhrases) {
          const pNorm = normalizeText(phrase);
          if (!pNorm) continue;

          // Exact substring hit in any script variant
          if (queryNorms.some((qn) => qn.includes(pNorm) || (qn.length >= 4 && pNorm.includes(qn)))) {
            const s = 0.95;
            if (s > bestScore) {
              bestScore = s;
              bestPhrase = phrase;
            }
            continue;
          }

          // Token overlap (Jaccard / recall against phrase tokens)
          const pTokens = tokenize(phrase);
          if (!pTokens.length) continue;
          let overlap = 0;
          for (const pt of pTokens) {
            if (queryTokens.has(pt)) {
              overlap += 1;
            } else if (pt.length >= 4) {
              // Prefix / stem match for inflected words (e.g. insect/insects, makkhi/makkhiyan, dhool/dhul)
              for (const qt of queryTokens) {
                if (qt.length >= 4 && (qt.startsWith(pt.slice(0, 4)) || pt.startsWith(qt.slice(0, 4)))) {
                  overlap += 0.7;
                  break;
                }
              }
            }
          }
          if (overlap > 0) {
            const phraseRecall = overlap / pTokens.length;
            const queryPrecision = overlap / Math.max(1, queryTokens.size);
            const s = 0.65 * phraseRecall + 0.35 * queryPrecision;
            if (s > bestScore) {
              bestScore = s;
              bestPhrase = phrase;
            }
          }
        }

        if (bestScore >= 0.32) {
          scoredConcepts.push({
            conceptId: c.id,
            conceptKey: c.concept_key,
            label: c.label,
            score: Number(bestScore.toFixed(4)),
            matchedPhrase: bestPhrase,
          });
        }
      }

      // Also check pg_trgm similarity on concept label/phrases if token scoring found nothing
      if (!scoredConcepts.length) {
        const lastNorm = queryNorms[queryNorms.length - 1];
        if (lastNorm.length >= 3) {
          const trgm = await q<{ id: string; concept_key: string; label: string; score: number }>(
            tx,
            sql`SELECT id, concept_key, label,
                       GREATEST(
                         similarity(lower(label), ${lastNorm}),
                         COALESCE((SELECT max(similarity(lower(p), ${lastNorm})) FROM unnest(phrases) AS p), 0)
                       )::float AS score
                FROM capability_concepts
                WHERE workspace_id = ${ws} AND review_state = 'approved'
                ORDER BY score DESC
                LIMIT 5`,
          );
          for (const row of trgm) {
            if (row.score >= 0.25) {
              scoredConcepts.push({
                conceptId: row.id,
                conceptKey: row.concept_key,
                label: row.label,
                score: Number(row.score.toFixed(4)),
                matchedPhrase: row.label,
              });
            }
          }
        }
      }

      scoredConcepts.sort((a, b) => b.score - a.score);
      const topConcepts = scoredConcepts.slice(0, 6);
      if (!topConcepts.length) return { status: 'unmapped', matchedConcepts: [], hits: [] };

      const conceptIds = topConcepts.map((c) => c.conceptId);
      const scoreByConcept = new Map(topConcepts.map((c) => [c.conceptId, c]));

      const links = await q<{
        entity_id: string;
        entity_kind: string;
        entity_key: string;
        title: string;
        concept_id: string;
        role: CapabilityRole;
        polarity: CapabilityPolarity;
        conditions: Record<string, unknown>;
        evidence_id: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT ec.entity_id, e.entity_kind, e.entity_key, e.title, ec.concept_id,
                   ec.role, ec.polarity, ec.conditions, ec.evidence_id, ec.source_version_id
            FROM entity_capabilities ec
            JOIN knowledge_entities e ON e.workspace_id = ec.workspace_id AND e.id = ec.entity_id
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE ec.workspace_id = ${ws}
              AND ec.concept_id = ANY(${uuidArray(conceptIds)})
              AND ec.review_state = 'approved'
              AND e.status = 'active'
              AND s.deleted_at IS NULL
              AND s.active_version_id IS NOT NULL
              AND (ec.effective_from IS NULL OR ec.effective_from <= ${asOf}::timestamptz)
              AND (ec.effective_to IS NULL OR ec.effective_to >= ${asOf}::timestamptz)
              ${projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}
              ${options?.includeRoles?.length ? sql`AND ec.role = ANY(${textArray(options.includeRoles)})` : sql``}
              ${options?.entityKinds?.length ? sql`AND e.entity_kind = ANY(${textArray(options.entityKinds)})` : sql``}
            LIMIT ${limit * 2}`,
      );

      // Rank complete offerings above spare parts / accessories unless specifically requested
      const roleBoost = (role: CapabilityRole): number => {
        if (role === 'complete_equipment' || role === 'complete_offering' || role === 'installation_service' || role === 'subscription') {
          return 1.0;
        }
        if (role === 'support_process') return 0.9;
        if (role === 'accessory') return 0.6;
        return 0.45; // spare_part / component
      };

      const hits: CapabilityDiscoveryHit[] = links
        .map((l) => {
          const concept = scoreByConcept.get(l.concept_id)!;
          return {
            entityId: l.entity_id,
            entityKind: l.entity_kind,
            code: l.entity_key,
            title: l.title,
            conceptId: l.concept_id,
            conceptKey: concept.conceptKey,
            conceptLabel: concept.label,
            role: l.role,
            polarity: l.polarity,
            conditions: l.conditions ?? {},
            evidenceId: l.evidence_id,
            sourceVersionId: l.source_version_id,
            score: Number((concept.score * roleBoost(l.role)).toFixed(4)),
            matchedPhrase: concept.matchedPhrase,
          };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return {
        status: hits.length > 0 ? 'mapped' : 'unmapped',
        matchedConcepts: topConcepts,
        hits,
      };
    });
  }

  /**
   * Batched capability discovery across many RFQ / chat queries in at most 1–2 SQL
   * queries total (0 queries when cached approved concepts are empty or unmapped).
   */
  async discoverByNeedBatch(
    ws: string,
    queries: Array<{ key: string; query: string }>,
    projection: Projection,
    options?: { asOf?: string; limit?: number; includeRoles?: CapabilityRole[]; entityKinds?: string[] },
  ): Promise<Map<string, CapabilityDiscoveryResult>> {
    const out = new Map<string, CapabilityDiscoveryResult>();
    if (!queries.length) return out;
    const asOf = options?.asOf ?? new Date().toISOString();
    const limit = Math.min(50, Math.max(1, options?.limit ?? 12));

    let concepts: CachedConceptRow[];
    const cachedConcepts = this.approvedConceptCache.get(ws);
    const nowMs = Date.now();
    if (cachedConcepts && cachedConcepts.expiresAt > nowMs) {
      concepts = cachedConcepts.rows;
    } else {
      concepts = await this.database.withTenant(ws, async (tx) =>
        q<CachedConceptRow>(
          tx,
          sql`SELECT id, concept_key, label, task, object_noun, definition, phrases, exclusions
              FROM capability_concepts
              WHERE workspace_id = ${ws} AND review_state = 'approved'
              LIMIT 500`,
        ),
      );
      if (this.approvedConceptCache.size > 300) {
        const first = this.approvedConceptCache.keys().next().value;
        if (first) this.approvedConceptCache.delete(first);
      }
      this.approvedConceptCache.set(ws, { expiresAt: nowMs + 30_000, rows: concepts });
    }

    if (!concepts.length) {
      for (const item of queries) out.set(item.key, { status: 'unmapped', matchedConcepts: [], hits: [] });
      return out;
    }

    // Pre-normalize concepts once for the entire batch
    const preparedConcepts = concepts.map((c) => ({
      raw: c,
      exclusions: (c.exclusions ?? []).map((ex) => normalizeText(ex)).filter((ex) => ex.length >= 3),
      phrases: [
        c.label,
        c.task && c.object_noun ? `${c.task} ${c.object_noun}` : '',
        c.definition,
        ...(c.phrases ?? []),
      ]
        .filter(Boolean)
        .map((p) => ({ raw: p, norm: normalizeText(p), tokens: tokenize(p) }))
        .filter((p) => p.norm.length > 0),
    }));

    type ScoredConcept = { conceptId: string; conceptKey: string; label: string; score: number; matchedPhrase: string };
    const matchedByKey = new Map<string, ScoredConcept[]>();
    const neededConceptIds = new Set<string>();

    for (const item of queries) {
      const variants = queryVariants(item.query);
      const queryNorms = variants.map((v) => normalizeText(v)).filter(Boolean);
      const queryTokens = new Set(variants.flatMap(tokenize));
      if (!queryNorms.length) {
        out.set(item.key, { status: 'unmapped', matchedConcepts: [], hits: [] });
        continue;
      }

      const scored: ScoredConcept[] = [];
      for (const pc of preparedConcepts) {
        if (pc.exclusions.some((nex) => queryNorms.some((qn) => qn.includes(nex)))) continue;
        let bestScore = 0;
        let bestPhrase = pc.raw.label;
        for (const phrase of pc.phrases) {
          if (queryNorms.some((qn) => qn.includes(phrase.norm) || (qn.length >= 4 && phrase.norm.includes(qn)))) {
            if (0.95 > bestScore) {
              bestScore = 0.95;
              bestPhrase = phrase.raw;
            }
            continue;
          }
          if (!phrase.tokens.length) continue;
          let overlap = 0;
          for (const pt of phrase.tokens) {
            if (queryTokens.has(pt)) {
              overlap += 1;
            } else if (pt.length >= 4) {
              for (const qt of queryTokens) {
                if (qt.length >= 4 && (qt.startsWith(pt.slice(0, 4)) || pt.startsWith(qt.slice(0, 4)))) {
                  overlap += 0.7;
                  break;
                }
              }
            }
          }
          if (overlap > 0) {
            const s = 0.65 * (overlap / phrase.tokens.length) + 0.35 * (overlap / Math.max(1, queryTokens.size));
            if (s > bestScore) {
              bestScore = s;
              bestPhrase = phrase.raw;
            }
          }
        }
        if (bestScore >= 0.32) {
          scored.push({
            conceptId: pc.raw.id,
            conceptKey: pc.raw.concept_key,
            label: pc.raw.label,
            score: Number(bestScore.toFixed(4)),
            matchedPhrase: bestPhrase,
          });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, 6);
      if (top.length > 0) {
        matchedByKey.set(item.key, top);
        for (const c of top) neededConceptIds.add(c.conceptId);
      } else {
        out.set(item.key, { status: 'unmapped', matchedConcepts: [], hits: [] });
      }
    }

    if (neededConceptIds.size === 0) return out;

    const allConceptIds = [...neededConceptIds];
    const links = await this.database.withTenant(ws, (tx) =>
      q<{
        entity_id: string;
        entity_kind: string;
        entity_key: string;
        title: string;
        concept_id: string;
        role: CapabilityRole;
        polarity: CapabilityPolarity;
        conditions: Record<string, unknown>;
        evidence_id: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT ec.entity_id, e.entity_kind, e.entity_key, e.title, ec.concept_id,
                   ec.role, ec.polarity, ec.conditions, ec.evidence_id, ec.source_version_id
            FROM entity_capabilities ec
            JOIN knowledge_entities e ON e.workspace_id = ec.workspace_id AND e.id = ec.entity_id
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE ec.workspace_id = ${ws}
              AND ec.concept_id = ANY(${uuidArray(allConceptIds)})
              AND ec.review_state = 'approved'
              AND e.status = 'active'
              AND s.deleted_at IS NULL
              AND s.active_version_id IS NOT NULL
              AND (ec.effective_from IS NULL OR ec.effective_from <= ${asOf}::timestamptz)
              AND (ec.effective_to IS NULL OR ec.effective_to >= ${asOf}::timestamptz)
              ${projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}
              ${options?.includeRoles?.length ? sql`AND ec.role = ANY(${textArray(options.includeRoles)})` : sql``}
              ${options?.entityKinds?.length ? sql`AND e.entity_kind = ANY(${textArray(options.entityKinds)})` : sql``}`,
      ),
    );

    const linksByConcept = new Map<string, typeof links>();
    for (const l of links) {
      const list = linksByConcept.get(l.concept_id) ?? [];
      list.push(l);
      linksByConcept.set(l.concept_id, list);
    }

    const roleBoost = (role: CapabilityRole): number => {
      if (role === 'complete_equipment' || role === 'complete_offering' || role === 'installation_service' || role === 'subscription') {
        return 1.0;
      }
      if (role === 'support_process') return 0.9;
      if (role === 'accessory') return 0.6;
      return 0.45;
    };

    for (const [key, topConcepts] of matchedByKey) {
      const hits: CapabilityDiscoveryHit[] = [];
      for (const concept of topConcepts) {
        const cLinks = linksByConcept.get(concept.conceptId) ?? [];
        for (const l of cLinks) {
          hits.push({
            entityId: l.entity_id,
            entityKind: l.entity_kind,
            code: l.entity_key,
            title: l.title,
            conceptId: l.concept_id,
            conceptKey: concept.conceptKey,
            conceptLabel: concept.label,
            role: l.role,
            polarity: l.polarity,
            conditions: l.conditions ?? {},
            evidenceId: l.evidence_id,
            sourceVersionId: l.source_version_id,
            score: Number((concept.score * roleBoost(l.role)).toFixed(4)),
            matchedPhrase: concept.matchedPhrase,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      const sliced = hits.slice(0, limit);
      out.set(key, {
        status: sliced.length > 0 ? 'mapped' : 'unmapped',
        matchedConcepts: topConcepts,
        hits: sliced,
      });
    }

    return out;
  }
}
