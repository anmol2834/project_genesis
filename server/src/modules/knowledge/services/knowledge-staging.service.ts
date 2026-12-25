/**
 * Import staging and review.
 *
 * parse job:  object bytes → inventory (regions, ordered cells / passages)
 *             → column proposals (approved templates first) → validation of
 *             EVERY row → review issues → needs_review | ready.
 * review:     every mutation is guarded by the import's revision
 *             (optimistic concurrency between reviewers) and revalidates.
 *
 * Nothing here publishes: publication rebuilds drafts from the staged data
 * and the reviewed decisions, inside its own transaction.
 */
import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import type { BusinessType } from '../../../infrastructure/database/schema/core.schema.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import { type KnowledgeCategorySlug, TABULAR_FORMATS, type SourceFormat, isCategory } from '../domain/categories.js';
import {
  type CatalogKind,
  type FieldType,
  type TargetField,
  fieldByKey,
  inferCatalogKindFromSignals,
  normalizeHeader,
  requiredFieldGroups,
  targetFieldsFor,
} from '../domain/field-schema.js';
import { type TemplateDecision, type ValueProfile, layoutFingerprint, proposeColumns, sourceFamily } from '../domain/mapping.js';
import { type TextEmbedder, autoMapColumns, disambiguateColumnsWithLlm } from '../domain/column-intelligence.js';
import { ColumnModelService } from './column-model.service.js';
import {
  type ColumnDecision,
  type EntityDraft,
  type PassageUnit,
  type RowIssue,
  type RowResult,
  type StagedRowUnit,
  buildDocumentEntities,
  buildRow,
  crossRowIssues,
} from '../domain/records.js';
import { type BillingBasis, type Currency, detectCurrencyIn, parseCurrencyCode } from '../domain/values.js';
import { inventoryDocument } from '../parsing/document.js';
import { inventorySpreadsheet } from '../parsing/spreadsheet.js';
import { type InventoryRegion, SourceParseError, type StagedCell, type StagedPassage } from '../parsing/types.js';
import { UnsafeArchiveError } from '../parsing/zip.js';
import { audit, jsonb, one, phaseTimer, q, redact, slices, type Tx } from '../knowledge.db.js';
import { type KnowledgeJob, PermanentJobError } from './knowledge-jobs.service.js';

/* ------------------------------------------------------------------ rows -- */

export interface ImportRow {
  id: string;
  workspace_id: string;
  source_id: string;
  source_version_id: string;
  category_slug: KnowledgeCategorySlug;
  business_type: BusinessType | null;
  status: 'queued' | 'processing' | 'needs_review' | 'ready' | 'publishing' | 'published' | 'failed' | 'superseded';
  stage: string;
  revision: number;
  publish_mode: 'incremental_merge' | 'full_replacement';
  publish_valid_only: boolean;
  source_currency: Currency | null;
  currency_confirmed: boolean;
  total_rows: number;
  total_passages: number;
  processing_pct: number;
  error_code: string | null;
  error_message: string | null;
  layout_fingerprint: string | null;
  source_family: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  format: SourceFormat | 'manual';
  object_key: string | null;
  sha256: string | null;
  original_file_name: string | null;
  display_name: string;
  source_deleted_at: string | null;
}

interface RegionRow {
  id: string;
  region_key: string;
  kind: string;
  sheet_name: string | null;
  ordinal: number;
  row_count: number;
  category_slug: KnowledgeCategorySlug;
  outcome: string;
  reason: string | null;
  meta: Record<string, unknown>;
}

interface ColumnRow {
  id: string;
  region_id: string;
  column_ordinal: number;
  column_letter: string;
  header_path: string[];
  header_display: string;
  outcome: ColumnDecision['outcome'];
  target_field: string | null;
  transform: Record<string, unknown> | null;
  attribute_key: string | null;
  attribute_type: FieldType | null;
  ignore_reason: string | null;
  unit: string | null;
  currency: Currency | null;
  basis: BillingBasis | null;
  proposal_origin: string | null;
  confident: boolean;
  question: string | null;
  value_profile: ValueProfile;
  decided_by: string | null;
}

interface IssueRow {
  id: string;
  issue_key: string;
  severity: 'blocking_error' | 'warning';
  code: string;
  title: string;
  description: string;
  column_id: string | null;
  row_count: number;
  locators: string[];
  resolved_at: string | null;
  resolution: string | null;
}

export interface ImportDrafts {
  entities: EntityDraft[];
  /** kind|key of rows a reviewer or validation excluded: never archived by replacement. */
  excludedKeys: Set<string>;
  rowResults: Array<RowResult & { regionId: string }>;
  passageUnitIds: string[];
  issues: Array<{ key: string; severity: 'blocking_error' | 'warning'; code: string; title: string; description: string; columnId: string | null; rowCount: number; locators: string[] }>;
}

const ISSUE_TITLES: Record<string, string> = {
  invalid_value: 'Values that could not be read',
  currency_unconfirmed: 'Currency is not stated',
  basis_unknown: 'Billing basis is missing',
  item_type_missing: 'Product or service not stated',
  missing_identity: 'Rows without a code or name',
  faq_incomplete: 'Questions without answers',
  formula_without_value: 'Formulas without saved results',
  duplicate_identity: 'Same code with different values',
  offer_conflict: 'Conflicting offers',
  conflicting_units: 'Mixed units in one column',
  mixed_currencies: 'Mixed currencies in one column',
  column_needs_confirmation: 'Confirm a column mapping',
  column_unresolved: 'Column not mapped yet',
  required_field_missing: 'A required field is not mapped',
  owned_by_other_source: 'Items maintained by another source',
  unreadable_region: 'Content that could not be read',
  attribute_kept: 'Columns kept as details',
  duplicate_auto_resolved: 'Duplicate codes resolved automatically',
  currency_assumed: 'Currency applied automatically',
  fields_created: 'New fields created from your columns',
  columns_auto_mapped: 'Columns mapped automatically',
};

const REVIEWABLE = new Set(['needs_review', 'ready']);

const attributeTypeToSpec = (type: FieldType | null): 'text' | 'decimal' | 'integer' | 'unit' | 'date' | 'boolean' => {
  switch (type) {
    case 'money':
    case 'percent':
      return 'decimal';
    case 'integer':
      return 'integer';
    case 'quantity':
    case 'duration':
      return 'unit';
    case 'date':
      return 'date';
    case 'boolean':
      return 'boolean';
    default:
      return 'text';
  }
};

const specToAttributeType = (spec: string): FieldType =>
  spec === 'decimal' ? 'quantity' : spec === 'integer' ? 'integer' : spec === 'unit' ? 'quantity' : spec === 'date' ? 'date' : spec === 'boolean' ? 'boolean' : 'text';

/** Option labels for the smallest useful question on a money / stock column. */
const BASIS_OPTIONS: Array<{ basis: BillingBasis; label: string }> = [
  { basis: 'hourly', label: 'per hour' },
  { basis: 'per_visit', label: 'per visit' },
  { basis: 'fixed_project', label: 'per project (fixed)' },
  { basis: 'per_unit', label: 'per piece / unit' },
];

@Injectable()
export class KnowledgeStagingService {
  private readonly logger = new Logger(KnowledgeStagingService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(ColumnModelService) private readonly columnModel: ColumnModelService,
    @Optional() @Inject(AiService) private readonly ai?: AiService,
  ) {}

  /** Columns are mapped automatically (model + rules): no manual mapping step. */
  get autoMap(): boolean {
    return this.config.get<boolean>('knowledge.autoMap', true);
  }

  private async mapColumns(
    columns: Parameters<typeof proposeColumns>[0],
    rows: Parameters<typeof proposeColumns>[1],
    proposals: ReturnType<typeof proposeColumns>,
    fields: ReturnType<typeof targetFieldsFor>,
    embedder: TextEmbedder | null,
    categorySlug?: string,
  ) {
    if (!this.autoMap) return proposals;
    let mapped = proposals;
    try {
      const fieldVectors = embedder ? await this.columnModel.fieldVectors(fields) : undefined;
      mapped = (await autoMapColumns(columns, rows, proposals, fields, embedder, fieldVectors, { categorySlug })).proposals;
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Model mapping failed; using rules');
      mapped = (await autoMapColumns(columns, rows, proposals, fields, null, undefined, { categorySlug })).proposals;
    }
    const uncertain = mapped
      .map((p, i) => ({ p, col: columns[i], idx: i }))
      .filter(({ p }) => !p.confident && p.outcome !== 'ignored' && !p.sensitive);
    if (uncertain.length > 0 && this.ai && this.ai.provider !== 'mock') {
      const llmDecisions = await disambiguateColumnsWithLlm(
        this.ai,
        uncertain.map(({ p, col }) => ({
          columnId: `col-${col.ordinal}`,
          header: col.headerPath.join(' / '),
          profile: p.profile,
          currentCandidate: p.targetField ?? p.attributeKey ?? null,
        })),
        fields,
      );
      for (const d of llmDecisions) {
        const entry = uncertain.find(({ col }) => `col-${col.ordinal}` === d.columnId);
        if (!entry) continue;
        const p = mapped[entry.idx];
        mapped[entry.idx] = {
          ...p,
          alternatives: d.alternatives.length ? d.alternatives : p.alternatives,
          question: d.suggestedQuestion || p.question,
        };
      }
    }
    return mapped;
  }

  /* ---------------------------------------------------------- loading -- */

  async loadImport(tx: Tx, workspaceId: string, importId: string, lock = false): Promise<ImportRow | null> {
    return one<ImportRow>(
      tx,
      sql`SELECT i.*, v.format, v.object_key, v.sha256, v.original_file_name, s.display_name, s.deleted_at AS source_deleted_at
          FROM knowledge_imports i
          JOIN knowledge_source_versions v ON v.workspace_id = i.workspace_id AND v.id = i.source_version_id
          JOIN knowledge_sources s ON s.workspace_id = i.workspace_id AND s.id = i.source_id
          WHERE i.workspace_id = ${workspaceId} AND i.id = ${importId}
          ${lock ? sql`FOR UPDATE OF i` : sql``}`,
    );
  }

  /* ------------------------------------------------------- parse job -- */

  async runParseJob(
    job: KnowledgeJob,
    options?: { onValidated?: (state: { drafts: ImportDrafts; revision: number }) => void },
  ): Promise<Record<string, unknown>> {
    const workspaceId = job.workspace_id;
    const importId = job.ref_id!;
    const started = Date.now();
    const timer = phaseTimer();
    const imp = await this.database.withTenant(workspaceId, async (tx) => {
      const row = await this.loadImport(tx, workspaceId, importId, true);
      if (!row) return null;
      if (row.status !== 'queued' && row.status !== 'processing') return row;
      await tx.execute(sql`UPDATE knowledge_imports SET status = 'processing', stage = CASE WHEN processing_pct < 10 THEN 'inventory' ELSE stage END,
                             processing_pct = GREATEST(processing_pct, 10), updated_at = now()
                           WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
      return row;
    });
    if (!imp) throw new PermanentJobError('import_missing', 'Import no longer exists');
    // Replay after commit: a staged import is never parsed twice.
    if (imp.status !== 'queued' && imp.status !== 'processing') return { skipped: imp.status };
    if (imp.source_deleted_at) {
      await this.fail(workspaceId, importId, 'source_deleted', 'The source was deleted before processing finished.');
      return { skipped: 'source_deleted' };
    }

    timer.mark('claimMs');
    const bytes = await this.storage.getObjectBuffer(imp.object_key!);
    timer.mark('readObjectMs');
    if (createHash('sha256').update(bytes).digest('hex') !== imp.sha256) {
      await this.fail(workspaceId, importId, 'checksum_mismatch', 'The stored file does not match its recorded checksum.');
      await this.discardOriginal(imp.object_key!);
      throw new PermanentJobError('checksum_mismatch', 'Stored object checksum mismatch');
    }

    let regions: InventoryRegion[];
    let passages = new Map<string, StagedPassage[]>();
    let warnings: string[] = [];
    try {
      if ((TABULAR_FORMATS as readonly string[]).includes(imp.format)) {
        const result = await inventorySpreadsheet(imp.format as 'csv' | 'xlsx' | 'xls', bytes, {
          maxRows: this.config.get<number>('knowledge.maxRowsPerFile', 50_000),
        });
        regions = result.regions;
        warnings = result.warnings;
      } else {
        const result = await inventoryDocument(imp.format as 'pdf' | 'docx' | 'doc' | 'md' | 'txt', bytes, {
          maxPages: this.config.get<number>('knowledge.maxDocumentPages', 400),
        });
        regions = result.regions;
        passages = result.passages;
        warnings = result.warnings;
      }
    } catch (error) {
      if (error instanceof SourceParseError || error instanceof UnsafeArchiveError) {
        const code = error instanceof SourceParseError ? error.code : 'unsafe_archive';
        await this.fail(workspaceId, importId, code, error.message);
        await this.discardOriginal(imp.object_key!);
        throw new PermanentJobError(code, error.message);
      }
      throw error;
    }

    timer.mark('inventoryMs');
    await this.database.withTenant(workspaceId, (tx) =>
      tx.execute(sql`UPDATE knowledge_imports SET stage = 'mapping', processing_pct = GREATEST(processing_pct, 40), updated_at = now()
                     WHERE workspace_id = ${workspaceId} AND id = ${importId} AND status = 'processing'`),
    );
    // The model loads (once) outside any transaction; embedding inside is milliseconds.
    const embedder = this.autoMap ? await this.columnModel.embedder() : null;
    timer.mark('modelMs');
    let validatedState: { drafts: ImportDrafts; revision: number } | null = null;
    try {
      await this.database.withTenant(workspaceId, async (tx) => {
        const current = await this.loadImport(tx, workspaceId, importId, true);
        if (!current || (current.status !== 'processing' && current.status !== 'queued')) return;
        await tx.execute(sql`UPDATE knowledge_imports SET stage = 'staging', processing_pct = GREATEST(processing_pct, 65), updated_at = now()
                             WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
        await this.stage(tx, current, regions, passages, warnings, embedder);
        timer.mark('stageMs');
        const { drafts } = await this.validateWithDrafts(tx, workspaceId, importId);
        validatedState = { drafts, revision: current.revision };
        timer.mark('validateMs');
      });
    } catch (error) {
      if (job.attempts >= job.max_attempts) {
        await this.fail(
          workspaceId,
          importId,
          'processing_failed',
          'We could not finish organizing this file. Please try uploading again.',
        ).catch(() => undefined);
      }
      throw error;
    }
    if (validatedState) options?.onValidated?.(validatedState);
    // Every cell and passage now lives in the database with its evidence; the
    // uploaded file has no further use, so it is not kept.
    await this.discardOriginal(imp.object_key!);
    return { regions: regions.length, rows: regions.reduce((n, r) => n + r.rows.length, 0), parseMs: Date.now() - started, phases: timer.result() };
  }

  /**
   * Deletes the uploaded file once it has been parsed (or can never be). A
   * transient failure keeps it so the retry can read it again. Deletion
   * failures are logged, never fatal: the data is already staged.
   */
  private async discardOriginal(objectKey: string) {
    try {
      await this.storage.deleteObject(objectKey);
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Could not delete parsed upload');
    }
  }

  private async fail(workspaceId: string, importId: string, code: string, message: string) {
    await this.database.withTenant(workspaceId, async (tx) => {
      const row = await one<{ source_version_id: string }>(
        tx,
        sql`UPDATE knowledge_imports SET status = 'failed', stage = 'failed', error_code = ${code}, error_message = ${message.slice(0, 500)}, updated_at = now()
            WHERE workspace_id = ${workspaceId} AND id = ${importId} AND status IN ('queued','processing') RETURNING source_version_id`,
      );
      if (row) {
        await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'failed' WHERE workspace_id = ${workspaceId} AND id = ${row.source_version_id}`);
      }
    });
  }

  /** Writes regions, ordered cells / passages and column proposals. Idempotent per import. */
  private async stage(tx: Tx, imp: ImportRow, regions: InventoryRegion[], passages: Map<string, StagedPassage[]>, warnings: string[], embedder: TextEmbedder | null = null) {
    const ws = imp.workspace_id;
    await tx.execute(sql`DELETE FROM knowledge_import_regions WHERE workspace_id = ${ws} AND import_id = ${imp.id}`);
    await tx.execute(sql`DELETE FROM knowledge_review_issues WHERE workspace_id = ${ws} AND import_id = ${imp.id}`);

    const family = sourceFamily(imp.original_file_name ?? imp.display_name);
    const fields = targetFieldsFor(imp.category_slug, imp.business_type);
    const templates = await q<{ layout_fingerprint: string; header_norm: string; column_ordinal: number; decision: TemplateDecision['decision']; value_profile: ValueProfile }>(
      tx,
      sql`SELECT layout_fingerprint, header_norm, column_ordinal, decision, value_profile FROM knowledge_mapping_templates
          WHERE workspace_id = ${ws} AND category_slug = ${imp.category_slug}
            AND (business_type IS NOT DISTINCT FROM ${imp.business_type})
          ORDER BY (source_family = ${family}) DESC, approved_at DESC LIMIT 2000`,
    );

    let totalRows = 0;
    let totalPassages = 0;
    let firstFingerprint: string | null = null;
    const detectedCurrencies = new Map<Currency, number>();

    for (const region of regions) {
      const inserted = await one<{ id: string }>(
        tx,
        sql`INSERT INTO knowledge_import_regions (workspace_id, import_id, region_key, kind, sheet_name, ordinal, header_rows, first_row, last_row, row_count, category_slug, outcome, reason, meta)
            VALUES (${ws}, ${imp.id}, ${region.key}, ${region.kind}, ${region.sheetName}, ${region.ordinal},
              ARRAY(SELECT (jsonb_array_elements_text(${JSON.stringify(region.headerRows)}::jsonb))::int), ${region.firstRow}, ${region.lastRow},
              ${region.kind === 'document_section' ? (passages.get(region.key)?.length ?? 0) : region.rows.length}, ${imp.category_slug},
              ${region.outcome}, ${region.reason}, ${jsonb({ ...region.meta, ...(warnings.length && region.ordinal === 0 ? { warnings } : {}) })})
            RETURNING id`,
      );
      const regionId = inserted!.id;

      // Ordered cells (never keyed by header) or passages.
      const units: Array<Record<string, unknown>> =
        region.kind === 'document_section' || region.kind === 'unreadable'
          ? (passages.get(region.key) ?? []).map((p) => ({
              region_id: regionId,
              unit_kind: 'passage',
              ordinal: p.ordinal,
              source_row: null,
              cells: null,
              text: p.text,
              heading_path: p.headingPath,
              page: p.page,
              paragraph: p.paragraph,
              locator: { ...p.locator, kind: p.kind },
            }))
          : region.rows.map((row, i) => ({
              region_id: regionId,
              unit_kind: 'row',
              ordinal: i + 1,
              source_row: row.sourceRow,
              cells: row.cells,
              text: null,
              heading_path: [],
              page: null,
              paragraph: null,
              locator: { hidden: row.hidden },
            }));
      if (region.kind === 'table') totalRows += units.length;
      else if (region.kind === 'document_section') totalPassages += units.length;
      for (const batch of slices(units, 1500)) {
        await tx.execute(sql`
          INSERT INTO knowledge_staged_units (workspace_id, import_id, region_id, unit_kind, ordinal, source_row, cells, text, heading_path, page, paragraph, locator, outcome)
          SELECT ${ws}, ${imp.id}, x.region_id, x.unit_kind, x.ordinal, x.source_row, x.cells, x.text,
                 ARRAY(SELECT jsonb_array_elements_text(x.heading_path)), x.page, x.paragraph, x.locator,
                 ${region.outcome === 'excluded' ? 'excluded' : 'pending'}
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS x(region_id uuid, unit_kind text, ordinal int, source_row int, cells jsonb, text text, heading_path jsonb, page int, paragraph int, locator jsonb)`);
      }
      if (region.outcome === 'excluded' && region.reason) {
        await tx.execute(sql`UPDATE knowledge_staged_units SET outcome_reason = ${region.reason} WHERE workspace_id = ${ws} AND region_id = ${regionId}`);
      }

      if (region.kind !== 'table' || region.columns.length === 0) continue;
      const fingerprint = layoutFingerprint(imp.category_slug, region.columns);
      firstFingerprint ??= fingerprint;
      // Exact approved layout first; otherwise approved decisions for the same header in this category.
      const exactLayout = templates.some((t) => t.layout_fingerprint === fingerprint);
      const usable: TemplateDecision[] = templates
        .filter((t) => !exactLayout || t.layout_fingerprint === fingerprint)
        .map((t) => ({ headerNorm: t.header_norm, columnOrdinal: t.column_ordinal, decision: t.decision, valueProfile: t.value_profile }));
      const visibleRows = region.rows.filter((r) => !r.hidden);
      const proposals = await this.mapColumns(
        region.columns,
        visibleRows,
        proposeColumns(region.columns, visibleRows, {
          categorySlug: imp.category_slug,
          fields,
          templates: usable,
          fingerprint,
          templateFingerprint: exactLayout ? fingerprint : null,
        }),
        fields,
        embedder,
        imp.category_slug,
      );
      // Only collect currency evidence from money/currency columns (never from
      // product names or descriptions where words like "Euro style" can appear).
      region.columns.forEach((col, i) => {
        const p = proposals[i];
        const field = fieldByKey(fields, p.targetField);
        const present = Math.max(1, p.profile.total - p.profile.blank - p.profile.unknown);
        const isMoneyLike =
          field?.type === 'money' ||
          field?.type === 'currency' ||
          p.attributeType === 'money' ||
          p.profile.withCurrency / present >= 0.25;
        if (!isMoneyLike) return;
        for (const c of p.profile.currencies) {
          detectedCurrencies.set(c as Currency, (detectedCurrencies.get(c as Currency) ?? 0) + 1);
        }
        const hint = detectCurrencyIn(col.headerPath.join(' '));
        if (hint) detectedCurrencies.set(hint, (detectedCurrencies.get(hint) ?? 0) + 5);
      });
      const columnRows = region.columns.map((col, i) => {
        const p = proposals[i];
        return {
          region_id: regionId,
          column_ordinal: col.ordinal,
          column_letter: col.letter,
          header_path: col.headerPath,
          header_display: col.display,
          outcome: p.outcome,
          target_field: p.targetField,
          transform: p.visibilityOverride ? { visibility: p.visibilityOverride } : null,
          attribute_key: p.attributeKey,
          attribute_type: p.attributeType,
          ignore_reason: p.ignoreReason,
          unit: p.unit,
          currency: p.currency,
          basis: p.basis,
          proposal_origin: p.origin,
          confident: p.confident,
          question: p.question,
          value_profile: p.profile,
        };
      });
      for (const batch of slices(columnRows, 500)) {
        await tx.execute(sql`
          INSERT INTO knowledge_import_columns (workspace_id, import_id, region_id, column_ordinal, column_letter, header_path, header_display, outcome,
            target_field, transform, attribute_key, attribute_type, ignore_reason, unit, currency, basis, proposal_origin, confident, question, value_profile)
          SELECT ${ws}, ${imp.id}, x.region_id, x.column_ordinal, x.column_letter, ARRAY(SELECT jsonb_array_elements_text(x.header_path)), x.header_display,
            x.outcome, x.target_field, x.transform, x.attribute_key, x.attribute_type, x.ignore_reason, x.unit, x.currency, x.basis, x.proposal_origin,
            x.confident, x.question, x.value_profile
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(region_id uuid, column_ordinal int, column_letter text, header_path jsonb,
            header_display text, outcome text, target_field text, transform jsonb, attribute_key text, attribute_type text, ignore_reason text,
            unit text, currency text, basis text, proposal_origin text, confident boolean, question text, value_profile jsonb)`);
      }
    }

    // The most-evidenced currency becomes the proposal; it still needs confirming
    // unless every money cell states its own currency.
    const proposedCurrency =
      [...detectedCurrencies.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? this.config.get<string>('knowledge.defaultCurrency', 'INR');
    // Auto mode: the most-evidenced currency (or the workspace default) is applied, and reported.
    await tx.execute(sql`UPDATE knowledge_imports SET stage = 'validate', processing_pct = 80, total_rows = ${totalRows}, total_passages = ${totalPassages},
                           layout_fingerprint = ${firstFingerprint}, source_family = ${family}, source_currency = COALESCE(source_currency, ${proposedCurrency}),
                           currency_confirmed = currency_confirmed OR ${this.autoMap},
                           updated_at = now()
                         WHERE workspace_id = ${ws} AND id = ${imp.id}`);
  }

  /* ------------------------------------------------------- validation -- */

  private async loadColumns(tx: Tx, workspaceId: string, importId: string): Promise<ColumnRow[]> {
    return q<ColumnRow>(
      tx,
      sql`SELECT id, region_id, column_ordinal, column_letter, header_path, header_display, outcome, target_field, transform, attribute_key,
                 attribute_type, ignore_reason, unit, currency, basis, proposal_origin, confident, question, value_profile, decided_by
          FROM knowledge_import_columns WHERE workspace_id = ${workspaceId} AND import_id = ${importId} ORDER BY region_id, column_ordinal`,
    );
  }

  private async loadRegions(tx: Tx, workspaceId: string, importId: string): Promise<RegionRow[]> {
    return q<RegionRow>(
      tx,
      sql`SELECT id, region_key, kind, sheet_name, ordinal, row_count, category_slug, outcome, reason, meta
          FROM knowledge_import_regions WHERE workspace_id = ${workspaceId} AND import_id = ${importId} ORDER BY ordinal`,
    );
  }

  /**
   * Builds entity drafts from staged data + current decisions, validating
   * every row. Used by validation (for issues) and by publication (for writes).
   */
  async buildDrafts(tx: Tx, imp: ImportRow): Promise<ImportDrafts> {
    const ws = imp.workspace_id;
    const regions = await this.loadRegions(tx, ws, imp.id);
    const columns = await this.loadColumns(tx, ws, imp.id);
    const out: ImportDrafts = { entities: [], excludedKeys: new Set(), rowResults: [], passageUnitIds: [], issues: [] };
    const issueMap = new Map<string, ImportDrafts['issues'][number]>();
    const addIssue = (key: string, severity: 'blocking_error' | 'warning', code: string, description: string, columnId: string | null, locator?: string) => {
      const existing = issueMap.get(key);
      if (existing) {
        existing.rowCount += 1;
        if (locator && existing.locators.length < 12) existing.locators.push(locator);
        return;
      }
      issueMap.set(key, { key, severity, code, title: ISSUE_TITLES[code] ?? code, description, columnId, rowCount: 1, locators: locator ? [locator] : [] });
    };

    for (const region of regions) {
      if (region.kind === 'unreadable') {
        addIssue(`unreadable:${region.region_key}`, 'warning', 'unreadable_region', region.reason ?? 'This part of the file could not be read and will not be published.', null, region.region_key);
        continue;
      }
      if (region.outcome === 'excluded' || !isCategory(region.category_slug)) continue;
      const category = region.category_slug;

      if (region.kind === 'document_section') {
        const passages = await q<{ id: string; ordinal: number; text: string; heading_path: string[]; page: number | null; paragraph: number | null; locator: Record<string, unknown> }>(
          tx,
          sql`SELECT id, ordinal, text, heading_path, page, paragraph, locator FROM knowledge_staged_units
              WHERE workspace_id = ${ws} AND region_id = ${region.id} AND unit_kind = 'passage' ORDER BY ordinal`,
        );
        const units: PassageUnit[] = passages.map((p) => ({
          id: p.id,
          regionKey: region.region_key,
          ordinal: p.ordinal,
          kind: (p.locator.kind as StagedPassage['kind']) ?? 'paragraph',
          text: p.text,
          headingPath: p.heading_path,
          page: p.page,
          paragraph: p.paragraph,
          locator: p.locator,
        }));
        const entities = buildDocumentEntities(category, units);
        out.entities.push(...entities);
        out.passageUnitIds.push(...passages.map((p) => p.id));
        continue;
      }
      if (region.kind !== 'table') continue;

      const regionColumns = columns.filter((c) => c.region_id === region.id);
      const decisions: ColumnDecision[] = regionColumns.map((c) => ({
        id: c.id,
        ordinal: c.column_ordinal,
        letter: c.column_letter,
        headerPath: c.header_path,
        outcome: c.outcome,
        targetField: c.target_field,
        attributeKey: c.attribute_key,
        attributeType: c.attribute_type,
        unit: c.unit,
        currency: c.currency,
        basis: c.basis,
        transform: c.transform,
        visibility: (c.transform as { visibility?: 'public' | 'buyer_facing' | 'internal_only' } | null)?.visibility ?? null,
      }));
      const fields = targetFieldsFor(category, imp.business_type);
      const regionKindOverride =
        typeof region.meta?.catalogKindOverride === 'string' &&
        (region.meta.catalogKindOverride === 'product' || region.meta.catalogKindOverride === 'service' || region.meta.catalogKindOverride === 'mixed')
          ? (region.meta.catalogKindOverride as CatalogKind | 'mixed')
          : null;
      const inferredKind =
        category === 'products-services'
          ? (regionKindOverride ??
              inferCatalogKindFromSignals({
                headers: regionColumns.map((c) => c.header_path.join(' ')),
                mappedTargets: regionColumns.map((c) => c.target_field),
                sampleCellValues: regionColumns.flatMap((c) => c.value_profile?.samples ?? []),
                sheetName: region.sheet_name,
                fileName: imp.original_file_name ?? imp.display_name,
                businessType: imp.business_type,
              }).kind)
          : null;

      // Column-level questions first: the smallest set of answers unblocks the most rows.
      for (const c of regionColumns) {
        const field = fieldByKey(fields, c.target_field);
        if (c.outcome === 'unresolved') {
          addIssue(`column:${c.id}`, 'blocking_error', 'column_unresolved', `Column ${c.column_letter} "${c.header_display}" needs a decision: map it, keep it as a detail, or skip it.`, c.id, `${c.column_letter}1`);
        } else if (c.outcome === 'mapped' && !c.confident && !c.decided_by) {
          addIssue(
            `column:${c.id}`,
            field?.critical ? 'blocking_error' : 'warning',
            'column_needs_confirmation',
            c.question ?? `Confirm that column ${c.column_letter} "${c.header_display}" is ${field?.label ?? c.target_field}.`,
            c.id,
            `${c.column_letter}1`,
          );
        } else if (c.outcome === 'attribute' && !c.confident && !c.decided_by) {
          addIssue(`attrs:${region.id}`, 'warning', 'attribute_kept', 'Some columns did not match a standard field and are kept as searchable details. Map them if they are standard fields.', c.id, `${c.column_letter}1`);
        }
      }
      if (this.autoMap) {
        const created = regionColumns.filter((c) => c.outcome === 'attribute');
        if (created.length) {
          addIssue(`fields:${region.id}`, 'warning', 'fields_created',
            `${created.map((c) => `"${c.header_display}"`).join(', ')} did not match a standard field, so ${created.length === 1 ? 'it was' : 'they were'} saved as new searchable field${created.length === 1 ? '' : 's'}.`, null);
        }
        const auto = regionColumns.filter((c) => c.outcome === 'mapped' && c.proposal_origin === 'model');
        if (auto.length) {
          addIssue(`automap:${region.id}`, 'warning', 'columns_auto_mapped',
            auto.map((c) => `"${c.header_display}" → ${fieldByKey(fields, c.target_field)?.label ?? c.target_field}`).join('; '), null);
        }
        const hasCurrencyColumn = regionColumns.some((c) => c.outcome === 'mapped' && c.target_field === 'price.currency');
        const moneyFields = hasCurrencyColumn
          ? []
          : regionColumns.filter((c) => {
              const type = c.outcome === 'mapped' ? fieldByKey(fields, c.target_field)?.type : c.outcome === 'attribute' ? c.attribute_type : null;
              return type === 'money' && !c.currency && !(c.value_profile?.currencies?.length);
            });
        if (moneyFields.length && imp.source_currency) {
          addIssue('currency_assumed', 'warning', 'currency_assumed',
            `No amount in ${moneyFields.map((c) => `"${c.header_display}"`).join(', ')} states a currency, so ${imp.source_currency} was applied.`, null);
        }
      }
      for (const group of requiredFieldGroups(category, imp.business_type, inferredKind)) {
        if (!group.some((key) => regionColumns.some((c) => c.target_field === key && c.outcome === 'mapped'))) {
          const labels = group.map((key) => fieldByKey(fields, key)?.label ?? key).join(' or ');
          addIssue(`required:${region.id}:${group.join('|')}`, 'blocking_error', 'required_field_missing', `Map a column to ${labels}${region.sheet_name ? ` on sheet "${region.sheet_name}"` : ''}.`, null);
        }
      }

      const units = await q<{ id: string; source_row: number; cells: StagedCell[]; locator: { hidden?: boolean }; outcome: string; outcome_reason: string | null }>(
        tx,
        sql`SELECT id, source_row, cells, locator, outcome, outcome_reason FROM knowledge_staged_units
            WHERE workspace_id = ${ws} AND region_id = ${region.id} AND unit_kind = 'row' ORDER BY ordinal`,
      );
      const ctx = {
        categorySlug: category,
        businessType: imp.business_type,
        inferredSheetKind: inferredKind,
        fields,
        columns: decisions,
        importCurrency: imp.source_currency,
        currencyConfirmed: imp.currency_confirmed,
      };
      const results: Array<RowResult & { regionId: string }> = [];
      for (const u of units) {
        const unit: StagedRowUnit = { id: u.id, regionKey: region.region_key, sheetName: region.sheet_name, sourceRow: u.source_row, hidden: Boolean(u.locator?.hidden), cells: u.cells };
        const result = { ...buildRow(unit, ctx), regionId: region.id };
        // A reviewer's exclusion survives revalidation; the row stays visible as excluded.
        if (u.outcome === 'excluded' && u.outcome_reason?.startsWith('reviewer:')) {
          if (result.entity) out.excludedKeys.add(`${result.entity.kind}|${result.entity.key}`);
          result.outcome = 'excluded';
          result.reason = u.outcome_reason;
          result.entity = null;
          result.issues = [];
        }
        results.push(result);
      }
      for (const issue of crossRowIssues(results, ctx, { resolveDuplicates: this.autoMap })) {
        const col = issue.columnOrdinal ? regionColumns.find((c) => c.column_ordinal === issue.columnOrdinal) : undefined;
        issueMap.set(`${issue.code}:${region.id}:${issue.key}`, {
          key: `${issue.code}:${region.id}:${issue.key}`,
          severity: issue.severity,
          code: issue.code,
          title: ISSUE_TITLES[issue.code] ?? issue.code,
          description: issue.message,
          columnId: col?.id ?? null,
          rowCount: issue.rows.length,
          locators: issue.rows.slice(0, 12).map((r) => `${region.sheet_name ? `${region.sheet_name}!` : ''}row ${r}`),
        });
      }
      for (const r of results) {
        for (const issue of r.issues) {
          const col = issue.columnOrdinal ? regionColumns.find((c) => c.column_ordinal === issue.columnOrdinal) : undefined;
          addIssue(`${issue.code}:${region.id}:${col?.id ?? 'row'}`, issue.severity, issue.code, describeRowIssue(issue), col?.id ?? null, issue.cellAddress ?? `row ${r.sourceRow}`);
        }
        if (r.outcome === 'needs_review' && r.entity) out.excludedKeys.add(`${r.entity.kind}|${r.entity.key}`);
        if (r.entity && r.outcome === 'accepted') out.entities.push(r.entity);
      }
      out.rowResults.push(...results);
    }

    // Prevent multi-sheet duplicate (kind, key) entities from hitting ON CONFLICT twice
    // or silently overwriting conflicting values across sheets in the same workbook.
    if (out.entities.length > 1) {
      const entitySig = (e: EntityDraft) =>
        JSON.stringify({
          title: e.title,
          summary: e.summary,
          catalogKind: e.catalogKind,
          facts: e.facts
            .map((f) => [f.fieldKey, f.value.state, f.value.numeric, f.value.rangeMin, f.value.rangeMax, f.value.text, f.value.unit, f.value.currency, f.value.basis, f.value.qualifier])
            .sort(),
          observations: e.observations
            .map((o) => [o.kind, o.state, o.amount, o.currency, o.quantity, o.unit, o.basis, o.priceListScope, o.location])
            .sort(),
        });
      const byEntityKey = new Map<string, EntityDraft[]>();
      for (const e of out.entities) {
        const k = `${e.kind}|${e.key}`;
        byEntityKey.set(k, [...(byEntityKey.get(k) ?? []), e]);
      }
      const dedupedEntities: EntityDraft[] = [];
      for (const [k, group] of byEntityKey) {
        if (group.length === 1) {
          dedupedEntities.push(group[0]);
          continue;
        }
        const sigs = new Set(group.map(entitySig));
        const unitSet = new Set(group.flatMap((g) => g.unitIds));
        if (sigs.size > 1) {
          issueMap.set(`cross_sheet_dup:${k}`, {
            key: `cross_sheet_dup:${k}`,
            severity: 'blocking_error',
            code: imp.category_slug === 'coupons-offers' ? 'offer_conflict' : 'duplicate_identity',
            title: ISSUE_TITLES.duplicate_identity,
            description: `"${group[0].title}" appears across multiple sheets or sections with conflicting values.`,
            columnId: null,
            rowCount: group.length,
            locators: group.slice(0, 12).map((g) => `${g.primaryEvidence.sheetName ?? 'Sheet'}!row ${g.primaryEvidence.rowOrdinal ?? '?'}`),
          });
          out.excludedKeys.add(k);
          for (const rr of out.rowResults) {
            if (unitSet.has(rr.unitId)) {
              rr.outcome = 'needs_review';
              rr.reason = 'Conflicting duplicate across sheets or regions';
            }
          }
        } else {
          dedupedEntities.push(group[0]);
          const dropUnitIds = new Set(group.slice(1).flatMap((g) => g.unitIds));
          for (const rr of out.rowResults) {
            if (dropUnitIds.has(rr.unitId)) {
              rr.outcome = 'excluded';
              rr.reason = `Exact duplicate across sheets (kept ${group[0].primaryEvidence.sheetName ?? 'primary'})`;
              rr.entity = null;
            }
          }
          if (this.autoMap) {
            issueMap.set(`cross_sheet_dupauto:${k}`, {
              key: `cross_sheet_dupauto:${k}`,
              severity: 'warning',
              code: 'duplicate_auto_resolved',
              title: ISSUE_TITLES.duplicate_auto_resolved,
              description: `"${group[0].title}" appeared identically across ${group.length} sheets/sections; kept single copy.`,
              columnId: null,
              rowCount: group.length,
              locators: group.slice(0, 12).map((g) => g.primaryEvidence.sheetName ?? 'Sheet'),
            });
          }
        }
      }
      out.entities = dedupedEntities;
    }

    // Items another source maintains are never overwritten by this one.
    const candidates = [...out.entities, ...out.rowResults.filter((r) => r.outcome === 'needs_review' && r.entity).map((r) => r.entity!)];
    if (candidates.length) {
      const keys = candidates.map((e) => ({ kind: e.kind, key: e.key }));
      const owned = await q<{ entity_kind: string; entity_key: string; display_name: string }>(
        tx,
        sql`SELECT e.entity_kind, e.entity_key, s.display_name FROM knowledge_entities e
            JOIN jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k(kind text, key text) ON e.entity_kind = k.kind AND e.entity_key = k.key
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws} AND e.status = 'active' AND e.owner_source_id <> ${imp.source_id} AND s.deleted_at IS NULL
              AND e.entity_kind <> 'product_family'`,
      );
      if (owned.length) {
        const allOwnedElsewhere = owned.length >= candidates.length;
        issueMap.set('owned_by_other_source', {
          key: 'owned_by_other_source',
          severity: allOwnedElsewhere ? 'blocking_error' : 'warning',
          code: 'owned_by_other_source',
          title: allOwnedElsewhere ? 'Items already exist in another file' : ISSUE_TITLES.owned_by_other_source,
          description: allOwnedElsewhere
            ? `All ${owned.length} item(s) are already managed by "${owned[0].display_name}". Upload an updated version of "${owned[0].display_name}" instead.`
            : `${owned.length} item(s) are maintained by another source (e.g. "${owned[0].display_name}") and will be skipped. Update them in that source.`,
          columnId: null,
          rowCount: owned.length,
          locators: owned.slice(0, 12).map((o) => o.entity_key),
        });
      }
    }
    out.issues = [...issueMap.values()];
    return out;
  }

  /** Revalidates every row and rewrites issues + row outcomes; returns the new status. */
  async validate(tx: Tx, workspaceId: string, importId: string): Promise<'needs_review' | 'ready'> {
    const { status } = await this.validateWithDrafts(tx, workspaceId, importId);
    return status;
  }

  /** Revalidates and also returns the computed ImportDrafts so immediate auto-publish avoids re-reading staged units. */
  async validateWithDrafts(tx: Tx, workspaceId: string, importId: string): Promise<{ status: 'needs_review' | 'ready'; drafts: ImportDrafts }> {
    const imp = await this.loadImport(tx, workspaceId, importId);
    if (!imp) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
    const drafts = await this.buildDrafts(tx, imp);

    const previous = await q<{ issue_key: string; resolved_at: string | null; resolved_by: string | null; resolution: string | null }>(
      tx,
      sql`SELECT issue_key, resolved_at, resolved_by, resolution FROM knowledge_review_issues WHERE workspace_id = ${workspaceId} AND import_id = ${importId}`,
    );
    const prevByKey = new Map(previous.map((p) => [p.issue_key, p]));
    await tx.execute(sql`DELETE FROM knowledge_review_issues WHERE workspace_id = ${workspaceId} AND import_id = ${importId}`);
    const issueRows = drafts.issues.map((i) => {
      const prev = prevByKey.get(i.key);
      // Acknowledged warnings stay acknowledged; blocking issues re-open if they still exist.
      const keepResolved = prev?.resolved_at && i.severity === 'warning';
      return {
        issue_key: i.key,
        severity: i.severity,
        code: i.code,
        title: i.title,
        description: i.description,
        column_id: i.columnId,
        row_count: i.rowCount,
        locators: i.locators,
        resolved_at: keepResolved ? prev!.resolved_at : null,
        resolved_by: keepResolved ? prev!.resolved_by : null,
        resolution: keepResolved ? prev!.resolution : null,
      };
    });
    for (const batch of slices(issueRows, 500)) {
      await tx.execute(sql`
        INSERT INTO knowledge_review_issues (workspace_id, import_id, issue_key, severity, code, title, description, column_id, row_count, locators, resolved_at, resolved_by, resolution)
        SELECT ${workspaceId}, ${importId}, x.issue_key, x.severity, x.code, x.title, x.description, x.column_id, x.row_count, x.locators, x.resolved_at, x.resolved_by, x.resolution
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(issue_key text, severity text, code text, title text, description text,
          column_id uuid, row_count int, locators jsonb, resolved_at timestamptz, resolved_by uuid, resolution text)`);
    }
    const outcomes = drafts.rowResults.map((r) => ({ id: r.unitId, outcome: r.outcome, reason: r.reason, key: r.entity ? `${r.entity.kind}|${r.entity.key}` : null }));
    for (const batch of slices(outcomes, 5000)) {
      await tx.execute(sql`
        UPDATE knowledge_staged_units u SET outcome = x.outcome, outcome_reason = x.reason, record_key = x.key
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(id uuid, outcome text, reason text, key text)
        WHERE u.workspace_id = ${workspaceId} AND u.id = x.id`);
    }
    const blocking = issueRows.some((i) => i.severity === 'blocking_error' && !i.resolved_at);
    const status = blocking ? 'needs_review' : 'ready';
    await tx.execute(sql`UPDATE knowledge_imports SET status = ${status}, stage = 'review', processing_pct = 100, updated_at = now()
                         WHERE workspace_id = ${workspaceId} AND id = ${importId} AND status IN ('processing','queued','needs_review','ready')`);
    await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'needs_review'
                         WHERE workspace_id = ${workspaceId} AND id = ${imp.source_version_id} AND status IN ('processing','uploaded','needs_review')`);
    return { status, drafts };
  }

  /* ----------------------------------------------------------- review -- */

  /**
   * Guards a review change with the expected revision. Two reviewers editing
   * the same draft: the second one gets 409 with the current revision.
   */
  private async bumpRevision(tx: Tx, workspaceId: string, importId: string, expectedRevision: number): Promise<ImportRow> {
    const bumped = await one<{ id: string }>(
      tx,
      sql`UPDATE knowledge_imports SET revision = revision + 1, updated_at = now()
          WHERE workspace_id = ${workspaceId} AND id = ${importId} AND revision = ${expectedRevision} AND status IN ('needs_review','ready')
          RETURNING id`,
    );
    const current = await this.loadImport(tx, workspaceId, importId, true);
    if (!current) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
    if (!bumped) {
      if (!REVIEWABLE.has(current.status)) throw apiError(HttpStatus.CONFLICT, 'import_not_reviewable', `This import is ${current.status} and can no longer be changed.`);
      throw apiError(HttpStatus.CONFLICT, 'version_conflict', `Someone else changed this review (now revision ${current.revision}). Reload to see their changes.`);
    }
    return current;
  }

  async updateColumn(
    workspaceId: string,
    userId: string,
    importId: string,
    columnId: string,
    input: {
      expectedRevision: number;
      targetField: string | null;
      skipReason?: string | null;
      customFieldSpec?: { enabled: boolean; fieldKey: string; dataType: string; unit: string };
      reservationsDeducted?: boolean | null;
    },
  ) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const imp = await this.bumpRevision(tx, workspaceId, importId, input.expectedRevision);
        const column = await one<ColumnRow & { category_slug: KnowledgeCategorySlug }>(
          tx,
          sql`SELECT c.*, r.category_slug FROM knowledge_import_columns c
              JOIN knowledge_import_regions r ON r.workspace_id = c.workspace_id AND r.id = c.region_id
              WHERE c.workspace_id = ${workspaceId} AND c.import_id = ${importId} AND c.id = ${columnId}`,
        );
        if (!column) throw apiError(HttpStatus.NOT_FOUND, 'column_not_found', 'Column not found.');
        const fields = targetFieldsFor(column.category_slug, imp.business_type);

        let outcome: ColumnDecision['outcome'];
        let target: string | null = null;
        let basis: BillingBasis | null = column.basis;
        let attributeKey: string | null = null;
        let attributeType: FieldType | null = null;
        let ignoreReason: string | null = null;
        let unit = column.unit;
        let transform: Record<string, unknown> | null = column.transform;

        if (input.customFieldSpec?.enabled) {
          const key = normalizeHeader(input.customFieldSpec.fieldKey).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
          if (!key) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'invalid_field_key', 'Give the detail a name.');
          outcome = 'attribute';
          attributeKey = `attr.${key}`.slice(0, 60);
          attributeType = specToAttributeType(input.customFieldSpec.dataType);
          unit = input.customFieldSpec.unit?.trim() || null;
        } else if (input.targetField) {
          // "field@basis" answers the billing-basis question in one click.
          const [fieldKey, basisAnswer] = input.targetField.split('@');
          const field = fieldByKey(fields, fieldKey);
          if (!field) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'unknown_field', 'That field does not exist for this category.');
          const clash = await one<{ column_letter: string }>(
            tx,
            sql`SELECT column_letter FROM knowledge_import_columns
                WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND region_id = ${column.region_id}
                  AND target_field = ${field.key} AND outcome = 'mapped' AND id <> ${columnId}`,
          );
          if (clash) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'target_in_use', `Column ${clash.column_letter} is already mapped to ${field.label}. Change that column first.`);
          outcome = 'mapped';
          target = field.key;
          if (basisAnswer && BASIS_OPTIONS.some((b) => b.basis === basisAnswer)) basis = basisAnswer as BillingBasis;
          if (field.key === 'stock.on_hand' && input.reservationsDeducted !== undefined) {
            transform = { ...(transform ?? {}), reservationsDeducted: input.reservationsDeducted };
          }
          if (field.key === 'stock.available') transform = { ...(transform ?? {}), reservationsDeducted: true };
        } else {
          outcome = 'ignored';
          ignoreReason = input.skipReason?.trim() || 'Skipped by reviewer';
        }

        await tx.execute(sql`
          UPDATE knowledge_import_columns SET outcome = ${outcome}, target_field = ${target}, attribute_key = ${attributeKey}, attribute_type = ${attributeType},
            ignore_reason = ${ignoreReason}, basis = ${basis}, unit = ${unit}, transform = ${transform ? jsonb(transform) : null},
            proposal_origin = 'reviewer', confident = true, question = NULL, decided_by = ${userId}, decided_at = now()
          WHERE workspace_id = ${workspaceId} AND id = ${columnId}`);
        await this.validate(tx, workspaceId, importId);
        await audit(tx, { workspaceId, userId, action: 'knowledge.mapping.changed', targetType: 'knowledge_import', targetId: importId, metadata: { columnId, outcome, target } });
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  async setCurrency(workspaceId: string, userId: string, importId: string, expectedRevision: number, currencyInput: string) {
    const currency = parseCurrencyCode(currencyInput);
    if (!currency) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'unknown_currency', 'Unknown currency.');
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const imp = await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        // Money columns whose header names another currency must be looked at again.
        if (imp.source_currency && imp.source_currency !== currency) {
          await tx.execute(sql`
            UPDATE knowledge_import_columns SET confident = false, decided_by = NULL,
              question = 'The file currency changed. Confirm this amount column is in ' || ${currency} || '.'
            WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND outcome = 'mapped'
              AND currency IS NOT NULL AND currency <> ${currency}`);
        }
        await tx.execute(sql`UPDATE knowledge_imports SET source_currency = ${currency}, currency_confirmed = true WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
        await this.validate(tx, workspaceId, importId);
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  async setRegionCategory(workspaceId: string, userId: string, importId: string, regionId: string, expectedRevision: number, categorySlug: KnowledgeCategorySlug) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const imp = await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        if (!(TABULAR_FORMATS as readonly string[]).includes(imp.format) && categorySlug !== imp.category_slug) {
          throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'category_not_allowed', 'Document sections stay in the category of their file.');
        }
        const region = await one<{ id: string }>(
          tx,
          sql`UPDATE knowledge_import_regions SET category_slug = ${categorySlug}
              WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND id = ${regionId} RETURNING id`,
        );
        if (!region) throw apiError(HttpStatus.NOT_FOUND, 'sheet_not_found', 'Sheet not found.');
        // Re-propose this region's columns.
        await this.remapRegion(tx, workspaceId, regionId, categorySlug, imp.business_type, this.autoMap ? await this.columnModel.embedder() : null, false);
        await this.validate(tx, workspaceId, importId);
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  /** Sheet-level confirmation override (§4B / §10): confirm whether a sheet is product, service, or mixed. */
  async setSheetCatalogKind(
    workspaceId: string,
    userId: string,
    importId: string,
    regionId: string,
    expectedRevision: number,
    catalogKind: 'product' | 'service' | 'mixed',
  ) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        const updated = await one<{ id: string }>(
          tx,
          sql`UPDATE knowledge_import_regions
              SET meta = COALESCE(meta, '{}'::jsonb) || ${jsonb({ catalogKindOverride: catalogKind })}
              WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND id = ${regionId}
              RETURNING id`,
        );
        if (!updated) throw apiError(HttpStatus.NOT_FOUND, 'sheet_not_found', 'Sheet not found.');
        await this.validate(tx, workspaceId, importId);
        await audit(tx, { workspaceId, userId, action: 'knowledge.sheet_kind.set', targetType: 'knowledge_import', targetId: importId, metadata: { regionId, catalogKind } });
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  /** Reviewer inclusion/exclusion override on a detected region (§5 Stage 2). */
  async setRegionOutcome(
    workspaceId: string,
    userId: string,
    importId: string,
    regionId: string,
    expectedRevision: number,
    outcome: 'awaiting_review' | 'excluded',
    reason?: string,
  ) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        const note = outcome === 'excluded' ? (reason?.trim() || 'Excluded by reviewer') : null;
        const updated = await one<{ id: string }>(
          tx,
          sql`UPDATE knowledge_import_regions SET outcome = ${outcome}, reason = ${note}
              WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND id = ${regionId}
              RETURNING id`,
        );
        if (!updated) throw apiError(HttpStatus.NOT_FOUND, 'sheet_not_found', 'Region not found.');
        await tx.execute(
          sql`UPDATE knowledge_staged_units
              SET outcome = ${outcome === 'excluded' ? 'excluded' : 'pending'},
                  outcome_reason = ${outcome === 'excluded' ? `reviewer:${note}` : null}
              WHERE workspace_id = ${workspaceId} AND region_id = ${regionId}`,
        );
        await this.validate(tx, workspaceId, importId);
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  /** Re-proposes a region's columns from its staged rows (the original file is gone by now). */
  private async remapRegion(
    tx: Tx,
    workspaceId: string,
    regionId: string,
    categorySlug: KnowledgeCategorySlug,
    businessType: ImportRow['business_type'],
    embedder: TextEmbedder | null,
    keepReviewerDecisions: boolean,
  ): Promise<number> {
    const fields = targetFieldsFor(categorySlug, businessType);
    const cols = await q<{ id: string; column_ordinal: number; column_letter: string; header_path: string[]; header_display: string; decided_by: string | null }>(
      tx,
      sql`SELECT id, column_ordinal, column_letter, header_path, header_display, decided_by FROM knowledge_import_columns
          WHERE workspace_id = ${workspaceId} AND region_id = ${regionId} ORDER BY column_ordinal`,
    );
    if (!cols.length) return 0;
    const rows = await q<{ source_row: number; cells: StagedCell[]; locator: { hidden?: boolean } }>(
      tx,
      sql`SELECT source_row, cells, locator FROM knowledge_staged_units WHERE workspace_id = ${workspaceId} AND region_id = ${regionId} AND unit_kind = 'row' ORDER BY ordinal LIMIT 5000`,
    );
    const regionColumns = cols.map((c) => ({ ordinal: c.column_ordinal, letter: c.column_letter, headerPath: c.header_path, display: c.header_display }));
    const stagedRows = rows.map((r) => ({ sourceRow: r.source_row, hidden: Boolean(r.locator?.hidden), cells: r.cells })).filter((r) => !r.hidden);
    const proposals = await this.mapColumns(
      regionColumns,
      stagedRows,
      proposeColumns(regionColumns, stagedRows, {
        categorySlug,
        fields,
        templates: [],
        fingerprint: layoutFingerprint(categorySlug, regionColumns),
        templateFingerprint: null,
      }),
      fields,
      embedder,
    );
    let changed = 0;
    for (const [i, c] of cols.entries()) {
      if (keepReviewerDecisions && c.decided_by) continue;
      const p = proposals[i];
      changed += 1;
      await tx.execute(sql`
        UPDATE knowledge_import_columns SET outcome = ${p.outcome}, target_field = ${p.targetField}, attribute_key = ${p.attributeKey},
          attribute_type = ${p.attributeType}, ignore_reason = ${p.ignoreReason}, unit = ${p.unit}, currency = ${p.currency}, basis = ${p.basis},
          proposal_origin = ${p.origin}, confident = ${p.confident}, question = ${p.question}, transform = NULL, decided_by = NULL, decided_at = NULL
        WHERE workspace_id = ${workspaceId} AND id = ${c.id}`);
    }
    return changed;
  }

  /**
   * Brings an import that is still in review up to automatic mapping: imports
   * staged before auto-mapping existed, or while the model was unavailable.
   * Reviewer decisions are kept; everything else is re-decided and re-validated.
   */
  async reapplyAutoMapping(workspaceId: string, importId: string): Promise<boolean> {
    if (!this.autoMap) return false;
    const embedder = await this.columnModel.embedder();
    return this.database.withTenant(workspaceId, async (tx) => {
      const imp = await this.loadImport(tx, workspaceId, importId, true);
      if (!imp || (imp.status !== 'needs_review' && imp.status !== 'ready') || imp.format === 'manual') return false;
      const regions = await q<{ id: string; category_slug: KnowledgeCategorySlug }>(
        tx,
        sql`SELECT id, category_slug FROM knowledge_import_regions WHERE workspace_id = ${workspaceId} AND import_id = ${importId} ORDER BY ordinal`,
      );
      for (const region of regions) {
        await this.remapRegion(tx, workspaceId, region.id, region.category_slug, imp.business_type, embedder, true);
      }
      await tx.execute(sql`UPDATE knowledge_imports SET currency_confirmed = true, revision = revision + 1, updated_at = now()
                           WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
      await this.validate(tx, workspaceId, importId);
      return true;
    });
  }

  async setPublishMode(workspaceId: string, userId: string, importId: string, expectedRevision: number, mode: 'incremental_merge' | 'full_replacement') {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        await tx.execute(sql`UPDATE knowledge_imports SET publish_mode = ${mode} WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  /**
   * Resolving an issue is an explicit decision, never a silent default:
   * - column questions → the reviewer confirms the proposed mapping;
   * - currency → the reviewer confirms the file currency;
   * - row-level blocking issues → the affected rows are EXCLUDED (they stay
   *   visible as excluded and are never archived by a replacement);
   * - warnings → acknowledged.
   */
  async resolveIssue(workspaceId: string, userId: string, importId: string, issueId: string, expectedRevision: number) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        await this.bumpRevision(tx, workspaceId, importId, expectedRevision);
        const issue = await one<IssueRow & { region_id: string | null }>(
          tx,
          sql`SELECT i.* FROM knowledge_review_issues i WHERE i.workspace_id = ${workspaceId} AND i.import_id = ${importId} AND i.id = ${issueId}`,
        );
        if (!issue) throw apiError(HttpStatus.NOT_FOUND, 'issue_not_found', 'Issue not found.');
        let resolution = 'acknowledged';
        if (issue.code === 'column_needs_confirmation' || issue.code === 'attribute_kept') {
          await tx.execute(sql`UPDATE knowledge_import_columns SET confident = true, question = NULL, decided_by = ${userId}, decided_at = now(), proposal_origin = 'reviewer'
                               WHERE workspace_id = ${workspaceId} AND import_id = ${importId}
                                 AND (id = ${issue.column_id} OR (${issue.code} = 'attribute_kept' AND outcome = 'attribute'))`);
          resolution = 'confirmed_mapping';
        } else if (issue.code === 'currency_unconfirmed') {
          await tx.execute(sql`UPDATE knowledge_imports SET currency_confirmed = true WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
          resolution = 'confirmed_currency';
        } else if (issue.code === 'column_unresolved' || issue.code === 'required_field_missing') {
          throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'decision_required', 'Map, keep or skip the column to resolve this.');
        } else if (issue.severity === 'blocking_error') {
          // Records the rows this issue actually excluded, not every row still in review.
          const excluded = await this.excludeRowsForIssue(tx, workspaceId, importId, issue);
          resolution = `excluded_rows:${excluded}`;
        }
        await tx.execute(sql`UPDATE knowledge_review_issues SET resolved_at = now(), resolved_by = ${userId}, resolution = ${resolution}
                             WHERE workspace_id = ${workspaceId} AND id = ${issueId}`);
        await this.validate(tx, workspaceId, importId);
        await audit(tx, { workspaceId, userId, action: 'knowledge.issue.resolved', targetType: 'knowledge_import', targetId: importId, metadata: { code: issue.code, resolution } });
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  /** Marks the rows behind one blocking issue as excluded by the reviewer. */
  private async excludeRowsForIssue(tx: Tx, workspaceId: string, importId: string, issue: IssueRow): Promise<number> {
    const imp = (await this.loadImport(tx, workspaceId, importId))!;
    const drafts = await this.buildDrafts(tx, imp);
    const ids = drafts.rowResults
      .filter((r) => r.outcome === 'needs_review' && (r.issues.some((i) => i.code === issue.code) || issue.code === 'duplicate_identity' || issue.code === 'offer_conflict'))
      .filter((r) => issue.code !== 'duplicate_identity' && issue.code !== 'offer_conflict' ? true : r.reason === 'Conflicting duplicate of another row')
      .map((r) => r.unitId);
    for (const batch of slices(ids, 1000)) {
      await tx.execute(sql`UPDATE knowledge_staged_units SET outcome = 'excluded', outcome_reason = ${`reviewer:excluded:${issue.code}`}
                           WHERE workspace_id = ${workspaceId} AND id = ANY(ARRAY(SELECT (jsonb_array_elements_text(${JSON.stringify(batch)}::jsonb))::uuid))`);
    }
    return ids.length;
  }

  /* ------------------------------------------------------------- view -- */

  async getView(workspaceId: string, userId: string, importId: string) {
    return this.database.withTenant(workspaceId, (tx) => this.view(tx, workspaceId, importId), { userId });
  }

  /** The review-screen shape the existing client renders (ImportRunDetail). */
  async view(tx: Tx, workspaceId: string, importId: string) {
    // Single MVCC snapshot query across import, parse job, publication generation and index job
    // so READ COMMITTED can never tear between pre-commit import status and post-commit job completion.
    const imp = await one<
      ImportRow & {
        gen_expected_chunks: number | null;
        gen_embedded_chunks: number | null;
        gen_status: string | null;
        gen_last_error: string | null;
        parse_job_status: string | null;
        parse_job_last_error: string | null;
        index_job_status: string | null;
        index_job_last_error: string | null;
      }
    >(
      tx,
      sql`SELECT i.*, v.format, v.object_key, v.sha256, v.original_file_name, s.display_name, s.deleted_at AS source_deleted_at,
                 g.expected_chunks AS gen_expected_chunks, g.embedded_chunks AS gen_embedded_chunks, g.status AS gen_status, g.last_error AS gen_last_error,
                 pj.status AS parse_job_status, pj.last_error AS parse_job_last_error,
                 ij.status AS index_job_status, ij.last_error AS index_job_last_error
          FROM knowledge_imports i
          JOIN knowledge_source_versions v ON v.workspace_id = i.workspace_id AND v.id = i.source_version_id
          JOIN knowledge_sources s ON s.workspace_id = i.workspace_id AND s.id = i.source_id
          LEFT JOIN LATERAL (
            SELECT g.expected_chunks, g.embedded_chunks, g.status, g.last_error
            FROM knowledge_publications p
            JOIN knowledge_index_generations g ON g.workspace_id = p.workspace_id AND g.source_id = p.source_id AND g.generation = p.generation
            WHERE p.workspace_id = i.workspace_id AND p.import_id = i.id
            ORDER BY g.created_at DESC LIMIT 1
          ) g ON true
          LEFT JOIN LATERAL (
            SELECT j.status, j.last_error
            FROM knowledge_jobs j
            WHERE j.workspace_id = i.workspace_id AND j.kind = 'parse_import' AND j.ref_id = i.id
            ORDER BY j.created_at DESC LIMIT 1
          ) pj ON true
          LEFT JOIN LATERAL (
            SELECT j.status, j.last_error
            FROM knowledge_jobs j
            WHERE j.workspace_id = i.workspace_id AND j.kind = 'index_generation' AND j.ref_id = i.source_id
            ORDER BY j.created_at DESC LIMIT 1
          ) ij ON true
          WHERE i.workspace_id = ${workspaceId} AND i.id = ${importId}`,
    );
    if (!imp) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
    const regions = await this.loadRegions(tx, workspaceId, importId);
    const columns = await this.loadColumns(tx, workspaceId, importId);
    const issues = await q<IssueRow>(
      tx,
      sql`SELECT id, issue_key, severity, code, title, description, column_id, row_count, locators, resolved_at, resolution
          FROM knowledge_review_issues WHERE workspace_id = ${workspaceId} AND import_id = ${importId}
          ORDER BY (severity = 'blocking_error') DESC, (resolved_at IS NULL) DESC, row_count DESC`,
    );
    const samples = await q<{ region_id: string; cells: StagedCell[] }>(
      tx,
      sql`SELECT region_id, cells FROM (
            SELECT region_id, cells, row_number() OVER (PARTITION BY region_id ORDER BY ordinal) AS n
            FROM knowledge_staged_units WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND unit_kind = 'row'
              AND outcome <> 'excluded') s
          WHERE n <= 5`,
    );
    const outcomes = await q<{ outcome: string; n: number }>(
      tx,
      sql`SELECT outcome, count(*)::int AS n FROM knowledge_staged_units WHERE workspace_id = ${workspaceId} AND import_id = ${importId} GROUP BY outcome`,
    );

    const hasGeneration = imp.gen_status !== null;
    const expectedChunks = imp.gen_expected_chunks ?? 0;
    const embeddedChunks = imp.gen_embedded_chunks ?? 0;

    const tableRegions = regions.filter((r) => r.kind === 'table' || r.kind === 'document_section');
    const fieldCache = new Map<string, readonly TargetField[]>();
    const fieldsFor = (slug: KnowledgeCategorySlug) => {
      if (!fieldCache.has(slug)) fieldCache.set(slug, targetFieldsFor(slug, imp.business_type));
      return fieldCache.get(slug)!;
    };

    const parseJobFailed = imp.parse_job_status === 'dead' || imp.parse_job_status === 'failed';
    const parseJobActive = imp.parse_job_status === 'queued' || imp.parse_job_status === 'running';
    const publishingInProgress = !parseJobFailed && (imp.status === 'publishing' || imp.stage === 'publishing');
    const importState =
      parseJobFailed && (imp.status === 'queued' || imp.status === 'processing' || imp.stage === 'publishing')
        ? 'failed'
        : imp.status === 'queued' ||
            imp.status === 'processing' ||
            publishingInProgress ||
            (parseJobActive && (imp.status === 'needs_review' || imp.status === 'ready'))
          ? 'processing'
          : imp.status === 'needs_review' || imp.status === 'ready'
            ? 'needs_review'
            : imp.status === 'published' || imp.status === 'superseded'
              ? 'published'
              : 'failed';
    const indexState = !hasGeneration
      ? 'not_indexed'
      : imp.gen_status === 'active'
        ? 'search_ready'
        : imp.gen_status === 'building' || imp.gen_status === 'ready'
          ? 'indexing'
          : 'stale';

    return {
      importId: imp.id,
      sourceId: imp.source_id,
      sourceName: imp.display_name,
      primaryCategorySlug: imp.category_slug,
      importState,
      importStage: imp.stage,
      reviewState: imp.status,
      indexState,
      sourceCurrency: (imp.source_currency ?? 'INR') as 'INR' | 'USD' | 'EUR',
      currencyConfirmed: imp.currency_confirmed,
      requiredFieldGroups: requiredFieldGroups(imp.category_slug, imp.business_type),
      totalRowCount: imp.total_rows,
      totalPassageCount: imp.total_passages,
      rowOutcomes: Object.fromEntries(outcomes.map((o) => [o.outcome, o.n])),
      readinessLedger: (() => {
        const outcomeMap = Object.fromEntries(outcomes.map((o) => [o.outcome, o.n]));
        const total = imp.total_rows;
        const published = outcomeMap.published ?? 0;
        const accepted = (outcomeMap.accepted ?? 0) + published + (outcomeMap.unchanged ?? 0);
        const excluded = outcomeMap.excluded ?? 0;
        const invalid = outcomeMap.invalid ?? 0;
        const needsReview = outcomeMap.needs_review ?? 0;
        const duplicateRows = issues.filter((i) => i.code === 'duplicate_auto_resolved' || i.code === 'duplicate_identity').reduce((s, i) => s + i.row_count, 0);
        const commercialMapped = columns.some((c) => c.outcome === 'mapped' && (c.target_field?.startsWith('price.') || c.target_field === 'service.rate' || c.target_field === 'catalog.price_or_rate'));
        const stockMapped = columns.some((c) => c.outcome === 'mapped' && (c.target_field?.startsWith('stock.') || c.target_field === 'service.capacity' || c.target_field === 'catalog.stock_or_area'));
        return {
          totalRows: total,
          acceptedRows: accepted,
          publishedRows: published,
          duplicateRows,
          excludedRows: excluded,
          needsReviewRows: needsReview,
          invalidRows: invalid,
          customAttributeCount: columns.filter((c) => c.outcome === 'attribute').length,
          searchableReadyRows: imp.gen_status === 'active' ? published + (outcomeMap.unchanged ?? 0) : accepted,
          commercialReadyRows: commercialMapped ? accepted : 0,
          quoteReadyRows: commercialMapped && stockMapped && imp.currency_confirmed ? accepted : commercialMapped && imp.currency_confirmed ? accepted : 0,
        };
      })(),
      expectedVersion: imp.revision,
      serverVersion: imp.revision,
      uploadProgressPct: 100,
      processingProgressPct: imp.processing_pct,
      indexingProgressPct: !hasGeneration
        ? 0
        : imp.gen_status === 'active'
          ? 100
          : Math.min(99, Math.round((100 * embeddedChunks) / Math.max(1, expectedChunks))),
      expectedChunks,
      embeddedChunks,
      blockingIssueCount: issues.filter((i) => i.severity === 'blocking_error' && !i.resolved_at).length,
      indexJobStatus: imp.index_job_status ?? null,
      indexError: imp.gen_last_error ?? (imp.index_job_status === 'failed' || imp.index_job_status === 'dead' ? imp.index_job_last_error : null) ?? null,
      publishMode: imp.publish_mode,
      errorMessage:
        imp.error_message ??
        (importState === 'failed'
          ? 'We could not finish organizing this file. Please try uploading again.'
          : null),
      errorCode: imp.error_code ?? (importState === 'failed' ? 'processing_failed' : null),
      sheets: tableRegions.map((r) => ({
        sheetId: r.id,
        sheetName: r.sheet_name ?? (r.kind === 'document_section' ? r.region_key : 'Sheet'),
        rowCount: r.row_count,
        detectedCategorySlug: r.category_slug,
        kind: r.kind,
      })),
      regions: regions.map((r) => ({ regionId: r.id, key: r.region_key, kind: r.kind, sheetName: r.sheet_name, rowCount: r.row_count, outcome: r.outcome, reason: r.reason })),
      columns: columns.map((c) => {
        const region = regions.find((r) => r.id === c.region_id);
        const fields = fieldsFor(region?.category_slug ?? imp.category_slug);
        const field = fieldByKey(fields, c.target_field);
        const sampleCells = samples
          .filter((s) => s.region_id === c.region_id)
          .map((s) => s.cells.find((cell) => cell.c === c.column_ordinal))
          .filter((cell): cell is StagedCell => Boolean(cell));
        const status = c.outcome === 'ignored' ? 'skipped' : c.decided_by ? 'resolved' : c.confident ? 'auto_matched' : 'needs_confirmation';
        return {
          columnId: c.id,
          sheetId: c.region_id,
          columnIndex: c.column_ordinal - 1,
          columnLetter: c.column_letter,
          sourceHeader: c.header_path.join(' / ') || c.header_display,
          sampleRawCells: sampleCells.map((cell) => ({
            cellRef: cell.a,
            rawDisplay: cell.display,
            rawType: cell.t === 'number' ? ('number' as const) : cell.t === 'blank' ? ('blank' as const) : ('string' as const),
            normalizedPreview: cell.display.trim() ? cell.display.trim() : null,
          })),
          detectedUnit: c.unit,
          proposedTargetField: c.target_field,
          outcome: c.outcome,
          origin: c.proposal_origin,
          basis: c.basis,
          currency: c.currency,
          availableTargetFields: fields.map((fld) => ({ key: fld.key, label: fld.label, group: fld.group })),
          customFieldSpec: {
            enabled: c.outcome === 'attribute',
            fieldKey: c.attribute_key?.replace(/^attr\./, '') ?? '',
            dataType: attributeTypeToSpec(c.attribute_type),
            unit: c.unit ?? '',
          },
          skipReason: c.ignore_reason,
          status,
          ambiguityQuestion: status === 'needs_confirmation' ? c.question : null,
          // What the automatic mapper decided, shown instead of a question.
          autoDecision: status === 'auto_matched' ? c.question : null,
          ambiguityOptions: status === 'needs_confirmation' ? ambiguityOptions(field, fields, c) : undefined,
          reopenedByCurrencyChange: Boolean(c.question?.startsWith('The file currency changed')),
        };
      }),
      issues: issues.map((i) => ({
        issueId: i.id,
        code: i.code,
        severity: i.severity,
        title: i.title,
        description: i.description,
        sampleCellRefs: i.locators,
        rowCount: i.row_count,
        columnId: i.column_id ?? undefined,
        resolved: Boolean(i.resolved_at),
        resolution: i.resolution,
      })),
      lastUpdatedAt: new Date(imp.updated_at).toISOString(),
    };
  }

  /**
   * Retries a failed import when its original uploaded bytes are still present
   * in private storage (e.g., after a transient DB/storage/network failure).
   */
  async retryImport(workspaceId: string, userId: string, importId: string) {
    const pre = await this.database.withTenant(workspaceId, (tx) => this.loadImport(tx, workspaceId, importId), { userId });
    if (!pre || pre.source_deleted_at) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
    if (pre.status !== 'failed') {
      throw apiError(HttpStatus.CONFLICT, 'import_not_failed', `This upload is currently ${pre.status} and cannot be retried.`);
    }
    const stored = pre.object_key
      ? await this.storage.getObjectBuffer(pre.object_key).catch(() => null)
      : null;
    if (!stored || stored.length === 0) {
      // §15 Recovery from staged data if the raw object was already cleaned up
      const stagedCount = await this.database.withTenant(
        workspaceId,
        async (tx) => {
          const cnt = await one<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM knowledge_staged_units WHERE workspace_id = ${workspaceId} AND import_id = ${importId}`,
          );
          if (!cnt || !Number.isFinite(Number(cnt.n)) || Number(cnt.n) <= 0) return 0;
          await tx.execute(sql`UPDATE knowledge_imports SET status = 'processing', stage = 'validate', processing_pct = 80, error_code = NULL, error_message = NULL, updated_at = now()
                               WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
          await this.validate(tx, workspaceId, importId);
          return cnt.n;
        },
        { userId },
      );
      if (stagedCount === 0) {
        throw apiError(HttpStatus.CONFLICT, 'reupload_required', 'The original file is no longer available to retry. Please upload the file again.');
      }
      return this.getView(workspaceId, userId, importId);
    }

    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const current = await this.loadImport(tx, workspaceId, importId, true);
        if (!current || current.source_deleted_at) throw apiError(HttpStatus.NOT_FOUND, 'import_not_found', 'Import not found.');
        if (current.status !== 'failed') return this.view(tx, workspaceId, importId);

        await tx.execute(sql`UPDATE knowledge_imports
                             SET status = 'queued', stage = 'queued', processing_pct = 0, error_code = NULL, error_message = NULL, updated_at = now()
                             WHERE workspace_id = ${workspaceId} AND id = ${importId}`);
        await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'processing'
                             WHERE workspace_id = ${workspaceId} AND id = ${current.source_version_id}`);
        await tx.execute(sql`INSERT INTO knowledge_jobs (workspace_id, kind, ref_id, dedupe_key, payload, status, attempts, run_after, lease_owner, lease_until, last_error, finished_at)
                             VALUES (${workspaceId}, 'parse_import', ${importId}, ${`parse:${importId}`}, '{}'::jsonb, 'queued', 0, now(), NULL, NULL, NULL, NULL)
                             ON CONFLICT (workspace_id, dedupe_key) DO UPDATE SET
                               status = 'queued', attempts = 0, run_after = now(), lease_owner = NULL, lease_until = NULL, last_error = NULL, finished_at = NULL`);
        await audit(tx, { workspaceId, userId, action: 'knowledge.import.retried', targetType: 'knowledge_import', targetId: importId, metadata: { sourceId: current.source_id } });
        return this.view(tx, workspaceId, importId);
      },
      { userId },
    );
  }

  logRedacted(message: string, workspaceId: string, importId: string) {
    this.logger.log({ workspace: redact(workspaceId), import: redact(importId) }, message);
  }
}

function describeRowIssue(issue: RowIssue): string {
  switch (issue.code) {
    case 'currency_unconfirmed':
      return 'Some amounts do not state a currency. Confirm the file currency to publish them.';
    case 'basis_unknown':
      return 'Some rates do not say whether they are per hour, per visit or per project. Answer on the rate column.';
    case 'item_type_missing':
      return 'Some rows do not say whether they are a product or a service.';
    default:
      return issue.message;
  }
}

/** Smallest useful choices for an unconfirmed column. */
function ambiguityOptions(field: TargetField | undefined, fields: readonly TargetField[], column: ColumnRow) {
  if (!field) return undefined;
  if (field.type === 'money' && !column.basis && (field.key === 'service.rate' || field.key === 'catalog.price_or_rate')) {
    return BASIS_OPTIONS.filter((b) => b.basis !== 'per_unit' || field.key === 'catalog.price_or_rate').map((b) => ({ targetField: `${field.key}@${b.basis}`, label: `${field.label} — ${b.label}` }));
  }
  if (field.key === 'stock.on_hand') {
    return [
      { targetField: 'stock.on_hand', label: 'Physical stock (reservations NOT deducted)' },
      { targetField: 'stock.available', label: 'Sellable stock (reservations already deducted)' },
    ].filter((o) => fields.some((f) => f.key === o.targetField));
  }
  return fields
    .filter((f) => f.type === field.type)
    .slice(0, 4)
    .map((f) => ({ targetField: f.key, label: f.label }));
}
