/**
 * Safe operator audit, dry-run remapping, shadow indexing and rollback service (§22).
 *
 * Read-only methods (`auditWorkspace`, `dryRunRemap`) never mutate tenant data.
 * Mutating operations (`shadowReindex`, `rollbackGeneration`) require explicit
 * caller authorization (`knowledge.publish`), run inside tenant-scoped
 * transactions, preserve the currently active generation until replacement is
 * verified, and record an audit event.
 */
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { type KnowledgeCategorySlug } from '../domain/categories.js';
import { isSensitiveHeader, targetFieldsFor } from '../domain/field-schema.js';
import { buildChunks, manifestHash } from '../domain/projection.js';
import { audit, one, q, redact } from '../knowledge.db.js';
import { KnowledgeJobsService } from './knowledge-jobs.service.js';
import { KnowledgePublicationService } from './knowledge-publication.service.js';

export interface SourceAuditReport {
  sourceId: string;
  displayName: string;
  categorySlug: KnowledgeCategorySlug;
  activeVersionId: string | null;
  activeGeneration: number;
  latestGeneration: number;
  activeEntities: number;
  activeChunks: number;
  missingVectors: number;
  modelOrDimensionMismatches: number;
  orphanedChunks: number;
  staleManifest: boolean;
  ambiguousCommercialColumns: number;
  sensitiveBuyerExposedFacts: number;
  strandedImportStatus: string | null;
  healthy: boolean;
  findings: string[];
}

@Injectable()
export class KnowledgeRemediationService {
  private readonly logger = new Logger(KnowledgeRemediationService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(KnowledgePublicationService) private readonly publication: KnowledgePublicationService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
  ) {}

  /** Read-only quality & index integrity audit across a workspace (or one source). */
  async auditWorkspace(
    workspaceId: string,
    userId: string | null,
    options: { sourceId?: string } = {},
  ): Promise<{
    workspaceId: string;
    expectedModel: string;
    expectedDimensions: number;
    checkedSources: number;
    healthySources: number;
    sourcesNeedingAttention: number;
    sources: SourceAuditReport[];
  }> {
    const model = this.ai.embeddingModel;
    const dimensions = this.ai.embeddingDimensions;

    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const sources = await q<{
          id: string;
          display_name: string;
          category_slug: KnowledgeCategorySlug;
          active_version_id: string | null;
          active_generation: number;
          latest_gen: number | null;
          stranded_status: string | null;
        }>(
          tx,
          sql`SELECT s.id, s.display_name, s.category_slug, s.active_version_id, s.active_generation,
                     (SELECT max(g.generation) FROM knowledge_index_generations g WHERE g.workspace_id = s.workspace_id AND g.source_id = s.id) AS latest_gen,
                     (SELECT i.status FROM knowledge_imports i WHERE i.workspace_id = s.workspace_id AND i.source_id = s.id
                       AND i.status IN ('needs_review','ready','failed') ORDER BY i.created_at DESC LIMIT 1) AS stranded_status
              FROM knowledge_sources s
              WHERE s.workspace_id = ${workspaceId} AND s.deleted_at IS NULL
                ${options.sourceId ? sql`AND s.id = ${options.sourceId}` : sql``}
              ORDER BY s.updated_at DESC`,
        );

        const reports: SourceAuditReport[] = [];
        for (const s of sources) {
          const findings: string[] = [];
          const stats = await one<{
            active_entities: number;
            active_chunks: number;
            missing_vectors: number;
            mismatch_vectors: number;
            orphaned_chunks: number;
            sensitive_buyer_facts: number;
          }>(
            tx,
            sql`SELECT
                  (SELECT count(*)::int FROM knowledge_entities e WHERE e.workspace_id = ${workspaceId} AND e.owner_source_id = ${s.id} AND e.status = 'active') AS active_entities,
                  (SELECT count(*)::int FROM knowledge_chunks c WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active') AS active_chunks,
                  (SELECT count(*)::int FROM knowledge_chunks c WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active'
                    AND NOT EXISTS (SELECT 1 FROM knowledge_embeddings e WHERE e.workspace_id = c.workspace_id AND e.chunk_id = c.id AND e.model = ${model} AND e.dimensions = ${dimensions})) AS missing_vectors,
                  (SELECT count(*)::int FROM knowledge_chunks c JOIN knowledge_embeddings e ON e.workspace_id = c.workspace_id AND e.chunk_id = c.id
                    WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active'
                      AND (e.model <> ${model} OR e.dimensions <> ${dimensions})) AS mismatch_vectors,
                  (SELECT count(*)::int FROM knowledge_chunks c JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
                    WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active' AND e.status <> 'active') AS orphaned_chunks,
                  (SELECT count(*)::int FROM knowledge_facts f JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
                    WHERE f.workspace_id = ${workspaceId} AND e.owner_source_id = ${s.id} AND f.is_current AND f.visibility <> 'internal_only'
                      AND (f.field_key ~* 'cost|margin|profit|purchase|landing|commission|internal_note')) AS sensitive_buyer_facts`,
          );

          const ambig = await one<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n
                FROM knowledge_import_columns c
                JOIN knowledge_imports i ON i.workspace_id = c.workspace_id AND i.id = c.import_id
                WHERE c.workspace_id = ${workspaceId}
                  AND i.source_id = ${s.id}
                  AND i.source_version_id = ${s.active_version_id}
                  AND (c.outcome = 'unresolved' OR (c.outcome = 'mapped' AND NOT c.confident))`,
          );

          let staleManifest = false;
          if (s.active_version_id) {
            const activeGen = await one<{ manifest_hash: string; model: string }>(
              tx,
              sql`SELECT manifest_hash, model FROM knowledge_index_generations
                  WHERE workspace_id = ${workspaceId} AND source_id = ${s.id} AND generation = ${s.active_generation} AND status = 'active'`,
            );
            const expected = (await this.publication.projectionEntities(tx, workspaceId, s.id)).flatMap(buildChunks);
            staleManifest = !activeGen || activeGen.model !== model || activeGen.manifest_hash !== manifestHash(expected);
          }

          if (s.active_version_id && s.active_generation === 0) findings.push('Source is published but has no active vector generation.');
          if ((stats?.missing_vectors ?? 0) > 0) findings.push(`${stats!.missing_vectors} active chunk(s) missing embeddings for ${model} (${dimensions}d).`);
          if ((stats?.mismatch_vectors ?? 0) > 0) findings.push(`${stats!.mismatch_vectors} active embedding(s) have model or dimension mismatch.`);
          if ((stats?.orphaned_chunks ?? 0) > 0) findings.push(`${stats!.orphaned_chunks} active chunk(s) reference inactive/archived entities.`);
          if (staleManifest) findings.push('Active index manifest differs from current canonical entities.');
          if ((stats?.sensitive_buyer_facts ?? 0) > 0) findings.push(`${stats!.sensitive_buyer_facts} potentially sensitive fact(s) are marked buyer-visible.`);
          if ((ambig?.n ?? 0) > 0) findings.push(`${ambig!.n} column(s) on the active import remain unconfirmed or unresolved.`);
          if (s.stranded_status) findings.push(`Latest import is in state '${s.stranded_status}'.`);

          reports.push({
            sourceId: s.id,
            displayName: s.display_name,
            categorySlug: s.category_slug,
            activeVersionId: s.active_version_id,
            activeGeneration: s.active_generation,
            latestGeneration: Number(s.latest_gen ?? s.active_generation),
            activeEntities: stats?.active_entities ?? 0,
            activeChunks: stats?.active_chunks ?? 0,
            missingVectors: stats?.missing_vectors ?? 0,
            modelOrDimensionMismatches: stats?.mismatch_vectors ?? 0,
            orphanedChunks: stats?.orphaned_chunks ?? 0,
            staleManifest,
            ambiguousCommercialColumns: ambig?.n ?? 0,
            sensitiveBuyerExposedFacts: stats?.sensitive_buyer_facts ?? 0,
            strandedImportStatus: s.stranded_status,
            healthy: findings.length === 0,
            findings,
          });
        }

        const healthySources = reports.filter((r) => r.healthy).length;
        return {
          workspaceId,
          expectedModel: model,
          expectedDimensions: dimensions,
          checkedSources: reports.length,
          healthySources,
          sourcesNeedingAttention: reports.length - healthySources,
          sources: reports,
        };
      },
      { userId: userId ?? undefined },
    );
  }

  /**
   * Read-only dry-run remapping inspection for an existing source's latest import.
   * Highlights potentially unsafe historical commercial mappings or sensitive
   * headers without modifying any database rows.
   */
  async dryRunRemap(workspaceId: string, userId: string | null, sourceId: string) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const src = await one<{ id: string; display_name: string; category_slug: KnowledgeCategorySlug; business_type: 'product' | 'service' | 'hybrid' | null }>(
          tx,
          sql`SELECT id, display_name, category_slug, business_type FROM knowledge_sources
              WHERE workspace_id = ${workspaceId} AND id = ${sourceId} AND deleted_at IS NULL`,
        );
        if (!src) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');

        const imp = await one<{ id: string; status: string; created_at: string }>(
          tx,
          sql`SELECT id, status, created_at FROM knowledge_imports
              WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId}
              ORDER BY created_at DESC LIMIT 1`,
        );
        if (!imp) {
          return { sourceId, displayName: src.display_name, importId: null, recommendations: [], columnsInspected: 0 };
        }

        const cols = await q<{
          id: string;
          sheet_name: string;
          header_display: string;
          target_field: string | null;
          outcome: string;
          confident: boolean;
          proposal_origin: string | null;
        }>(
          tx,
          sql`SELECT c.id, COALESCE(r.sheet_name, r.region_key) AS sheet_name, c.header_display, c.target_field, c.outcome, c.confident, c.proposal_origin
              FROM knowledge_import_columns c
              JOIN knowledge_import_regions r ON r.workspace_id = c.workspace_id AND r.id = c.region_id
              WHERE c.workspace_id = ${workspaceId} AND c.import_id = ${imp.id}
              ORDER BY r.ordinal, c.column_ordinal`,
        );

        const targetFields = targetFieldsFor(src.category_slug, src.business_type);
        const recommendations: Array<{
          columnId: string;
          sheetName: string;
          rawHeader: string;
          currentFieldKey: string | null;
          currentOutcome: string;
          issue: string;
          suggestedAction: string;
        }> = [];

        for (const c of cols) {
          const sensitive = isSensitiveHeader(c.header_display);
          if (sensitive && c.target_field && /^(price\.|catalog\.price_or_rate)/.test(c.target_field)) {
            recommendations.push({
              columnId: c.id,
              sheetName: c.sheet_name,
              rawHeader: c.header_display,
              currentFieldKey: c.target_field,
              currentOutcome: c.outcome,
              issue: 'Sensitive cost/margin header mapped to buyer-facing price field.',
              suggestedAction: 'Remap to internal_only custom attribute and review buyer-visible pricing column.',
            });
          } else if (sensitive && c.outcome === 'mapped' && c.confident && c.proposal_origin !== 'user') {
            recommendations.push({
              columnId: c.id,
              sheetName: c.sheet_name,
              rawHeader: c.header_display,
              currentFieldKey: c.target_field,
              currentOutcome: c.outcome,
              issue: 'Sensitive header was auto-mapped without explicit internal_only verification.',
              suggestedAction: 'Confirm internal_only visibility before buyer-facing retrieval.',
            });
          } else if (c.target_field && !c.target_field.startsWith('attr.') && !targetFields.some((f) => f.key === c.target_field)) {
            recommendations.push({
              columnId: c.id,
              sheetName: c.sheet_name,
              rawHeader: c.header_display,
              currentFieldKey: c.target_field,
              currentOutcome: c.outcome,
              issue: `Field '${c.target_field}' is not in the current schema registry for ${src.category_slug}.`,
              suggestedAction: 'Re-run mapping under current schema version.',
            });
          } else if (c.outcome === 'unresolved' || (c.outcome === 'mapped' && !c.confident)) {
            recommendations.push({
              columnId: c.id,
              sheetName: c.sheet_name,
              rawHeader: c.header_display,
              currentFieldKey: c.target_field,
              currentOutcome: c.outcome,
              issue: `Column remains ${c.outcome === 'unresolved' ? 'unresolved' : 'unconfirmed'}.`,
              suggestedAction: 'Review and confirm canonical field or custom attribute.',
            });
          }
        }

        return {
          sourceId,
          displayName: src.display_name,
          importId: imp.id,
          importStatus: imp.status,
          columnsInspected: cols.length,
          recommendationsCount: recommendations.length,
          recommendations,
          dryRunOnly: true,
        };
      },
      { userId: userId ?? undefined },
    );
  }

  /**
   * Builds a shadow index generation for an already-published source without
   * disturbing the currently serving active generation until verified.
   */
  async shadowReindexSource(workspaceId: string, userId: string | null, sourceId: string, requestId?: string) {
    const model = this.ai.embeddingModel;
    const result = await this.database.withTenant(
      workspaceId,
      async (tx) => {
        const src = await one<{ id: string; active_version_id: string | null; active_generation: number; latest_gen: number | null }>(
          tx,
          sql`SELECT s.id, s.active_version_id, s.active_generation,
                     (SELECT max(g.generation) FROM knowledge_index_generations g WHERE g.workspace_id = s.workspace_id AND g.source_id = s.id) AS latest_gen
              FROM knowledge_sources s
              WHERE s.workspace_id = ${workspaceId} AND s.id = ${sourceId} AND s.deleted_at IS NULL FOR UPDATE`,
        );
        if (!src) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');
        if (!src.active_version_id) throw apiError(HttpStatus.CONFLICT, 'source_not_published', 'Source has no active published version to reindex.');

        const nextGen = Math.max(Number(src.latest_gen ?? 0), src.active_generation) + 1;
        const expectedChunks = await this.publication.writeGeneration(tx, workspaceId, sourceId, src.active_version_id, nextGen, model);
        const jobId = await this.jobs.enqueue(tx, {
          workspaceId,
          kind: 'index_generation',
          refId: sourceId,
          dedupeKey: `shadow-index:${sourceId}:${nextGen}:${model}`,
          payload: { generation: nextGen, model, shadow: true },
        });
        await audit(tx, {
          workspaceId,
          userId,
          action: 'knowledge.shadow_reindex.scheduled',
          targetType: 'knowledge_source',
          targetId: sourceId,
          metadata: { activeGeneration: src.active_generation, shadowGeneration: nextGen, expectedChunks, model },
          requestId,
        });
        return { sourceId, servingGeneration: src.active_generation, shadowGeneration: nextGen, expectedChunks, model, jobId };
      },
      { userId: userId ?? undefined },
    );
    this.jobs.wake();
    this.logger.log({ workspace: redact(workspaceId), source: redact(sourceId), shadowGen: result.shadowGeneration }, 'Shadow reindex scheduled');
    return result;
  }

  /**
   * Rolls back a source's serving index generation to the last verified
   * retained generation (or a specified targetGeneration).
   */
  async rollbackGeneration(
    workspaceId: string,
    userId: string | null,
    sourceId: string,
    targetGeneration?: number,
    requestId?: string,
  ) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const src = await one<{ id: string; active_generation: number }>(
          tx,
          sql`SELECT id, active_generation FROM knowledge_sources
              WHERE workspace_id = ${workspaceId} AND id = ${sourceId} AND deleted_at IS NULL FOR UPDATE`,
        );
        if (!src) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');

        const candidate = await one<{ generation: number; model: string; expected_chunks: number; manifest_hash: string }>(
          tx,
          sql`SELECT g.generation, g.model, g.expected_chunks, g.manifest_hash
              FROM knowledge_index_generations g
              WHERE g.workspace_id = ${workspaceId}
                AND g.source_id = ${sourceId}
                AND g.status IN ('superseded','active')
                AND g.generation < ${src.active_generation}
                ${targetGeneration ? sql`AND g.generation = ${targetGeneration}` : sql``}
                AND g.activated_at IS NOT NULL
              ORDER BY g.generation DESC
              LIMIT 1`,
        );
        if (!candidate) {
          throw apiError(
            HttpStatus.CONFLICT,
            'rollback_generation_unavailable',
            'No prior verified generation is available to roll back to.',
          );
        }

        const retainedChunks = await one<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM knowledge_chunks c
              WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${sourceId} AND c.generation = ${candidate.generation}
                AND EXISTS (SELECT 1 FROM knowledge_embeddings e WHERE e.workspace_id = c.workspace_id AND e.chunk_id = c.id AND e.model = ${candidate.model})`,
        );
        if ((retainedChunks?.n ?? 0) !== candidate.expected_chunks) {
          throw apiError(
            HttpStatus.CONFLICT,
            'rollback_chunks_incomplete',
            `Prior generation ${candidate.generation} has ${retainedChunks?.n ?? 0}/${candidate.expected_chunks} retained embedded chunks; schedule a shadow reindex instead.`,
          );
        }

        await tx.execute(sql`UPDATE knowledge_chunks SET status = 'superseded'
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND status = 'active' AND generation <> ${candidate.generation}`);
        await tx.execute(sql`UPDATE knowledge_chunks SET status = 'active', activated_at = now()
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND generation = ${candidate.generation}`);
        await tx.execute(sql`UPDATE knowledge_index_generations SET status = 'superseded'
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND status = 'active' AND generation <> ${candidate.generation}`);
        await tx.execute(sql`UPDATE knowledge_index_generations SET status = 'active', activated_at = now()
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND generation = ${candidate.generation} AND model = ${candidate.model}`);
        await tx.execute(sql`UPDATE knowledge_sources SET active_generation = ${candidate.generation}, updated_at = now()
                             WHERE workspace_id = ${workspaceId} AND id = ${sourceId}`);

        await audit(tx, {
          workspaceId,
          userId,
          action: 'knowledge.generation.rolled_back',
          targetType: 'knowledge_source',
          targetId: sourceId,
          metadata: { fromGeneration: src.active_generation, toGeneration: candidate.generation, model: candidate.model },
          requestId,
        });

        return {
          sourceId,
          previousGeneration: src.active_generation,
          activeGeneration: candidate.generation,
          model: candidate.model,
          restoredChunks: retainedChunks?.n ?? 0,
        };
      },
      { userId: userId ?? undefined },
    );
  }
}
