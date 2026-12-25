/**
 * Publication: one database transaction that
 *  - re-checks permission-relevant state (revision, blocking issues, version order),
 *  - writes evidence, entities, typed facts, dated commercial observations, aliases,
 *  - archives ONLY in full-replacement mode, never rows that were excluded,
 *    never items another live source owns,
 *  - versions the source (previous published version → superseded),
 *  - writes the expected chunk manifest for a new index generation,
 *  - enqueues the embedding job (transactional outbox) and an audit event.
 * The embedding provider is never called inside this transaction.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceRole } from '../../../infrastructure/database/schema/core.schema.js';
import { hasCapability } from '../../workspaces/capabilities.js';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { type KnowledgeCategorySlug, PREPROCESSING_VERSION, type Visibility } from '../domain/categories.js';
import { FIELD_SCHEMA_VERSION, fieldByKey, normalizeHeader, targetFieldsFor } from '../domain/field-schema.js';
import { layoutFingerprint } from '../domain/mapping.js';
import { type ManualPayload, manualCategory, manualDrafts } from '../domain/manual.js';
import { type ProjectionEntity, buildChunks, manifestHash } from '../domain/projection.js';
import type { EntityDraft, EvidenceDraft, FactDraft } from '../domain/records.js';
import { normalizeText } from '../domain/values.js';
import { audit, jsonb, one, phaseTimer, q, redact, slices, textArray, type Tx, uuidArray } from '../knowledge.db.js';
import { KnowledgeJobsService } from './knowledge-jobs.service.js';
import { type ImportDrafts, type ImportRow, KnowledgeStagingService } from './knowledge-staging.service.js';

export interface PublishCounts {
  inserted: number;
  updated: number;
  unchanged: number;
  archived: number;
  excluded: number;
  skippedOwnedElsewhere: number;
}

interface PublishCoreInput {
  workspaceId: string;
  userId: string;
  sourceId: string;
  sourceVersionId: string;
  importId: string | null;
  categorySlug: KnowledgeCategorySlug;
  mode: 'incremental_merge' | 'full_replacement';
  drafts: EntityDraft[];
  excludedKeys: Set<string>;
  excludedRowCount: number;
  visibility: Visibility;
  idempotencyKey: string;
  requestHash: string;
  expectedRevision: number | null;
  requestId?: string;
}

const COLUMN_LEVEL_CODES = new Set(['column_unresolved', 'column_needs_confirmation', 'required_field_missing']);
/** Attribute keys that change with row position, not with meaning. */
const VOLATILE_ATTRIBUTES = new Set(['sourceRow', 'sheet']);

const dec = (v: string | null | undefined) => {
  if (v === null || v === undefined || v === '') return null;
  try {
    return new Decimal(v).toString();
  } catch {
    return v;
  }
};

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const stableAttributes = (attrs: Record<string, unknown>) =>
  stable(Object.fromEntries(Object.entries(attrs ?? {}).filter(([k]) => !VOLATILE_ATTRIBUTES.has(k))));

function factSignature(f: { state: string; text: string | null; numeric: string | null; rangeMin: string | null; rangeMax: string | null; qualifier: string | null; unit: string | null; currency: string | null; basis: string | null; conditions: unknown; visibility: string }) {
  return stable([f.state, f.text, dec(f.numeric), dec(f.rangeMin), dec(f.rangeMax), f.qualifier, f.unit, f.currency, f.basis, f.conditions ?? {}, f.visibility]);
}

const isoDate = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

@Injectable()
export class KnowledgePublicationService {
  private readonly logger = new Logger(KnowledgePublicationService.name);
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(KnowledgeStagingService) private readonly staging: KnowledgeStagingService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  /* --------------------------------------------------- import commit -- */

  async publishImport(
    workspaceId: string,
    userId: string,
    importId: string,
    input: {
      expectedRevision: number;
      publishValidOnly?: boolean;
      idempotencyKey?: string;
      prevalidated?: { drafts: ImportDrafts; revision: number };
      skipView?: boolean;
    },
    requestId?: string,
  ) {
    const result = await this.database.withTenant(
      workspaceId,
      async (tx) => {
        const imp = await this.staging.loadImport(tx, workspaceId, importId, true);
        if (!imp) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
        const idempotencyKey = input.idempotencyKey ?? `publish:${importId}:${input.expectedRevision}`;
        const requestHash = createHash('sha256').update(stable([importId, input.expectedRevision, Boolean(input.publishValidOnly)])).digest('hex');

        // Replay after commit returns the same logical result.
        const prior = await one<{ request_hash: string }>(
          tx,
          sql`SELECT request_hash FROM knowledge_publications WHERE workspace_id = ${workspaceId} AND idempotency_key = ${idempotencyKey}`,
        );
        if (prior) {
          if (prior.request_hash !== requestHash) throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This publish key was already used for a different request.');
          return input.skipView ? null : this.staging.view(tx, workspaceId, importId);
        }
        if (imp.source_deleted_at) throw apiError(HttpStatus.CONFLICT, 'source_deleted', 'This source was deleted.');
        if (imp.status !== 'ready' && imp.status !== 'needs_review') {
          throw apiError(HttpStatus.CONFLICT, 'import_not_reviewable', `This import is ${imp.status}.`);
        }
        if (imp.revision !== input.expectedRevision) {
          throw apiError(HttpStatus.CONFLICT, 'version_conflict', `The review changed (now revision ${imp.revision}). Reload before publishing.`);
        }
        await this.assertNotOutdated(tx, imp);
        const timer = phaseTimer();

        const usePrevalidated = Boolean(input.prevalidated && input.prevalidated.revision === imp.revision);
        if (!usePrevalidated) {
          await this.staging.validate(tx, workspaceId, importId);
        }
        timer.mark('revalidateMs');
        const open = await q<{ code: string; severity: string }>(
          tx,
          sql`SELECT code, severity FROM knowledge_review_issues WHERE workspace_id = ${workspaceId} AND import_id = ${importId}
              AND severity = 'blocking_error' AND resolved_at IS NULL`,
        );
        if (open.length && !input.publishValidOnly) {
          throw apiError(HttpStatus.CONFLICT, 'blocking_issues', `${open.length} blocking issue(s) must be resolved first, or publish valid rows only.`);
        }
        if (open.some((i) => COLUMN_LEVEL_CODES.has(i.code))) {
          throw apiError(HttpStatus.CONFLICT, 'mapping_incomplete', 'Finish the column decisions before publishing.');
        }

        const current = usePrevalidated ? imp : (await this.staging.loadImport(tx, workspaceId, importId))!;
        const drafts = usePrevalidated ? input.prevalidated!.drafts : await this.staging.buildDrafts(tx, current);
        timer.mark('draftsMs');
        const excludedRows = drafts.rowResults.filter((r) => r.outcome !== 'accepted').length;
        if (drafts.entities.length === 0) {
          throw apiError(
            HttpStatus.CONFLICT,
            'nothing_to_publish',
            current.publish_mode === 'full_replacement'
              ? 'No valid rows to publish; replacing would archive everything.'
              : 'No valid rows or passages to publish from this file.',
          );
        }

        const counts = await this.publishCore(tx, {
          workspaceId,
          userId,
          sourceId: current.source_id,
          sourceVersionId: current.source_version_id,
          importId,
          categorySlug: current.category_slug,
          mode: current.publish_mode,
          drafts: drafts.entities,
          excludedKeys: drafts.excludedKeys,
          excludedRowCount: excludedRows,
          visibility: (await this.sourceVisibility(tx, workspaceId, current.source_version_id)) ?? 'internal_only',
          idempotencyKey,
          requestHash,
          expectedRevision: input.expectedRevision,
          requestId,
        });

        timer.mark('coreMs');
        await this.persistTemplates(tx, current, userId);
        await tx.execute(sql`UPDATE knowledge_staged_units SET outcome = 'published'
                             WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND outcome = 'accepted'`);
        await tx.execute(sql`UPDATE knowledge_staged_units SET outcome = 'published'
                             WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND unit_kind = 'passage' AND outcome = 'pending'`);
        await tx.execute(sql`UPDATE knowledge_import_regions SET outcome = 'processed'
                             WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND outcome = 'awaiting_review'`);
        await tx.execute(sql`UPDATE knowledge_imports SET status = 'published', stage = 'published', processing_pct = 100, publish_valid_only = ${Boolean(input.publishValidOnly)},
                               published_at = now(), published_by = ${userId}, updated_at = now()
                             WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
        timer.mark('finalizeMs');
        this.logger.log({ import: redact(importId), counts, phases: timer.result() }, 'Knowledge import published');
        return input.skipView ? null : this.staging.view(tx, workspaceId, importId);
      },
      { userId },
    );
    this.jobs.wake();
    return result;
  }

  private async sourceVisibility(tx: Tx, workspaceId: string, versionId: string): Promise<Visibility | null> {
    const row = await one<{ visibility: Visibility }>(tx, sql`SELECT visibility FROM knowledge_source_versions WHERE workspace_id = ${workspaceId} AND id = ${versionId}`);
    return row?.visibility ?? null;
  }

  /** A slow or stale draft can never overwrite a newer published version of the same source. */
  private async assertNotOutdated(tx: Tx, imp: ImportRow) {
    const newer = await one<{ version_number: number }>(
      tx,
      sql`SELECT n.version_number FROM knowledge_source_versions n
          JOIN knowledge_source_versions me ON me.workspace_id = n.workspace_id AND me.id = ${imp.source_version_id}
          WHERE n.workspace_id = ${imp.workspace_id} AND n.source_id = ${imp.source_id} AND n.status = 'published'
            AND n.version_number > me.version_number LIMIT 1`,
    );
    if (newer) throw apiError(HttpStatus.CONFLICT, 'version_superseded', `Version ${newer.version_number} of this source is already published.`);
  }

  /** Approved decisions become the workspace's mapping for this layout and source family. */
  private async persistTemplates(tx: Tx, imp: ImportRow, userId: string) {
    const cols = await q<{ category_slug: string; header_path: string[]; column_ordinal: number; outcome: string; target_field: string | null; attribute_key: string | null; attribute_type: string | null; ignore_reason: string | null; unit: string | null; currency: string | null; basis: string | null; transform: unknown; value_profile: unknown; fingerprint_columns: string }>(
      tx,
      sql`SELECT r.category_slug, c.header_path, c.column_ordinal, c.outcome, c.target_field, c.attribute_key, c.attribute_type, c.ignore_reason,
                 c.unit, c.currency, c.basis, c.transform, c.value_profile, r.id AS fingerprint_columns
          FROM knowledge_import_columns c
          JOIN knowledge_import_regions r ON r.workspace_id = c.workspace_id AND r.id = c.region_id
          WHERE c.workspace_id = ${imp.workspace_id} AND c.import_id = ${imp.id} AND c.outcome <> 'unresolved' AND (c.confident OR c.decided_by IS NOT NULL)
          ORDER BY r.id, c.column_ordinal`,
    );
    if (!cols.length) return;
    // Fingerprint per region (a workbook can hold several layouts).
    const byRegion = new Map<string, typeof cols>();
    for (const c of cols) byRegion.set(c.fingerprint_columns, [...(byRegion.get(c.fingerprint_columns) ?? []), c]);
    const allCols = await q<{ region_id: string; column_ordinal: number; column_letter: string; header_path: string[]; header_display: string; category_slug: string }>(
      tx,
      sql`SELECT c.region_id, c.column_ordinal, c.column_letter, c.header_path, c.header_display, r.category_slug FROM knowledge_import_columns c
          JOIN knowledge_import_regions r ON r.workspace_id = c.workspace_id AND r.id = c.region_id
          WHERE c.workspace_id = ${imp.workspace_id} AND c.import_id = ${imp.id} ORDER BY c.column_ordinal`,
    );
    const dedupedTemplates = new Map<string, { row: Record<string, unknown>; sig: string; conflicted: boolean }>();
    for (const [regionId, decided] of byRegion) {
      const layout = allCols.filter((c) => c.region_id === regionId);
      const fingerprint = layoutFingerprint(layout[0]?.category_slug ?? imp.category_slug, layout.map((c) => ({ ordinal: c.column_ordinal, letter: c.column_letter, headerPath: c.header_path, display: c.header_display })));
      for (const c of decided) {
        const decision = { outcome: c.outcome, targetField: c.target_field, attributeKey: c.attribute_key, attributeType: c.attribute_type, ignoreReason: c.ignore_reason, unit: c.unit, currency: c.currency, basis: c.basis, transform: c.transform };
        const row = {
          category_slug: c.category_slug,
          layout_fingerprint: fingerprint,
          header_norm: normalizeHeader(c.header_path.join(' / ')),
          column_ordinal: c.column_ordinal,
          decision,
          value_profile: c.value_profile,
        };
        const dedupeKey = `${c.category_slug}|${fingerprint}|${c.column_ordinal}`;
        const sig = stable(decision);
        const existing = dedupedTemplates.get(dedupeKey);
        if (existing) {
          if (existing.sig !== sig) existing.conflicted = true;
          continue;
        }
        dedupedTemplates.set(dedupeKey, { row, sig, conflicted: false });
      }
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const entry of dedupedTemplates.values()) {
      if (!entry.conflicted) rows.push(entry.row);
    }
    for (const batch of slices(rows, 500)) {
      await tx.execute(sql`
        INSERT INTO knowledge_mapping_templates (workspace_id, category_slug, business_type, source_family, layout_fingerprint, header_norm, column_ordinal,
          decision, value_profile, schema_version, approved_by, approved_at)
        SELECT ${imp.workspace_id}, x.category_slug, ${imp.business_type}, ${imp.source_family ?? 'untitled'}, x.layout_fingerprint, x.header_norm,
          x.column_ordinal, x.decision, x.value_profile, ${FIELD_SCHEMA_VERSION}, ${userId}, now()
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(category_slug text, layout_fingerprint text, header_norm text, column_ordinal int,
          decision jsonb, value_profile jsonb)
        ON CONFLICT (workspace_id, category_slug, layout_fingerprint, column_ordinal) DO UPDATE SET
          decision = EXCLUDED.decision, value_profile = EXCLUDED.value_profile, header_norm = EXCLUDED.header_norm, source_family = EXCLUDED.source_family,
          business_type = EXCLUDED.business_type, schema_version = EXCLUDED.schema_version, approved_by = EXCLUDED.approved_by, approved_at = now()`);
    }
  }

  /* ---------------------------------------------------- manual entry -- */

  /**
   * A manual entry is a versioned submission. Admins (knowledge.publish)
   * publish it immediately; members leave a reviewable draft in the queue.
   */
  async submitManual(workspaceId: string, userId: string, payload: ManualPayload, canPublish: boolean, idempotencyKey: string, requestId?: string) {
    const category = manualCategory(payload);
    const drafts = manualDrafts(payload);
    const primary = drafts[0];
    const requestHash = createHash('sha256').update(stable(payload)).digest('hex');
    const res = await this.database.withTenant(
      workspaceId,
      async (tx) => {
        const replay = await one<{ source_id: string; id: string }>(
          tx,
          sql`SELECT source_id, id FROM knowledge_source_versions WHERE workspace_id = ${workspaceId} AND idempotency_key = ${`manual:${idempotencyKey}`}`,
        );
        if (replay) {
          const v = await one<{ request_hash: string }>(tx, sql`SELECT request_hash FROM knowledge_source_versions WHERE workspace_id = ${workspaceId} AND id = ${replay.id}`);
          if (v?.request_hash !== requestHash) throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This entry key was already used for different content.');
          const existingEnt = await one<{ id: string; entity_key: string }>(
            tx,
            sql`SELECT id, entity_key FROM knowledge_entities WHERE workspace_id = ${workspaceId} AND owner_source_id = ${replay.source_id} AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
          );
          return {
            sourceId: replay.source_id,
            versionId: replay.id,
            entityId: existingEnt?.id ?? null,
            entityKey: existingEnt?.entity_key ?? primary.key,
            published: false,
            replayed: true,
          };
        }
        const ws = await one<{ business_type: string | null }>(tx, sql`SELECT business_type FROM workspaces WHERE id = ${workspaceId}`);
        if (payload.kind !== 'record') {
          const allowed = ws?.business_type === 'product' ? ['product'] : ws?.business_type === 'service' ? ['service'] : ['product', 'service'];
          if (!allowed.includes(payload.kind)) {
            throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'catalog_kind_not_allowed', `This workspace does not sell ${payload.kind}s.`);
          }
        }
        // The same item entered again becomes a new version of its manual source.
        const owner = await one<{ id: string; source_kind: string; display_name: string }>(
          tx,
          sql`SELECT s.id, s.source_kind, s.display_name FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${workspaceId} AND e.entity_kind = ${primary.kind} AND e.entity_key = ${primary.key}
                AND e.status = 'active' AND s.deleted_at IS NULL`,
        );
        if (owner && owner.source_kind !== 'manual') {
          throw apiError(HttpStatus.CONFLICT, 'maintained_by_file', `"${primary.title}" is maintained by the file "${owner.display_name}". Update it there.`);
        }
        const visibility = payload.visibility;
        let sourceId = owner?.id ?? null;
        if (!sourceId) {
          const created = await one<{ id: string }>(
            tx,
            sql`INSERT INTO knowledge_sources (workspace_id, category_slug, display_name, source_kind, visibility, business_type, created_by, tags)
                VALUES (${workspaceId}, ${category}, ${primary.title.slice(0, 200) || 'Manual entry'}, 'manual', ${visibility}, ${ws?.business_type ?? null}, ${userId},
                  ${textArray(payload.kind === 'service' ? ['Service Offering'] : payload.kind === 'product' ? ['Product Variant'] : ['Manual entry'])})
                RETURNING id`,
          );
          sourceId = created!.id;
        }
        const src = await one<{ latest_version_number: number }>(
          tx,
          sql`UPDATE knowledge_sources SET latest_version_number = latest_version_number + 1, display_name = ${primary.title.slice(0, 200) || 'Manual entry'},
                visibility = ${visibility}, updated_at = now()
              WHERE workspace_id = ${workspaceId} AND id = ${sourceId} RETURNING latest_version_number`,
        );
        const version = await one<{ id: string }>(
          tx,
          sql`INSERT INTO knowledge_source_versions (workspace_id, source_id, version_number, format, manual_payload, visibility, uploaded_by,
                idempotency_key, request_hash, status, effective_from, effective_to)
              VALUES (${workspaceId}, ${sourceId}, ${src!.latest_version_number}, 'manual', ${jsonb(payload)}, ${visibility}, ${userId},
                ${`manual:${idempotencyKey}`}, ${requestHash}, 'needs_review',
                ${payload.kind === 'record' ? isoDate(payload.fields.effectiveFrom) : null}, ${payload.kind === 'record' ? isoDate(payload.fields.effectiveTo) : null})
              RETURNING id`,
        );
        const imp = await one<{ id: string; revision: number }>(
          tx,
          sql`INSERT INTO knowledge_imports (workspace_id, source_id, source_version_id, category_slug, business_type, status, stage, parser_version,
                publish_mode, processing_pct, created_by, currency_confirmed)
              VALUES (${workspaceId}, ${sourceId}, ${version!.id}, ${category}, ${ws?.business_type ?? null}, 'ready', 'review', 'manual-1',
                'full_replacement', 100, ${userId}, true)
              RETURNING id, revision`,
        );
        await audit(tx, { workspaceId, userId, action: 'knowledge.manual.submitted', targetType: 'knowledge_source_version', targetId: version!.id, metadata: { category, sourceId }, requestId });
        if (canPublish) {
          await this.publishCore(tx, {
            workspaceId,
            userId,
            sourceId,
            sourceVersionId: version!.id,
            importId: imp!.id,
            categorySlug: category,
            mode: 'full_replacement',
            drafts,
            excludedKeys: new Set(),
            excludedRowCount: 0,
            visibility,
            idempotencyKey: `publish:${imp!.id}:${imp!.revision}`,
            requestHash,
            expectedRevision: imp!.revision,
            requestId,
          });
          await tx.execute(sql`UPDATE knowledge_imports SET status = 'published', stage = 'published', processing_pct = 100, published_at = now(), published_by = ${userId}
                               WHERE workspace_id = ${workspaceId} AND id = ${imp!.id}`);
        }
        const publishedEntity = canPublish
          ? await one<{ id: string; entity_key: string }>(
              tx,
              sql`SELECT id, entity_key FROM knowledge_entities
                  WHERE workspace_id = ${workspaceId} AND owner_source_id = ${sourceId}
                    AND entity_kind = ${primary.kind} AND entity_key = ${primary.key}
                    AND status = 'active'
                  LIMIT 1`,
            )
          : null;
        return {
          sourceId,
          versionId: version!.id,
          importId: imp!.id,
          entityId: publishedEntity?.id ?? null,
          entityKey: publishedEntity?.entity_key ?? primary.key,
          published: canPublish,
          replayed: false,
        };
      },
      { userId },
    );
    if (res.published) this.jobs.wake();
    return res;
  }

  /** Publishes a member's manual draft (same commit endpoint as file imports). */
  async publishManualImport(tx: Tx, imp: ImportRow, userId: string, expectedRevision: number, requestId?: string) {
    const payload = await one<{ manual_payload: ManualPayload; visibility: Visibility }>(
      tx,
      sql`SELECT manual_payload, visibility FROM knowledge_source_versions WHERE workspace_id = ${imp.workspace_id} AND id = ${imp.source_version_id}`,
    );
    const requestHash = createHash('sha256').update(stable(payload!.manual_payload)).digest('hex');
    await this.publishCore(tx, {
      workspaceId: imp.workspace_id,
      userId,
      sourceId: imp.source_id,
      sourceVersionId: imp.source_version_id,
      importId: imp.id,
      categorySlug: imp.category_slug,
      mode: 'full_replacement',
      drafts: manualDrafts(payload!.manual_payload),
      excludedKeys: new Set(),
      excludedRowCount: 0,
      visibility: payload!.visibility,
      idempotencyKey: `publish:${imp.id}:${expectedRevision}`,
      requestHash,
      expectedRevision,
      requestId,
    });
    await tx.execute(sql`UPDATE knowledge_imports SET status = 'published', stage = 'published', processing_pct = 100, published_at = now(), published_by = ${userId}
                         WHERE workspace_id = ${imp.workspace_id} AND id = ${imp.id}`);
  }

  async commit(workspaceId: string, userId: string, importId: string, input: { expectedRevision: number; publishValidOnly?: boolean; idempotencyKey?: string }, requestId?: string) {
    const manual = await this.database.withTenant(workspaceId, async (tx) => {
      const imp = await this.staging.loadImport(tx, workspaceId, importId, true);
      if (!imp) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
      if (imp.format !== 'manual') return false;
      if (imp.status === 'published') return true;
      if (imp.revision !== input.expectedRevision) throw apiError(HttpStatus.CONFLICT, 'version_conflict', 'The draft changed. Reload before publishing.');
      await this.assertNotOutdated(tx, imp);
      await this.publishManualImport(tx, imp, userId, input.expectedRevision, requestId);
      return true;
    }, { userId });
    if (manual) {
      this.jobs.wake();
      return this.staging.getView(workspaceId, userId, importId);
    }
    return this.publishImport(workspaceId, userId, importId, input, requestId);
  }

  /**
   * Publishes a freshly parsed import without a manual step, as the person who
   * uploaded it, when they may publish (owner/admin). Rows that still have a
   * blocking value problem stay out (publish valid rows only) and are listed on
   * the import. A member's upload waits for an owner or admin.
   */
  async autoPublish(
    workspaceId: string,
    importId: string,
    prevalidated?: { drafts: ImportDrafts; revision: number },
  ): Promise<{ published: boolean; reason?: string }> {
    const state = await this.database.withTenant(workspaceId, async (tx) => {
      const imp = await this.staging.loadImport(tx, workspaceId, importId);
      if (!imp) return null;
      const member = await one<{ role: WorkspaceRole }>(
        tx,
        sql`SELECT role FROM memberships WHERE workspace_id = ${workspaceId} AND user_id = ${imp.created_by}`,
      );
      return { imp, role: member?.role ?? null };
    });
    if (!state) return { published: false, reason: 'import_missing' };
    const { imp, role } = state;
    if (imp.status !== 'ready' && imp.status !== 'needs_review') return { published: false, reason: imp.status };
    if (!role || !hasCapability(role, 'knowledge.publish')) return { published: false, reason: 'uploader_cannot_publish' };
    await this.database.withTenant(workspaceId, (tx) =>
      tx.execute(sql`UPDATE knowledge_imports SET stage = 'publishing', processing_pct = 85, updated_at = now()
                     WHERE workspace_id = ${workspaceId} AND id = ${importId} AND status IN ('ready','needs_review')`),
    );
    try {
      await this.publishImport(workspaceId, imp.created_by, importId, {
        expectedRevision: imp.revision,
        publishValidOnly: true,
        idempotencyKey: `auto-publish:${importId}`,
        prevalidated,
        skipView: true,
      });
      return { published: true };
    } catch (error) {
      // Distinguish expected domain/validation skips (4xx HttpException) from
      // transient SQL / connection / infrastructure failures. Never silently
      // swallow unexpected infrastructure failures as a normal review skip.
      const status = error instanceof HttpException ? error.getStatus() : null;
      const isExpectedBusinessSkip = status !== null && status >= 400 && status < 500;
      if (!isExpectedBusinessSkip) {
        this.logger.error(
          { import: redact(importId), err: error instanceof Error ? error.message.slice(0, 300) : 'unknown' },
          'Auto-publish encountered transient/infrastructure error; rethrowing for retry',
        );
        throw error;
      }
      // Nothing valid to publish, or a newer version exists: leave it for review.
      await this.database.withTenant(workspaceId, (tx) =>
        tx.execute(sql`UPDATE knowledge_imports SET stage = 'review', processing_pct = 100, updated_at = now()
                       WHERE workspace_id = ${workspaceId} AND id = ${importId} AND status IN ('ready','needs_review')`),
      ).catch(() => {});
      const code = (error as { response?: { code?: string } })?.response?.code ?? (error instanceof Error ? error.message : 'unknown');
      this.logger.warn({ import: redact(importId), code }, 'Auto-publish skipped');
      return { published: false, reason: String(code) };
    }
  }

  /* -------------------------------------------------------------- core -- */

  async publishCore(tx: Tx, input: PublishCoreInput): Promise<PublishCounts> {
    const ws = input.workspaceId;
    const existingPub = await one<{ request_hash: string; result: PublishCounts }>(
      tx,
      sql`SELECT request_hash, result FROM knowledge_publications WHERE workspace_id = ${ws} AND idempotency_key = ${input.idempotencyKey}`,
    );
    if (existingPub) {
      if (existingPub.request_hash !== input.requestHash) throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'Publish key reused with a different payload.');
      return existingPub.result;
    }
    const source = await one<{ id: string; deleted_at: string | null }>(
      tx,
      sql`SELECT id, deleted_at FROM knowledge_sources WHERE workspace_id = ${ws} AND id = ${input.sourceId} FOR UPDATE`,
    );
    if (!source || source.deleted_at) throw apiError(HttpStatus.CONFLICT, 'source_deleted', 'This source was deleted.');
    const version = await one<{ uploaded_at: string; effective_from: string | null }>(
      tx,
      sql`SELECT uploaded_at, effective_from FROM knowledge_source_versions WHERE workspace_id = ${ws} AND id = ${input.sourceVersionId}`,
    );
    const gen = await one<{ g: number }>(
      tx,
      sql`SELECT GREATEST(
            (SELECT COALESCE(max(generation), 0) FROM knowledge_publications WHERE workspace_id = ${ws} AND source_id = ${input.sourceId}),
            (SELECT COALESCE(max(generation), 0) FROM knowledge_index_generations WHERE workspace_id = ${ws} AND source_id = ${input.sourceId})) + 1 AS g`,
    );
    const generation = Number(gen!.g);
    const counts: PublishCounts = { inserted: 0, updated: 0, unchanged: 0, archived: 0, excluded: input.excludedRowCount, skippedOwnedElsewhere: 0 };

    // --- evidence (one row per cited cell / passage / form field) -------
    const evidenceIds = new Map<EvidenceDraft, string>();
    const evidenceRows: Array<Record<string, unknown>> = [];
    const evidenceId = (e: EvidenceDraft | null | undefined, fieldKey?: string): string | null => {
      if (!e) return null;
      const known = evidenceIds.get(e);
      if (known) return known;
      const id = randomUUID();
      evidenceIds.set(e, id);
      evidenceRows.push({
        id,
        staged_unit_id: e.stagedUnitId ?? null,
        locator_type: e.locatorType,
        sheet_name: e.sheetName ?? null,
        region_key: e.regionKey ?? null,
        cell_address: e.cellAddress ?? null,
        row_ordinal: e.rowOrdinal ?? null,
        column_ordinal: e.columnOrdinal ?? null,
        header_path: e.headerPath ?? [],
        page: e.page ?? null,
        paragraph: e.paragraph ?? null,
        heading_path: e.headingPath ?? [],
        field_key: e.fieldKey ?? fieldKey ?? null,
        raw_value: e.rawValue,
        raw_type: e.rawType,
        display_value: e.displayValue,
        normalized_value: e.normalizedValue,
        decision_note: e.decisionNote,
      });
      return id;
    };

    // --- entity identity --------------------------------------------------
    // Only materialize a product_family entity when explicitly declared
    // (product.family or product.variant column, or manual entry) OR when
    // multiple variants share the same family key. Avoids creating 1-to-1
    // duplicate family stubs for thousands of standalone catalog rows.
    const familyCounts = new Map<string, number>();
    const familyExplicit = new Set<string>();
    for (const d of input.drafts) {
      if (!d.parent) continue;
      const fk = `${d.parent.kind}|${d.parent.key}`;
      familyCounts.set(fk, (familyCounts.get(fk) ?? 0) + 1);
      if (d.parent.explicit !== false) familyExplicit.add(fk);
    }
    const families = new Map<string, NonNullable<EntityDraft['parent']>>();
    for (const d of input.drafts) {
      if (!d.parent) continue;
      const fk = `${d.parent.kind}|${d.parent.key}`;
      if (familyExplicit.has(fk) || (familyCounts.get(fk) ?? 0) >= 2) {
        families.set(fk, d.parent);
      }
    }
    const allKeys = [...[...families.values()].map((f) => ({ kind: f.kind, key: f.key })), ...input.drafts.map((d) => ({ kind: d.kind, key: d.key }))];
    const existing = allKeys.length
      ? await q<{ id: string; entity_kind: string; entity_key: string; owner_source_id: string; status: string; title: string; summary: string; attributes: Record<string, unknown>; visibility: string; parent_entity_id: string | null; owner_live: boolean }>(
          tx,
          sql`SELECT e.id, e.entity_kind, e.entity_key, e.owner_source_id, e.status, e.title, e.summary, e.attributes, e.visibility, e.parent_entity_id,
                     (s.deleted_at IS NULL) AS owner_live
              FROM knowledge_entities e
              JOIN jsonb_to_recordset(${JSON.stringify(allKeys)}::jsonb) AS k(kind text, key text) ON e.entity_kind = k.kind AND e.entity_key = k.key
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws}
              FOR UPDATE OF e`,
        )
      : [];
    const existingByKey = new Map(existing.map((e) => [`${e.entity_kind}|${e.entity_key}`, e]));
    const ownedElsewhere = (k: string) => {
      const e = existingByKey.get(k);
      return Boolean(e && e.owner_source_id !== input.sourceId && e.status === 'active' && e.owner_live);
    };

    // Families: create the ones nobody owns; link to existing ones either way.
    const familyRows = [...families.entries()]
      .filter(([k]) => !ownedElsewhere(k))
      .map(([k, f]) => ({
        id: existingByKey.get(k)?.id ?? randomUUID(),
        kind: f.kind,
        key: f.key,
        parent_id: null,
        title: f.title,
        summary: '',
        visibility: input.visibility,
        audience: 'all',
        language: 'en',
        attributes: {},
        evidence_id: evidenceId(f.evidence, 'product.family'),
      }));

    const entityRows: Array<Record<string, unknown> & { id: string; kind: string; key: string }> = [];
    const draftById = new Map<string, EntityDraft>();
    const changed = new Set<string>();
    const familyIdByKey = new Map<string, string>();
    for (const [k, e] of existingByKey) if (k.startsWith('product_family|')) familyIdByKey.set(k, e.id);
    for (const f of familyRows) familyIdByKey.set(`${f.kind}|${f.key}`, f.id);

    const seenEntityKeys = new Set<string>();
    for (const d of input.drafts) {
      const k = `${d.kind}|${d.key}`;
      if (seenEntityKeys.has(k)) continue;
      seenEntityKeys.add(k);
      if (ownedElsewhere(k)) {
        counts.skippedOwnedElsewhere += 1;
        counts.excluded += 1;
        continue;
      }
      const prev = existingByKey.get(k);
      const id = prev?.id ?? randomUUID();
      const parentId = d.parent ? (familyIdByKey.get(`${d.parent.kind}|${d.parent.key}`) ?? null) : null;
      const attributes = { ...d.attributes, ...(d.catalogKind ? { catalogKind: d.catalogKind } : {}) };
      entityRows.push({
        id,
        kind: d.kind,
        key: d.key,
        parent_id: parentId,
        title: d.title,
        summary: d.summary,
        visibility: input.visibility,
        audience: d.audience,
        language: d.language,
        attributes,
        evidence_id: evidenceId(d.primaryEvidence),
      });
      draftById.set(id, d);
      if (!prev || prev.status !== 'active' || prev.owner_source_id !== input.sourceId) {
        changed.add(id);
        if (!prev || prev.status !== 'active') counts.inserted += 1;
      } else if (
        prev.title !== d.title ||
        prev.summary !== d.summary ||
        prev.visibility !== input.visibility ||
        prev.parent_entity_id !== parentId ||
        stableAttributes(prev.attributes) !== stableAttributes(attributes)
      ) {
        changed.add(id);
      }
    }

    // Never publish an empty ghost source when 100% of its items already
    // belong to another live source in this workspace.
    if (input.drafts.length > 0 && entityRows.length === 0 && counts.skippedOwnedElsewhere > 0) {
      throw apiError(
        HttpStatus.CONFLICT,
        'all_items_owned_elsewhere',
        'All items in this file already exist in another uploaded file. Upload an updated version of that file instead.',
      );
    }

    // Evidence for facts / observations / aliases (ids assigned before insert).
    for (const d of draftById.values()) {
      for (const f of d.facts) evidenceId(f.evidence, f.fieldKey);
      for (const o of d.observations) evidenceId(o.evidence);
      for (const a of d.aliases) evidenceId(a.evidence);
    }
    for (const batch of slices(evidenceRows, 5000)) {
      await tx.execute(sql`
        INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, import_id, staged_unit_id, locator_type, sheet_name, region_key,
          cell_address, row_ordinal, column_ordinal, header_path, page, paragraph, heading_path, field_key, raw_value, raw_type, display_value,
          normalized_value, decision_note, visibility, reviewed_by, reviewed_at)
        SELECT x.id, ${ws}, ${input.sourceId}, ${input.sourceVersionId}, ${input.importId}, x.staged_unit_id, x.locator_type, x.sheet_name, x.region_key,
          x.cell_address, x.row_ordinal, x.column_ordinal,
          CASE WHEN jsonb_array_length(x.header_path) = 0 THEN '{}'::text[] ELSE ARRAY(SELECT jsonb_array_elements_text(x.header_path)) END,
          x.page, x.paragraph,
          CASE WHEN jsonb_array_length(x.heading_path) = 0 THEN '{}'::text[] ELSE ARRAY(SELECT jsonb_array_elements_text(x.heading_path)) END,
          x.field_key, x.raw_value, x.raw_type, x.display_value,
          x.normalized_value, x.decision_note, ${input.visibility}, ${input.userId}, now()
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(id uuid, staged_unit_id uuid, locator_type text, sheet_name text, region_key text,
          cell_address text, row_ordinal int, column_ordinal int, header_path jsonb, page int, paragraph int, heading_path jsonb, field_key text,
          raw_value text, raw_type text, display_value text, normalized_value text, decision_note text)`);
    }

    // --- entities (families first so variants can point at them) --------
    const upsert = async (rows: Array<Record<string, unknown>>) => {
      const written: Array<{ id: string; entity_kind: string; entity_key: string }> = [];
      for (const batch of slices(rows, 4000)) {
        const res = await q<{ id: string; entity_kind: string; entity_key: string }>(
          tx,
          sql`INSERT INTO knowledge_entities (id, workspace_id, category_slug, entity_kind, entity_key, parent_entity_id, title, summary, status, visibility,
                audience, language, attributes, owner_source_id, source_version_id, evidence_id, approved_at, approved_by, updated_at, archived_at)
              SELECT x.id, ${ws}, ${input.categorySlug}, x.kind, x.key, x.parent_id, x.title, x.summary, 'active', x.visibility, x.audience, x.language,
                x.attributes, ${input.sourceId}, ${input.sourceVersionId}, x.evidence_id, now(), ${input.userId}, now(), NULL
              FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(id uuid, kind text, key text, parent_id uuid, title text, summary text,
                visibility text, audience text, language text, attributes jsonb, evidence_id uuid)
              ON CONFLICT (workspace_id, entity_kind, entity_key) DO UPDATE SET
                parent_entity_id = EXCLUDED.parent_entity_id, title = EXCLUDED.title, summary = EXCLUDED.summary, status = 'active',
                visibility = EXCLUDED.visibility, audience = EXCLUDED.audience, language = EXCLUDED.language, attributes = EXCLUDED.attributes,
                owner_source_id = EXCLUDED.owner_source_id, source_version_id = EXCLUDED.source_version_id, evidence_id = EXCLUDED.evidence_id,
                approved_at = now(), approved_by = EXCLUDED.approved_by, updated_at = now(), archived_at = NULL, category_slug = EXCLUDED.category_slug
              WHERE knowledge_entities.owner_source_id = EXCLUDED.owner_source_id
                 OR knowledge_entities.status = 'archived'
                 OR NOT EXISTS (SELECT 1 FROM knowledge_sources s WHERE s.workspace_id = knowledge_entities.workspace_id
                                AND s.id = knowledge_entities.owner_source_id AND s.deleted_at IS NULL)
              RETURNING id, entity_kind, entity_key`,
        );
        written.push(...res);
      }
      return written;
    };
    await upsert(familyRows);
    const writtenEntities = await upsert(entityRows);
    const writtenIds = new Set(writtenEntities.map((e) => e.id));
    for (const row of entityRows) {
      // Lost a race with another source that took the key first.
      if (!writtenIds.has(row.id)) {
        draftById.delete(row.id);
        counts.skippedOwnedElsewhere += 1;
        counts.excluded += 1;
      }
    }
    const touchedIds = [...draftById.keys()];
    const hasExisting = existingByKey.size > 0;

    // --- facts -------------------------------------------------------------
    const currentFacts = touchedIds.length && hasExisting
      ? await q<{ id: string; entity_id: string; field_key: string; value_state: string; value_text: string | null; value_numeric: string | null; range_min: string | null; range_max: string | null; qualifier: string | null; unit: string | null; currency: string | null; basis: string | null; conditions: unknown; visibility: string }>(
          tx,
          sql`SELECT id, entity_id, field_key, value_state, value_text, value_numeric::text, range_min::text, range_max::text, qualifier, unit, currency, basis, conditions, visibility
              FROM knowledge_facts WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(touchedIds)})`,
        )
      : [];
    const currentByKey = new Map(currentFacts.map((f) => [`${f.entity_id}|${f.field_key}`, f]));
    const factInserts: Array<Record<string, unknown>> = [];
    const factSupersede: string[] = [];
    const factRefresh: Array<{ id: string; evidence_id: string }> = [];
    const seenFactKeys = new Set<string>();
    for (const [entityId, d] of draftById) {
      for (const f of dedupeFacts(d.facts)) {
        const visibility = f.visibility ?? input.visibility;
        const v = f.value;
        const k = `${entityId}|${f.fieldKey}`;
        seenFactKeys.add(k);
        const sig = factSignature({ state: v.state, text: v.text, numeric: v.numeric, rangeMin: v.rangeMin, rangeMax: v.rangeMax, qualifier: v.qualifier, unit: v.unit, currency: v.currency, basis: v.basis, conditions: f.conditions ?? {}, visibility });
        const cur = currentByKey.get(k);
        const evId = evidenceIds.get(f.evidence)!;
        if (cur) {
          const curSig = factSignature({ state: cur.value_state, text: cur.value_text, numeric: cur.value_numeric, rangeMin: cur.range_min, rangeMax: cur.range_max, qualifier: cur.qualifier, unit: cur.unit, currency: cur.currency, basis: cur.basis, conditions: cur.conditions, visibility: cur.visibility });
          if (curSig === sig) {
            factRefresh.push({ id: cur.id, evidence_id: evId });
            continue;
          }
          factSupersede.push(cur.id);
        }
        changed.add(entityId);
        factInserts.push({
          entity_id: entityId,
          field_key: f.fieldKey,
          value_state: v.state,
          value_text: v.text ?? (v.state === 'invalid' ? v.display : null),
          value_numeric: v.state === 'zero' ? '0' : v.state === 'value' ? v.numeric : null,
          range_min: v.rangeMin,
          range_max: v.rangeMax,
          min_inclusive: v.minInclusive,
          max_inclusive: v.maxInclusive,
          qualifier: v.qualifier,
          unit: v.unit,
          currency: v.currency,
          basis: v.basis,
          conditions: { ...(f.conditions ?? {}), ...(v.note ? { note: v.note } : {}) },
          visibility,
          evidence_id: evId,
        });
      }
    }
    // Fields that disappeared from an entity this source owns are no longer current.
    for (const f of currentFacts) {
      if (!seenFactKeys.has(`${f.entity_id}|${f.field_key}`)) {
        factSupersede.push(f.id);
        changed.add(f.entity_id);
      }
    }
    for (const batch of slices(factSupersede, 5000)) {
      await tx.execute(sql`UPDATE knowledge_facts SET is_current = false, superseded_at = now() WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(batch)})`);
    }
    for (const batch of slices(factRefresh, 5000)) {
      await tx.execute(sql`UPDATE knowledge_facts f SET evidence_id = x.evidence_id, source_version_id = ${input.sourceVersionId}
                           FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(id uuid, evidence_id uuid)
                           WHERE f.workspace_id = ${ws} AND f.id = x.id`);
    }
    for (const batch of slices(factInserts, 5000)) {
      await tx.execute(sql`
        INSERT INTO knowledge_facts (workspace_id, entity_id, field_key, value_state, value_text, value_numeric, range_min, range_max, min_inclusive,
          max_inclusive, qualifier, unit, currency, basis, conditions, visibility, is_current, source_version_id, evidence_id, effective_from, approved_at, approved_by)
        SELECT ${ws}, x.entity_id, x.field_key, x.value_state, x.value_text, x.value_numeric::numeric, x.range_min::numeric, x.range_max::numeric,
          x.min_inclusive, x.max_inclusive, x.qualifier, x.unit, x.currency, x.basis, x.conditions, x.visibility, true, ${input.sourceVersionId},
          x.evidence_id, ${version?.effective_from ?? null}, now(), ${input.userId}
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(entity_id uuid, field_key text, value_state text, value_text text,
          value_numeric text, range_min text, range_max text, min_inclusive boolean, max_inclusive boolean, qualifier text, unit text, currency text,
          basis text, conditions jsonb, visibility text, evidence_id uuid)`);
    }

    // --- commercial observations (typed, dated: what this upload reported) --
    const obsRows: Array<Record<string, unknown>> = [];
    for (const [entityId, d] of draftById) {
      for (const o of d.observations) {
        obsRows.push({
          entity_id: entityId,
          kind: o.kind,
          state: o.state,
          amount: o.amount,
          currency: o.currency,
          quantity: o.quantity,
          unit: o.unit,
          basis: o.basis,
          scope: o.priceListScope,
          location: o.location,
          reservations_deducted: o.reservationsDeducted,
          valid_to: isoDate(o.validTo),
          evidence_id: evidenceIds.get(o.evidence)!,
        });
      }
    }
    if (obsRows.length) {
      if (hasExisting) {
        const before = await q<{ entity_id: string; observation_kind: string; sig: string }>(
          tx,
          sql`SELECT entity_id, observation_kind, concat_ws('|', value_state, amount::text, currency, quantity::text, unit, basis, location, price_list_scope) AS sig
              FROM knowledge_commercial_observations WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(touchedIds)})`,
        );
        const beforeSig = new Map(before.map((b) => [`${b.entity_id}|${b.observation_kind}`, b.sig]));
        for (const o of obsRows) {
          const prevSig = beforeSig.get(`${o.entity_id}|${o.kind}`);
          const amount = o.amount === null ? '' : new Decimal(String(o.amount)).toFixed(4);
          const quantity = o.quantity === null ? '' : new Decimal(String(o.quantity)).toFixed(4);
          const nextSig = [o.state, amount, o.currency, quantity, o.unit, o.basis, o.location, o.scope].filter((x) => x !== null && x !== '').join('|');
          const prevNorm = prevSig?.split('|').filter(Boolean).join('|');
          if (prevNorm !== nextSig) changed.add(o.entity_id as string);
        }
      } else {
        for (const o of obsRows) changed.add(o.entity_id as string);
      }
      for (const batch of slices(obsRows, 4000)) {
        if (hasExisting) {
          await tx.execute(sql`
            UPDATE knowledge_commercial_observations c SET is_current = false
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(entity_id uuid, kind text, location text, scope text)
            WHERE c.workspace_id = ${ws} AND c.is_current AND c.entity_id = x.entity_id AND c.observation_kind = x.kind
              AND COALESCE(c.location, '') = COALESCE(x.location, '') AND COALESCE(c.price_list_scope, '') = COALESCE(x.scope, '')`);
        }
        await tx.execute(sql`
          INSERT INTO knowledge_commercial_observations (workspace_id, entity_id, observation_kind, value_state, amount, currency, quantity, unit, basis,
            price_list_scope, location, reservations_deducted, valid_from, valid_to, observed_at, visibility, is_current, source_version_id, evidence_id)
          SELECT ${ws}, x.entity_id, x.kind, x.state, x.amount::numeric, x.currency, x.quantity::numeric, x.unit, x.basis, x.scope, x.location,
            x.reservations_deducted, ${version?.effective_from ?? null}, x.valid_to::timestamptz, ${version!.uploaded_at}::timestamptz, ${input.visibility}, true,
            ${input.sourceVersionId}, x.evidence_id
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(entity_id uuid, kind text, state text, amount text, currency text, quantity text,
            unit text, basis text, scope text, location text, reservations_deducted boolean, valid_to text, evidence_id uuid)`);
      }
    }

    // --- aliases ----------------------------------------------------------
    const aliasRows: Array<Record<string, unknown>> = [];
    for (const [entityId, d] of draftById) {
      const seen = new Set<string>();
      for (const a of d.aliases) {
        const norm = normalizeText(a.alias);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        aliasRows.push({ entity_id: entityId, alias: a.alias.slice(0, 300), alias_norm: norm.slice(0, 300), evidence_id: a.evidence ? evidenceIds.get(a.evidence) : null });
      }
    }
    if (touchedIds.length && hasExisting) {
      await tx.execute(sql`DELETE FROM knowledge_aliases WHERE workspace_id = ${ws} AND origin = 'source' AND entity_id = ANY(${uuidArray(touchedIds)})`);
    }
    for (const batch of slices(aliasRows, 5000)) {
      await tx.execute(sql`
        INSERT INTO knowledge_aliases (workspace_id, entity_id, alias, alias_norm, origin, evidence_id)
        SELECT ${ws}, x.entity_id, x.alias, x.alias_norm, 'source', x.evidence_id
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(entity_id uuid, alias text, alias_norm text, evidence_id uuid)
        ON CONFLICT (workspace_id, entity_id, alias_norm) DO NOTHING`);
    }

    for (const id of touchedIds) {
      const prev = existingByKey.get(`${draftById.get(id)!.kind}|${draftById.get(id)!.key}`);
      if (prev && prev.status === 'active' && prev.owner_source_id === input.sourceId) {
        if (changed.has(id)) counts.updated += 1;
        else counts.unchanged += 1;
      }
    }

    // --- archival: replacement mode only, never excluded keys ---------------
    if (input.mode === 'full_replacement') {
      const keep = [...input.excludedKeys].map((k) => {
        const [kind, ...rest] = k.split('|');
        return { kind, key: rest.join('|') };
      });
      const archived = await q<{ id: string }>(
        tx,
        sql`UPDATE knowledge_entities e SET status = 'archived', archived_at = now(), updated_at = now()
            WHERE e.workspace_id = ${ws} AND e.owner_source_id = ${input.sourceId} AND e.status = 'active'
              AND e.entity_kind <> 'product_family'
              AND NOT (e.id = ANY(${uuidArray(touchedIds)}))
              AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(keep)}::jsonb) AS k(kind text, key text)
                              WHERE k.kind = e.entity_kind AND k.key = e.entity_key)
            RETURNING e.id`,
      );
      counts.archived = archived.length;
      // A family with no active variant left is archived too.
      await tx.execute(sql`UPDATE knowledge_entities f SET status = 'archived', archived_at = now()
                           WHERE f.workspace_id = ${ws} AND f.owner_source_id = ${input.sourceId} AND f.entity_kind = 'product_family' AND f.status = 'active'
                             AND NOT EXISTS (SELECT 1 FROM knowledge_entities v WHERE v.workspace_id = f.workspace_id AND v.parent_entity_id = f.id AND v.status = 'active')`);
    }

    // --- versioning -----------------------------------------------------------
    await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'superseded', superseded_at = now()
                         WHERE workspace_id = ${ws} AND source_id = ${input.sourceId} AND status = 'published' AND id <> ${input.sourceVersionId}`);
    await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'published', approved_at = now(), approved_by = ${input.userId}
                         WHERE workspace_id = ${ws} AND id = ${input.sourceVersionId}`);
    await tx.execute(sql`UPDATE knowledge_imports SET status = 'superseded', updated_at = now()
                         WHERE workspace_id = ${ws} AND source_id = ${input.sourceId} AND status IN ('queued','processing','needs_review','ready')
                           AND id IS DISTINCT FROM ${input.importId}`);
    await tx.execute(sql`UPDATE knowledge_sources SET active_version_id = ${input.sourceVersionId}, visibility = ${input.visibility}, updated_at = now()
                         WHERE workspace_id = ${ws} AND id = ${input.sourceId}`);

    // --- expected projection work (chunk manifest) + outbox -------------------
    const model = this.ai.embeddingModel;
    const chunkCount = await this.writeGeneration(tx, ws, input.sourceId, input.sourceVersionId, generation, model);
    await tx.execute(sql`
      INSERT INTO knowledge_publications (workspace_id, source_id, source_version_id, import_id, mode, generation, idempotency_key, request_hash,
        expected_revision, inserted_count, updated_count, unchanged_count, archived_count, excluded_count, published_by, result)
      VALUES (${ws}, ${input.sourceId}, ${input.sourceVersionId}, ${input.importId}, ${input.mode}, ${generation}, ${input.idempotencyKey}, ${input.requestHash},
        ${input.expectedRevision}, ${counts.inserted}, ${counts.updated}, ${counts.unchanged}, ${counts.archived}, ${counts.excluded}, ${input.userId},
        ${jsonb({ ...counts, chunks: chunkCount, generation })})`);
    await this.jobs.enqueue(tx, {
      workspaceId: ws,
      kind: 'index_generation',
      refId: input.sourceId,
      dedupeKey: `index:${input.sourceId}:${generation}:${model}`,
      payload: { generation, model },
    });
    await this.jobs.enqueue(tx, {
      workspaceId: ws,
      kind: 'enrich_capabilities',
      refId: input.sourceId,
      dedupeKey: `enrich:${input.sourceId}:${generation}`,
      payload: { sourceVersionId: input.sourceVersionId, generation },
    });
    await audit(tx, {
      workspaceId: ws,
      userId: input.userId,
      action: 'knowledge.published',
      targetType: 'knowledge_source',
      targetId: input.sourceId,
      metadata: { versionId: input.sourceVersionId, importId: input.importId, generation, mode: input.mode, ...counts, chunks: chunkCount },
      requestId: input.requestId,
    });
    return counts;
  }

  /**
   * Builds the projection text for every active entity of the source and
   * records it as generation `g` (pending). Same text → same content hash,
   * so the worker reuses vectors instead of re-embedding.
   */
  async writeGeneration(tx: Tx, ws: string, sourceId: string, versionId: string, generation: number, model: string): Promise<number> {
    const entities = await this.projectionEntities(tx, ws, sourceId);
    const chunks = entities.flatMap(buildChunks);
    const chunkLinksByKey = new Map(chunks.map((c) => [c.chunkKey, c.evidenceLinks]));
    const chunkEvidenceRows: Array<{ chunk_id: string; fact_id: string | null; evidence_id: string; field_key: string | null }> = [];
    for (const batch of slices(chunks, 4000)) {
      const inserted = await q<{ id: string; chunk_key: string }>(
        tx,
        sql`
          INSERT INTO knowledge_chunks (workspace_id, source_id, source_version_id, generation, entity_id, evidence_id, chunk_key, projection, audience,
            language, content, content_hash, preprocessing_version, status)
          SELECT ${ws}, ${sourceId}, ${versionId}, ${generation}, x.entity_id, x.evidence_id, x.chunk_key, x.projection, x.audience, x.language, x.content,
            x.content_hash, ${PREPROCESSING_VERSION}, 'pending'
          FROM jsonb_to_recordset(${JSON.stringify(batch.map((c) => ({ entity_id: c.entityId, evidence_id: c.evidenceId, chunk_key: c.chunkKey, projection: c.projection, audience: c.audience, language: c.language, content: c.content, content_hash: c.contentHash })))}::jsonb)
            AS x(entity_id uuid, evidence_id uuid, chunk_key text, projection text, audience text, language text, content text, content_hash text)
          ON CONFLICT (workspace_id, source_id, generation, chunk_key) DO NOTHING
          RETURNING id, chunk_key`,
      );
      for (const row of inserted) {
        for (const link of chunkLinksByKey.get(row.chunk_key) ?? []) {
          chunkEvidenceRows.push({
            chunk_id: row.id,
            fact_id: link.factId,
            evidence_id: link.evidenceId,
            field_key: link.fieldKey,
          });
        }
      }
    }
    for (const batch of slices(chunkEvidenceRows, 5000)) {
      await tx.execute(sql`
        INSERT INTO chunk_evidence (workspace_id, chunk_id, fact_id, evidence_id, field_key)
        SELECT ${ws}, x.chunk_id, x.fact_id, x.evidence_id, x.field_key
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(chunk_id uuid, fact_id uuid, evidence_id uuid, field_key text)
        ON CONFLICT (workspace_id, chunk_id, evidence_id, field_key) DO NOTHING`);
    }
    await tx.execute(sql`
      INSERT INTO knowledge_index_generations (workspace_id, source_id, source_version_id, generation, model, expected_chunks, manifest_hash, status)
      VALUES (${ws}, ${sourceId}, ${versionId}, ${generation}, ${model}, ${chunks.length}, ${manifestHash(chunks)}, 'building')
      ON CONFLICT (workspace_id, source_id, generation, model) DO NOTHING`);
    return chunks.length;
  }

  async projectionEntities(tx: Tx, ws: string, sourceId: string): Promise<ProjectionEntity[]> {
    const rows = await q<{ id: string; kind: string; key: string; title: string; summary: string; visibility: Visibility; audience: string; language: string; attributes: Record<string, unknown>; evidence_id: string | null; family_title: string | null; category_slug: KnowledgeCategorySlug; business_type: string | null }>(
      tx,
      sql`SELECT e.id, e.entity_kind AS kind, e.entity_key AS key, e.title, e.summary, e.visibility, e.audience, e.language, e.attributes, e.evidence_id,
                 p.title AS family_title, e.category_slug, s.business_type
          FROM knowledge_entities e
          JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
          LEFT JOIN knowledge_entities p ON p.workspace_id = e.workspace_id AND p.id = e.parent_entity_id
          WHERE e.workspace_id = ${ws} AND e.owner_source_id = ${sourceId} AND e.status = 'active'
          ORDER BY e.id`,
    );
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const facts = await q<{ id: string; entity_id: string; field_key: string; value_state: string; value_text: string | null; value_numeric: string | null; range_min: string | null; range_max: string | null; qualifier: string | null; unit: string | null; currency: string | null; basis: string | null; conditions: Record<string, unknown>; visibility: Visibility; evidence_id: string }>(
      tx,
      sql`SELECT id, entity_id, field_key, value_state, value_text, value_numeric::text, range_min::text, range_max::text, qualifier, unit, currency, basis, conditions, visibility, evidence_id
          FROM knowledge_facts WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(ids)}) ORDER BY field_key`,
    );
    const aliases = await q<{ entity_id: string; alias: string }>(
      tx,
      sql`SELECT entity_id, alias FROM knowledge_aliases WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(ids)}) ORDER BY alias`,
    );
    const caps = await q<{ entity_id: string; label: string; role: string; polarity: string; evidence_id: string }>(
      tx,
      sql`SELECT ec.entity_id, cc.label, ec.role, ec.polarity, ec.evidence_id
          FROM entity_capabilities ec
          JOIN capability_concepts cc ON cc.workspace_id = ec.workspace_id AND cc.id = ec.concept_id
          WHERE ec.workspace_id = ${ws} AND ec.entity_id = ANY(${uuidArray(ids)})
            AND ec.review_state = 'approved' AND cc.review_state = 'approved'
          ORDER BY cc.label`,
    );
    const capsBy = new Map<string, Array<{ label: string; role: string; polarity: string; evidenceId: string }>>();
    for (const c of caps) {
      const list = capsBy.get(c.entity_id) ?? [];
      list.push({ label: c.label, role: c.role, polarity: c.polarity, evidenceId: c.evidence_id });
      capsBy.set(c.entity_id, list);
    }
    const factsBy = new Map<string, typeof facts>();
    for (const f of facts) {
      let list = factsBy.get(f.entity_id);
      if (!list) {
        list = [];
        factsBy.set(f.entity_id, list);
      }
      list.push(f);
    }
    const aliasesBy = new Map<string, string[]>();
    for (const a of aliases) {
      let list = aliasesBy.get(a.entity_id);
      if (!list) {
        list = [];
        aliasesBy.set(a.entity_id, list);
      }
      list.push(a.alias);
    }
    const fieldsCache = new Map<string, ReturnType<typeof targetFieldsFor>>();
    const getFields = (slug: KnowledgeCategorySlug, bt: 'product' | 'service' | 'hybrid' | null) => {
      const k = `${slug}|${bt ?? ''}`;
      let cached = fieldsCache.get(k);
      if (!cached) {
        cached = targetFieldsFor(slug, bt);
        fieldsCache.set(k, cached);
      }
      return cached;
    };
    return rows
      // Skip 0-fact product_family grouping stubs from semantic chunks: every
      // child product_variant chunk already carries `Family: <familyTitle>`.
      .filter((r) => !(r.kind === 'product_family' && !(factsBy.get(r.id)?.length)))
      .map((r) => {
        const fields = getFields(r.category_slug, (r.business_type as 'product' | 'service' | 'hybrid' | null) ?? null);
        return {
          id: r.id,
          kind: r.kind,
          key: r.key,
          title: r.title,
          summary: r.summary,
          visibility: r.visibility,
          audience: r.audience,
          language: r.language,
          familyTitle: r.family_title,
          aliases: (aliasesBy.get(r.id) ?? []).filter((a) => a !== r.title),
          attributes: r.attributes,
          evidenceId: r.evidence_id,
          capabilities: capsBy.get(r.id) ?? [],
          facts: (factsBy.get(r.id) ?? [])
            .filter((f) => f.value_state === 'value' || f.value_state === 'zero')
            .map((f) => ({
              factId: f.id,
              fieldKey: f.field_key,
              label: fieldByKey(fields, f.field_key)?.label ?? humanize(f.field_key),
              display: factDisplay(f),
              visibility: f.visibility,
              qualifier: f.qualifier,
              conditions: f.conditions ?? {},
              evidenceId: f.evidence_id,
            })),
        };
      });
  }
}

export function humanize(fieldKey: string): string {
  const last = fieldKey
    .replace(/^attr\./, '')
    .replace(/^(company|clause|brand|faq|offer|service|product|details|playbook|order|stock|price|tax|catalog|record)\./, '');
  const text = last.replace(/[._]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function factDisplay(f: { value_state: string; value_text: string | null; value_numeric: string | null; range_min: string | null; range_max: string | null; unit: string | null; currency?: string | null }): string {
  if (f.value_state === 'zero') return `0${f.unit ? ` ${f.unit}` : ''}`;
  if (f.range_min !== null && f.range_max !== null) return `${dec(f.range_min)}–${dec(f.range_max)}${f.unit ? ` ${f.unit}` : ''}`;
  if (f.value_numeric !== null && (f.value_text === null || /^[\d.,\s]+$/.test(f.value_text))) {
    return `${f.currency ? `${f.currency} ` : ''}${dec(f.value_numeric)}${f.unit ? ` ${f.unit}` : ''}`;
  }
  return f.value_text ?? f.value_state;
}

/** Keeps the first fact per field key (a duplicated header maps once). */
function dedupeFacts(facts: FactDraft[]): FactDraft[] {
  const seen = new Set<string>();
  return facts.filter((f) => (seen.has(f.fieldKey) ? false : (seen.add(f.fieldKey), true)));
}
