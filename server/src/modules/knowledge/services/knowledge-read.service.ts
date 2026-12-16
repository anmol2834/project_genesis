/**
 * Read models for the existing Knowledge Center screens. Shapes match
 * client/lib/knowledge/contracts.ts so the API adapter stays thin.
 *
 * Three counts are always kept apart:
 *  - uploaded:      sources with at least one version (any state)
 *  - published:     sources / records with an approved, published version
 *  - search-ready:  sources whose index generation for the published state is active
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { CATEGORY_LABELS, KNOWLEDGE_CATEGORIES, type KnowledgeCategorySlug, REQUIRED_CATEGORIES, type Visibility } from '../domain/categories.js';
import { fieldByKey, targetFieldsFor } from '../domain/field-schema.js';
import { one, q, type Tx, uuidArray } from '../knowledge.db.js';
import { factDisplay, humanize } from './knowledge-publication.service.js';

const STALE_COMMERCIAL_DAYS = 30;

interface SourceRow {
  id: string;
  category_slug: KnowledgeCategorySlug;
  display_name: string;
  source_kind: 'file' | 'manual';
  visibility: Visibility;
  business_type: 'product' | 'service' | 'hybrid' | null;
  pinned: boolean;
  tags: string[];
  active_version_id: string | null;
  active_generation: number;
  updated_at: string;
  latest_version_id: string | null;
  latest_version_number: number | null;
  latest_format: string | null;
  latest_status: string | null;
  latest_uploaded_at: string | null;
  latest_effective_from: string | null;
  import_id: string | null;
  import_status: string | null;
  record_count: number;
  issue_count: number;
  last_commercial_at: string | null;
  commercial_expired: boolean;
  gen_status: string | null;
  gen_generation: number | null;
}

const KIND_LABEL: Record<string, string> = {
  company_profile: 'Company profile',
  product_family: 'Product family',
  product_variant: 'Product variant',
  service_offering: 'Service offering',
  policy_clause: 'Policy clause',
  offer: 'Offer',
  faq: 'FAQ',
  playbook_step: 'Playbook step',
  brand_block: 'Template block',
  reference_passage: 'Reference',
};

function importState(importStatus: string | null, versionStatus: string | null) {
  const s = importStatus ?? versionStatus;
  switch (s) {
    case 'queued':
    case 'processing':
    case 'publishing':
      return 'processing';
    case 'needs_review':
    case 'ready':
      return 'needs_review';
    case 'published':
    case 'superseded':
      return 'published';
    case 'failed':
      return 'failed';
    default:
      return 'uploaded';
  }
}

function indexState(row: { active_version_id: string | null; active_generation: number; gen_status: string | null; gen_generation: number | null }) {
  if (!row.active_version_id || row.gen_generation === null) return 'not_indexed';
  if (row.gen_status === 'active') return 'search_ready';
  if (row.gen_status === 'building' || row.gen_status === 'ready') return row.active_generation > 0 ? 'stale' : 'indexing';
  if (row.gen_status === 'failed') return 'stale';
  return row.active_generation > 0 ? 'search_ready' : 'not_indexed';
}

const money = (amount: string, currency: string) => {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(amount));
  } catch {
    return `${currency} ${amount}`;
  }
};

@Injectable()
export class KnowledgeReadService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  private sourceQuery(ws: string, where: ReturnType<typeof sql>, order: ReturnType<typeof sql>, limit: number, offset: number) {
    return sql`
      SELECT s.id, s.category_slug, s.display_name, s.source_kind, s.visibility, s.business_type, s.pinned, s.tags, s.active_version_id,
             s.active_generation, s.updated_at,
             v.id AS latest_version_id, v.version_number AS latest_version_number, v.format AS latest_format, v.status AS latest_status,
             v.uploaded_at AS latest_uploaded_at, v.effective_from AS latest_effective_from,
             li.id AS import_id,
             CASE
               WHEN li.status IN ('needs_review', 'ready')
                 AND EXISTS (SELECT 1 FROM knowledge_jobs j WHERE j.workspace_id = s.workspace_id AND j.kind = 'parse_import' AND j.ref_id = li.id AND j.status IN ('queued','running'))
               THEN 'processing'
               ELSE li.status
             END AS import_status,
             (SELECT count(*)::int FROM knowledge_entities e WHERE e.workspace_id = s.workspace_id AND e.owner_source_id = s.id
                AND e.status = 'active' AND e.entity_kind <> 'product_family') AS record_count,
             (SELECT count(*)::int FROM knowledge_review_issues i WHERE i.workspace_id = s.workspace_id AND i.import_id = li.id
                AND i.resolved_at IS NULL AND li.status IN ('needs_review','ready')) AS issue_count,
             (SELECT max(o.observed_at) FROM knowledge_commercial_observations o JOIN knowledge_entities e ON e.workspace_id = o.workspace_id AND e.id = o.entity_id
                WHERE o.workspace_id = s.workspace_id AND e.owner_source_id = s.id AND o.is_current) AS last_commercial_at,
             EXISTS (SELECT 1 FROM knowledge_commercial_observations o JOIN knowledge_entities e ON e.workspace_id = o.workspace_id AND e.id = o.entity_id
                WHERE o.workspace_id = s.workspace_id AND e.owner_source_id = s.id AND o.is_current AND o.valid_to < now()) AS commercial_expired,
             g.status AS gen_status, g.generation AS gen_generation
      FROM knowledge_sources s
      LEFT JOIN LATERAL (SELECT * FROM knowledge_source_versions v WHERE v.workspace_id = s.workspace_id AND v.source_id = s.id
                         ORDER BY v.version_number DESC LIMIT 1) v ON true
      LEFT JOIN LATERAL (SELECT * FROM knowledge_imports i WHERE i.workspace_id = s.workspace_id AND i.source_id = s.id
                         ORDER BY i.created_at DESC LIMIT 1) li ON true
      LEFT JOIN LATERAL (SELECT status, generation FROM knowledge_index_generations g WHERE g.workspace_id = s.workspace_id AND g.source_id = s.id
                         AND g.status <> 'superseded' ORDER BY g.generation DESC LIMIT 1) g ON true
      WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL ${where}
      ${order}
      LIMIT ${limit} OFFSET ${offset}`;
  }

  private async versionsFor(tx: Tx, ws: string, sourceIds: string[]) {
    if (!sourceIds.length) return new Map<string, Array<Record<string, unknown>>>();
    const rows = await q<{ source_id: string; id: string; version_number: number; status: string; uploaded_at: string; uploaded_by_name: string | null; format: string; original_file_name: string | null; gen_status: string | null; row_count: number | null; approved_at: string | null }>(
      tx,
      sql`SELECT v.source_id, v.id, v.version_number, v.status, v.uploaded_at, u.display_name AS uploaded_by_name, v.format, v.original_file_name, v.approved_at,
                 (SELECT g.status FROM knowledge_index_generations g WHERE g.workspace_id = v.workspace_id AND g.source_version_id = v.id
                   ORDER BY g.generation DESC LIMIT 1) AS gen_status,
                 (SELECT i.total_rows FROM knowledge_imports i WHERE i.workspace_id = v.workspace_id AND i.source_version_id = v.id) AS row_count
          FROM knowledge_source_versions v LEFT JOIN users u ON u.id = v.uploaded_by
          WHERE v.workspace_id = ${ws} AND v.source_id = ANY(${uuidArray(sourceIds)})
          ORDER BY v.version_number DESC`,
    );
    const map = new Map<string, Array<Record<string, unknown>>>();
    for (const r of rows) {
      map.set(r.source_id, [
        ...(map.get(r.source_id) ?? []),
        {
          versionId: r.id,
          versionNumber: r.version_number,
          status: importState(null, r.status === 'superseded' ? 'superseded' : r.status),
          rawStatus: r.status,
          indexState: r.gen_status === 'active' ? 'search_ready' : r.gen_status === 'building' ? 'indexing' : r.gen_status ? 'stale' : 'not_indexed',
          createdAt: new Date(r.uploaded_at).toISOString(),
          approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
          createdBy: r.uploaded_by_name ?? 'Workspace member',
          summaryNote: r.format === 'manual' ? 'Manual entry' : (r.original_file_name ?? r.format.toUpperCase()),
          rowCount: r.row_count,
        },
      ]);
    }
    return map;
  }

  private summary(row: SourceRow, versions: Array<Record<string, unknown>>) {
    const freshness = !row.last_commercial_at
      ? 'unknown'
      : row.commercial_expired || Date.now() - new Date(row.last_commercial_at).getTime() > STALE_COMMERCIAL_DAYS * 86_400_000
        ? 'stale'
        : 'current';
    return {
      sourceId: row.id,
      displayName: row.display_name,
      categorySlug: row.category_slug,
      docType: (row.latest_format ?? 'manual').toUpperCase(),
      versionNumber: row.latest_version_number ?? 0,
      importState: importState(row.import_status, row.latest_status),
      indexState: indexState(row),
      commercialFreshness: freshness,
      visibility: row.visibility,
      uploadedAt: new Date(row.latest_uploaded_at ?? row.updated_at).toISOString(),
      effectiveFrom: row.latest_effective_from ? new Date(row.latest_effective_from).toISOString() : null,
      lastCommercialUpdateAt: row.last_commercial_at ? new Date(row.last_commercial_at).toISOString() : null,
      recordCount: row.record_count,
      reviewIssueCount: row.issue_count,
      pinnedByUser: row.pinned,
      summary: row.source_kind === 'manual' ? 'Manual entry' : `${row.record_count.toLocaleString('en-US')} item${row.record_count === 1 ? '' : 's'}`,
      tags: row.tags ?? [],
      activeImportId: row.import_id && (row.import_status === 'needs_review' || row.import_status === 'ready' || row.import_status === 'processing' || row.import_status === 'queued' || row.import_status === 'failed') ? row.import_id : undefined,
      latestImportId: row.import_id ?? undefined,
      published: Boolean(row.active_version_id),
      versions,
      businessType: row.business_type,
    };
  }

  async readiness(ws: string) {
    return this.database.withTenant(ws, async (tx) => {
      const rows = await q<{ category_slug: KnowledgeCategorySlug; published: number }>(
        tx,
        sql`SELECT s.category_slug,
                   count(*) FILTER (WHERE s.active_version_id IS NOT NULL)::int AS published
            FROM knowledge_sources s
            WHERE s.workspace_id = ${ws}
              AND s.deleted_at IS NULL
              AND s.category_slug IN ('company-info', 'products-services')
            GROUP BY s.category_slug`,
      );
      const publishedMap = new Map(rows.map((r) => [r.category_slug, r.published > 0]));
      const companyInfoCompleted = Boolean(publishedMap.get('company-info'));
      const productsOrServicesCompleted = Boolean(publishedMap.get('products-services'));
      const missingRequiredCategories = REQUIRED_CATEGORIES.filter((slug) =>
        slug === 'company-info' ? !companyInfoCompleted : !productsOrServicesCompleted,
      );
      return {
        workspaceId: ws,
        companyInfoCompleted,
        productsOrServicesCompleted,
        isWorkspaceUnlocked: missingRequiredCategories.length === 0,
        missingRequiredCategories,
      };
    });
  }

  async overview(ws: string, userId: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const workspace = await one<{ slug: string; business_type: 'product' | 'service' | 'hybrid' | null }>(tx, sql`SELECT slug, business_type FROM workspaces WHERE id = ${ws}`);
        const perCategory = await q<{ category_slug: KnowledgeCategorySlug; sources: number; published: number; search_ready: number; pending: number; last_updated: string | null }>(
          tx,
          sql`SELECT s.category_slug, count(*)::int AS sources,
                     count(*) FILTER (WHERE s.active_version_id IS NOT NULL)::int AS published,
                     count(*) FILTER (WHERE s.active_generation > 0)::int AS search_ready,
                     count(*) FILTER (WHERE EXISTS (SELECT 1 FROM knowledge_imports i WHERE i.workspace_id = s.workspace_id AND i.source_id = s.id
                                                    AND i.status IN ('needs_review','ready')
                                                    AND NOT EXISTS (SELECT 1 FROM knowledge_jobs j WHERE j.workspace_id = i.workspace_id AND j.kind = 'parse_import' AND j.ref_id = i.id AND j.status IN ('queued','running'))))::int AS pending,
                     max(s.updated_at) AS last_updated
              FROM knowledge_sources s WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL GROUP BY s.category_slug`,
        );
        const counts = await one<{ published_records: number; search_ready_chunks: number; indexing_sources: number }>(
          tx,
          sql`SELECT
                (SELECT count(*)::int FROM knowledge_entities e JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
                  WHERE e.workspace_id = ${ws} AND e.status = 'active' AND s.deleted_at IS NULL AND e.entity_kind <> 'product_family') AS published_records,
                (SELECT count(*)::int FROM knowledge_chunks c JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                  WHERE c.workspace_id = ${ws} AND c.status = 'active' AND s.deleted_at IS NULL AND c.generation = s.active_generation) AS search_ready_chunks,
                (SELECT count(DISTINCT g.source_id)::int FROM knowledge_index_generations g JOIN knowledge_sources s ON s.workspace_id = g.workspace_id AND s.id = g.source_id
                  WHERE g.workspace_id = ${ws} AND g.status IN ('building','ready') AND s.deleted_at IS NULL) AS indexing_sources`,
        );
        const queue = await q<{ import_id: string; source_id: string; display_name: string; category_slug: KnowledgeCategorySlug; issues: number; headline: string | null; status: string; updated_at: string }>(
          tx,
          sql`SELECT i.id AS import_id, i.source_id, s.display_name, i.category_slug, i.status, i.updated_at,
                     (SELECT count(*)::int FROM knowledge_review_issues r WHERE r.workspace_id = i.workspace_id AND r.import_id = i.id AND r.resolved_at IS NULL
                       AND r.severity = 'blocking_error') AS issues,
                     (SELECT r.title FROM knowledge_review_issues r WHERE r.workspace_id = i.workspace_id AND r.import_id = i.id AND r.resolved_at IS NULL
                       AND r.severity = 'blocking_error' ORDER BY r.row_count DESC LIMIT 1) AS headline
              FROM knowledge_imports i JOIN knowledge_sources s ON s.workspace_id = i.workspace_id AND s.id = i.source_id
              WHERE i.workspace_id = ${ws} AND i.status IN ('needs_review','ready') AND s.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM knowledge_jobs j WHERE j.workspace_id = i.workspace_id AND j.kind = 'parse_import' AND j.ref_id = i.id AND j.status IN ('queued','running'))
              ORDER BY i.updated_at DESC LIMIT 50`,
        );
        const byCat = new Map(perCategory.map((c) => [c.category_slug, c]));
        const categories = KNOWLEDGE_CATEGORIES.map((slug) => {
          const c = byCat.get(slug);
          return {
            slug,
            label: CATEGORY_LABELS[slug],
            requiredForOnboarding: REQUIRED_CATEGORIES.includes(slug),
            onboardingSatisfied: (c?.published ?? 0) > 0,
            sourceCount: c?.sources ?? 0,
            publishedSourceCount: c?.published ?? 0,
            searchReadySourceCount: c?.search_ready ?? 0,
            pendingReviewCount: c?.pending ?? 0,
            lastUpdatedAt: c?.last_updated ? new Date(c.last_updated).toISOString() : null,
          };
        });
        const total = (k: 'sources' | 'published' | 'search_ready') => perCategory.reduce((n, c) => n + c[k], 0);
        return {
          workspaceId: ws,
          workspaceSlug: workspace?.slug ?? '',
          businessType: workspace?.business_type ?? null,
          serviceCatalogMode: workspace?.business_type === 'service' ? 'services_only' : 'mixed',
          companyInfoCompleted: categories.find((c) => c.slug === 'company-info')!.onboardingSatisfied,
          productsOrServicesCompleted: categories.find((c) => c.slug === 'products-services')!.onboardingSatisfied,
          totalSources: total('sources'),
          totalPendingReview: queue.length,
          counts: {
            uploadedSources: total('sources'),
            publishedSources: total('published'),
            searchReadySources: total('search_ready'),
            indexingSources: counts?.indexing_sources ?? 0,
            publishedRecords: counts?.published_records ?? 0,
            searchReadyChunks: counts?.search_ready_chunks ?? 0,
          },
          categories,
          reviewQueue: queue.map((r) => ({
            importId: r.import_id,
            sourceId: r.source_id,
            sourceName: r.display_name,
            categorySlug: r.category_slug,
            // Only blocking problems count: automatic decisions are notes, not work.
            issueCount: r.issues,
            headline: r.headline ?? 'Mapped automatically · ready to publish',
            needsAction: r.issues > 0 ? ('fix' as const) : ('publish' as const),
            updatedAt: new Date(r.updated_at).toISOString(),
          })),
        };
      },
      { userId },
    );
  }

  async listSources(ws: string, userId: string, params: { categorySlug?: KnowledgeCategorySlug; search?: string; status?: string; page: number; pageSize: number }) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const filters = [
          params.categorySlug ? sql`AND s.category_slug = ${params.categorySlug}` : sql``,
          params.search ? sql`AND (s.display_name ILIKE ${`%${params.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`} OR ${params.search} = ANY(s.tags))` : sql``,
        ];
        const where = sql.join(filters, sql` `);
        const rows = await q<SourceRow>(tx, this.sourceQuery(ws, where, sql`ORDER BY s.pinned DESC, (s.active_version_id IS NOT NULL) DESC, s.updated_at DESC, s.id`, params.pageSize, (params.page - 1) * params.pageSize));
        const total = await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM knowledge_sources s WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL ${where}`);
        const versions = await this.versionsFor(tx, ws, rows.map((r) => r.id));
        let items = rows.map((r) => this.summary(r, versions.get(r.id) ?? []));
        if (params.status && params.status !== 'all') {
          items = items.filter((i) =>
            params.status === 'ready'
              ? i.importState === 'published' || i.indexState === 'search_ready'
              : i.importState === params.status || i.indexState === params.status,
          );
        }
        return { items, total: total?.n ?? 0, page: params.page, pageSize: params.pageSize };
      },
      { userId },
    );
  }

  async sourceDetail(ws: string, userId: string, sourceId: string, page: number, pageSize: number, search?: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const [row] = await q<SourceRow>(tx, this.sourceQuery(ws, sql`AND s.id = ${sourceId}`, sql``, 1, 0));
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');
        const versions = await this.versionsFor(tx, ws, [row.id]);
        const records = await this.records(tx, ws, { sourceId, page, pageSize, search });
        return { source: this.summary(row, versions.get(row.id) ?? []), records: records.items, totalRecords: records.total, page, pageSize };
      },
      { userId },
    );
  }

  /** Published records with their evidence (the evidence drawer). */
  async records(tx: Tx, ws: string, params: { sourceId: string; page: number; pageSize: number; search?: string }) {
    const cleanSearch = params.search?.trim();
    const pattern = cleanSearch ? `%${cleanSearch.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    const searchFilter = pattern
      ? sql`AND (e.title ILIKE ${pattern} OR e.entity_key ILIKE ${pattern} OR e.summary ILIKE ${pattern}
            OR EXISTS (SELECT 1 FROM knowledge_facts f WHERE f.workspace_id = e.workspace_id AND f.entity_id = e.id AND f.is_current AND f.value_text ILIKE ${pattern}))`
      : sql``;
    const entities = await q<{ id: string; entity_kind: string; entity_key: string; title: string; summary: string; visibility: Visibility; category_slug: KnowledgeCategorySlug; attributes: Record<string, unknown>; evidence_id: string | null; family_title: string | null; business_type: string | null; source_name: string }>(
      tx,
      sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.summary, e.visibility, e.category_slug, e.attributes, e.evidence_id, p.title AS family_title,
                 s.business_type, s.display_name AS source_name
          FROM knowledge_entities e
          JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
          LEFT JOIN knowledge_entities p ON p.workspace_id = e.workspace_id AND p.id = e.parent_entity_id
          WHERE e.workspace_id = ${ws} AND e.owner_source_id = ${params.sourceId} AND e.status = 'active' AND e.entity_kind <> 'product_family'
            ${searchFilter}
          ORDER BY e.entity_kind, e.title, e.id
          LIMIT ${params.pageSize} OFFSET ${(params.page - 1) * params.pageSize}`,
    );
    const total = await one<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM knowledge_entities e
          WHERE e.workspace_id = ${ws} AND e.owner_source_id = ${params.sourceId} AND e.status = 'active' AND e.entity_kind <> 'product_family'
            ${searchFilter}`,
    );
    if (!entities.length) return { items: [], total: total?.n ?? 0 };
    const ids = entities.map((e) => e.id);
    const facts = await q<{ entity_id: string; field_key: string; value_state: string; value_text: string | null; value_numeric: string | null; range_min: string | null; range_max: string | null; unit: string | null; currency: string | null; qualifier: string | null; visibility: Visibility; evidence_id: string }>(
      tx,
      sql`SELECT entity_id, field_key, value_state, value_text, value_numeric::text, range_min::text, range_max::text, unit, currency, qualifier, visibility, evidence_id
          FROM knowledge_facts WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(ids)}) ORDER BY field_key`,
    );
    const obs = await q<{ entity_id: string; observation_kind: string; value_state: string; amount: string | null; currency: string | null; quantity: string | null; unit: string | null; basis: string | null; observed_at: string }>(
      tx,
      sql`SELECT entity_id, observation_kind, value_state, amount::text, currency, quantity::text, unit, basis, observed_at
          FROM knowledge_commercial_observations WHERE workspace_id = ${ws} AND is_current AND entity_id = ANY(${uuidArray(ids)})`,
    );
    const evidenceIds = [...new Set([...entities.map((e) => e.evidence_id), ...facts.map((f) => f.evidence_id)].filter((x): x is string => Boolean(x)))];
    const evidence = await q<{ id: string; locator_type: 'cell' | 'passage' | 'manual_field'; sheet_name: string | null; cell_address: string | null; row_ordinal: number | null; page: number | null; heading_path: string[]; field_key: string | null; raw_value: string | null; raw_type: string; display_value: string | null; normalized_value: string | null; decision_note: string; reviewed_at: string | null; reviewer: string | null; visibility: Visibility; version_number: number; source_id: string }>(
      tx,
      sql`SELECT ev.id, ev.locator_type, ev.sheet_name, ev.cell_address, ev.row_ordinal, ev.page, ev.heading_path, ev.field_key, ev.raw_value, ev.raw_type,
                 ev.display_value, ev.normalized_value, ev.decision_note, ev.reviewed_at, u.display_name AS reviewer, ev.visibility, v.version_number, ev.source_id
          FROM knowledge_evidence ev
          JOIN knowledge_source_versions v ON v.workspace_id = ev.workspace_id AND v.id = ev.source_version_id
          LEFT JOIN users u ON u.id = ev.reviewed_by
          WHERE ev.workspace_id = ${ws} AND ev.id = ANY(${uuidArray(evidenceIds)})`,
    );
    const evidenceById = new Map(evidence.map((e) => [e.id, e]));
    const toRef = (id: string | null | undefined, sourceName: string) => {
      const e = id ? evidenceById.get(id) : undefined;
      if (!e) return null;
      return {
        evidenceId: e.id,
        sourceId: e.source_id,
        sourceName,
        versionLabel: `v${e.version_number}`,
        locatorType: e.locator_type,
        sheetName: e.sheet_name ?? undefined,
        cellRef: e.cell_address ?? undefined,
        rowOrdinal: e.row_ordinal ?? undefined,
        pageNumber: e.page ?? undefined,
        sectionHeading: e.heading_path?.length ? e.heading_path.join(' › ') : undefined,
        fieldKey: e.field_key ?? undefined,
        rawValueDisplay: e.display_value ?? e.raw_value ?? '',
        rawCellType: (e.raw_type === 'number' ? 'number' : e.raw_type === 'blank' ? 'blank' : e.raw_type === 'boolean' ? 'boolean' : 'string') as 'string' | 'number' | 'boolean' | 'blank',
        normalizedValueDisplay: e.normalized_value,
        decisionNote: e.decision_note,
        reviewedBy: e.reviewer,
        reviewedAt: e.reviewed_at ? new Date(e.reviewed_at).toISOString() : null,
        visibility: e.visibility,
      };
    };

    const items = entities.map((e) => {
      const fields = targetFieldsFor(e.category_slug, (e.business_type as 'product' | 'service' | 'hybrid' | null) ?? null);
      const own = facts.filter((f) => f.entity_id === e.id);
      const ownObs = obs.filter((o) => o.entity_id === e.id);
      const price = ownObs.find((o) => o.observation_kind === 'price');
      const stock = ownObs.find((o) => o.observation_kind === 'stock_sellable') ?? ownObs.find((o) => o.observation_kind === 'stock_physical') ?? ownObs.find((o) => o.observation_kind === 'service_capacity');
      const catalogKind = (e.attributes.catalogKind as 'product' | 'service' | undefined) ?? (e.entity_kind === 'service_offering' ? 'service' : e.entity_kind === 'product_variant' ? 'product' : null);
      const visibleFacts = own.filter((f) => f.value_state !== 'blank');
      return {
        recordId: e.id,
        sourceId: params.sourceId,
        categorySlug: e.category_slug,
        entityKind: e.entity_kind,
        entityKey: e.entity_key,
        title: e.title,
        subtitle: [KIND_LABEL[e.entity_kind] ?? e.entity_kind, e.family_title && e.family_title !== e.title ? e.family_title : null].filter(Boolean).join(' · '),
        visibility: e.visibility,
        statusLabel: 'Published',
        commercialPrice: price
          ? price.value_state === 'unknown' || !price.amount || !price.currency
            ? { kind: 'unknown' as const, reason: 'Price not stated in the source' }
            : price.value_state === 'zero'
              ? { kind: 'zero' as const, amount: 0 as const, currency: price.currency, formatted: money('0', price.currency) }
              : { kind: 'numeric' as const, amount: Number(price.amount), currency: price.currency, formatted: `${money(price.amount, price.currency)}${price.basis && price.basis !== 'per_unit' ? ` ${price.basis.replace('_', ' ')}` : ''}`, basis: price.basis, observedAt: price.observed_at }
          : undefined,
        stockOrCapacity: stock
          ? {
              kind: (stock.value_state === 'value' ? 'numeric' : stock.value_state) as 'numeric' | 'zero' | 'unknown',
              available: stock.quantity === null ? null : Number(stock.quantity),
              unitLabel: stock.unit ?? (stock.observation_kind === 'service_capacity' ? 'slots/day' : 'units'),
              observationKind: stock.observation_kind,
              observedAt: stock.observed_at,
            }
          : undefined,
        metadataPairs: visibleFacts
          .filter((f) => !/^(price\.|stock\.|service\.rate$|service\.capacity$)/.test(f.field_key))
          .slice(0, 14)
          .map((f) => ({ label: fieldByKey(fields, f.field_key)?.label ?? humanize(f.field_key), value: `${factDisplay(f)}${f.qualifier && f.qualifier !== 'exact' ? ` (${f.qualifier.replace('_', ' ')})` : ''}`, visibility: f.visibility })),
        evidence: toRef(e.evidence_id ?? own[0]?.evidence_id, e.source_name)!,
        evidenceByField: Object.fromEntries(own.map((f) => [f.field_key, toRef(f.evidence_id, e.source_name)])),
        catalogKind,
        fields: Object.fromEntries(visibleFacts.map((f) => [f.field_key, factDisplay(f)])),
      };
    });
    return { items, total: total?.n ?? 0 };
  }

  /** Index lag, honestly: approved state can be committed before vectors are ready. */
  async indexStatus(ws: string, userId: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const gens = await q<{ source_id: string; display_name: string; generation: number; status: string; expected_chunks: number; embedded_chunks: number; created_at: string; activated_at: string | null; last_error: string | null; active_generation: number }>(
          tx,
          sql`SELECT g.source_id, s.display_name, g.generation, g.status, g.expected_chunks, g.embedded_chunks, g.created_at, g.activated_at, g.last_error, s.active_generation
              FROM knowledge_index_generations g JOIN knowledge_sources s ON s.workspace_id = g.workspace_id AND s.id = g.source_id
              WHERE g.workspace_id = ${ws} AND s.deleted_at IS NULL AND g.status IN ('building','ready','failed','active')
              ORDER BY g.created_at DESC LIMIT 200`,
        );
        const jobs = await q<{ kind: string; status: string; n: number; oldest: string | null }>(
          tx,
          sql`SELECT kind, status, count(*)::int AS n, min(created_at) AS oldest FROM knowledge_jobs WHERE workspace_id = ${ws}
              AND status IN ('queued','running','failed','dead') GROUP BY kind, status`,
        );
        // Jobs that will not run again on their own: their ids are what replay needs.
        const attention = await q<{ id: string; kind: string; status: string; attempts: number; max_attempts: number; last_error: string | null; created_at: string; finished_at: string | null; source_id: string | null; source_name: string | null }>(
          tx,
          sql`SELECT j.id, j.kind, j.status, j.attempts, j.max_attempts, j.last_error, j.created_at, j.finished_at,
                     s.id AS source_id, s.display_name AS source_name
              FROM knowledge_jobs j
              LEFT JOIN knowledge_imports i ON j.kind = 'parse_import' AND i.workspace_id = j.workspace_id AND i.id = j.ref_id
              LEFT JOIN knowledge_sources s ON s.workspace_id = j.workspace_id AND s.id = COALESCE(i.source_id, j.ref_id) AND s.deleted_at IS NULL
              WHERE j.workspace_id = ${ws} AND j.status IN ('failed','dead')
              ORDER BY COALESCE(j.finished_at, j.created_at) DESC LIMIT 50`,
        );
        return {
          model: this.ai.embeddingModel,
          attention: attention.map((j) => ({
            jobId: j.id,
            kind: j.kind,
            status: j.status,
            attempts: j.attempts,
            maxAttempts: j.max_attempts,
            // Operator-facing summary only; never a stack or payload.
            lastError: j.last_error ? j.last_error.slice(0, 300) : null,
            sourceId: j.source_id,
            sourceName: j.source_name,
            failedAt: j.finished_at ?? j.created_at,
          })),
          generations: gens.map((g) => ({
            sourceId: g.source_id,
            sourceName: g.display_name,
            generation: g.generation,
            status: g.status,
            expectedChunks: g.expected_chunks,
            embeddedChunks: g.embedded_chunks,
            lagSeconds: g.activated_at ? Math.round((new Date(g.activated_at).getTime() - new Date(g.created_at).getTime()) / 1000) : Math.round((Date.now() - new Date(g.created_at).getTime()) / 1000),
            servingGeneration: g.active_generation,
            lastError: g.last_error,
          })),
          jobs: jobs.map((j) => ({ kind: j.kind, status: j.status, count: j.n, oldestQueuedAt: j.oldest })),
        };
      },
      { userId },
    );
  }

  async togglePin(ws: string, userId: string, sourceId: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{ pinned: boolean }>(
          tx,
          sql`UPDATE knowledge_sources SET pinned = NOT pinned WHERE workspace_id = ${ws} AND id = ${sourceId} AND deleted_at IS NULL RETURNING pinned`,
        );
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');
        return { pinned: row.pinned };
      },
      { userId },
    );
  }
}
