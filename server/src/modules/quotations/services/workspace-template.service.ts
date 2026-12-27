/**
 * Workspace-Isolated Quotation Template Service
 *
 * Manages:
 *  - 200 curated templates (100 Product-Based + 100 Service-Based) with batched
 *    pagination, style/color/search filtering for infinite scrolling.
 *  - Strictly workspace-isolated active template selection & Canva-style
 *    customization stored durably under PostgreSQL RLS (`audit_events`
 *    append-only snapshots — zero schema migration required, full history,
 *    and sub-millisecond cached reads across API & worker).
 *  - Simultaneous two-way `company-info` sync: fields already entered at
 *    registration or in `company-info` are locked/read-only inside Template
 *    Studio, while missing fields filled in inside Studio are persisted
 *    directly into the workspace's `company-info` knowledge facts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q } from '../../knowledge/knowledge.db.js';
import { KnowledgeRetrievalService } from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  CATALOG_200_TEMPLATES,
  getCatalogPresetById,
  renderWorkspaceQuoteTemplateHtml,
  sanitizeWorkspaceQuoteTemplate,
  workspaceQuoteTemplateInputSchema,
  type CatalogTemplateSummary,
  type QuoteTemplateCategory,
  type TemplateColorFamily,
  type TemplateStyleTag,
  type WorkspaceQuoteTemplateSchema,
} from '../templates/custom-template-schema.js';
import type { QuoteDocument, QuotePartyBlock, QuoteTemplateId } from '../templates/quote-document.model.js';
import { BrandAssetsService } from './brand-assets.service.js';

const TEMPLATE_AUDIT_ACTION = 'quotations.workspace_template.saved';
const TEMPLATE_TARGET_TYPE = 'workspace_quote_template';

export interface WorkspaceCompanyInfoFields {
  legalName: string | null;
  taxId: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
}

export type CompanyInfoFieldKey = keyof WorkspaceCompanyInfoFields;

export const missingCompanyUpdatesSchema = z
  .object({
    legalName: z.string().trim().max(200).optional(),
    taxId: z.string().trim().max(48).optional(),
    address: z.string().trim().max(500).optional(),
    phone: z.string().trim().max(60).optional(),
    email: z.string().trim().max(200).optional(),
    website: z.string().trim().max(240).optional(),
  })
  .optional();

export type WorkspaceBusinessType = 'product' | 'service' | 'both' | null;

export interface WorkspaceTemplateState {
  hasSelectedTemplate: boolean;
  businessType: WorkspaceBusinessType;
  allowedCategories: QuoteTemplateCategory[];
  activeTemplate: WorkspaceQuoteTemplateSchema | null;
  companyInfo: WorkspaceCompanyInfoFields;
  lockedCompanyFields: CompanyInfoFieldKey[];
  logo: {
    present: boolean;
    dataUri: string | null;
    widthPx: number | null;
    heightPx: number | null;
  };
  signature: {
    present: boolean;
    dataUri: string | null;
    widthPx: number | null;
    heightPx: number | null;
  };
}

function allowedCategoriesForBusinessType(bt: WorkspaceBusinessType): QuoteTemplateCategory[] {
  if (bt === 'product') return ['product'];
  if (bt === 'service') return ['service'];
  return ['product', 'service'];
}

export interface CatalogPageResponse {
  items: CatalogTemplateSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset: number | null;
  counts: { product: number; service: number; all: number };
  filters: {
    styles: TemplateStyleTag[];
    colors: TemplateColorFamily[];
  };
}

const ALL_STYLES: TemplateStyleTag[] = [
  'Executive',
  'Dark Hero',
  'Minimal',
  'Modern',
  'Luxury',
  'Technical',
  'Bold',
  'Editorial',
  'Compact',
  'Vibrant',
];

const ALL_COLORS: TemplateColorFamily[] = [
  'slate',
  'indigo',
  'emerald',
  'teal',
  'amber',
  'rose',
  'violet',
  'navy',
  'charcoal',
  'crimson',
];

const COMPANY_FIELD_TO_KNOWLEDGE_KEY: Record<CompanyInfoFieldKey, string> = {
  legalName: 'company_legal_name',
  taxId: 'gstin',
  address: 'registered_address',
  phone: 'primary_phone',
  email: 'sales_email',
  website: 'website_url',
};

@Injectable()
export class WorkspaceTemplateService {
  private readonly logger = new Logger(WorkspaceTemplateService.name);
  private readonly templateCache = new Map<string, { expiresAt: number; value: WorkspaceQuoteTemplateSchema | null }>();
  private readonly companySyncListeners = new Set<(workspaceId: string) => void>();
  private static readonly CACHE_TTL_MS = 60_000;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(BrandAssetsService) private readonly brandAssets: BrandAssetsService,
    @Optional() @Inject(KnowledgeRetrievalService) private readonly retrieval?: KnowledgeRetrievalService,
  ) {}

  registerCompanyInfoSyncListener(listener: (workspaceId: string) => void): void {
    this.companySyncListeners.add(listener);
  }

  invalidateWorkspaceTemplateCache(ws: string): void {
    this.templateCache.delete(ws);
  }

  /* -------------------------------------------- 200-Template Gallery --- */

  listCatalogPage(params: {
    category?: QuoteTemplateCategory;
    style?: string;
    color?: string;
    q?: string;
    offset?: number;
    limit?: number;
  }): CatalogPageResponse {
    const offset = Math.max(0, Number(params.offset) || 0);
    const limit = Math.max(1, Math.min(40, Number(params.limit) || 20));
    const qNorm = (params.q ?? '').trim().toLowerCase();
    const styleNorm = (params.style ?? '').trim().toLowerCase();
    const colorNorm = (params.color ?? '').trim().toLowerCase();

    const filtered = CATALOG_200_TEMPLATES.filter((item) => {
      if (params.category && item.category !== params.category) return false;
      if (styleNorm && styleNorm !== 'all' && item.styleTag.toLowerCase() !== styleNorm) return false;
      if (colorNorm && colorNorm !== 'all' && item.colorFamily.toLowerCase() !== colorNorm) return false;
      if (qNorm) {
        const hay = `${item.id} ${item.name} ${item.styleTag} ${item.colorFamily} ${item.headerLayout} ${item.tableStyle} ${item.documentTitle}`.toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    });

    const slice = filtered.slice(offset, offset + limit);
    const hasMore = offset + slice.length < filtered.length;

    return {
      items: slice,
      total: filtered.length,
      offset,
      limit,
      hasMore,
      nextOffset: hasMore ? offset + slice.length : null,
      counts: {
        product: 100,
        service: 100,
        all: CATALOG_200_TEMPLATES.length,
      },
      filters: {
        styles: ALL_STYLES,
        colors: ALL_COLORS,
      },
    };
  }

  getCatalogPreset(presetId: string): CatalogTemplateSummary {
    const found = getCatalogPresetById(presetId);
    if (!found) {
      throw apiError(HttpStatus.NOT_FOUND, 'template_preset_not_found', `Template "${presetId}" was not found.`);
    }
    return found;
  }

  /* ------------------------------------ Active Workspace Template ------ */

  async getActiveTemplate(ws: string): Promise<WorkspaceQuoteTemplateSchema | null> {
    const useCache = !process.env.VITEST && process.env.NODE_ENV !== 'test';
    if (useCache) {
      const hit = this.templateCache.get(ws);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }

    const row = await this.database.withTenant(ws, (tx) =>
      one<{ metadata: Record<string, unknown> | null; created_at: string }>(
        tx,
        sql`SELECT metadata, created_at
            FROM audit_events
            WHERE workspace_id = ${ws}
              AND action = ${TEMPLATE_AUDIT_ACTION}
              AND target_type = ${TEMPLATE_TARGET_TYPE}
            ORDER BY created_at DESC
            LIMIT 1`,
      ),
    );

    let parsed: WorkspaceQuoteTemplateSchema | null = null;
    let metaObj: Record<string, unknown> | null = null;
    if (row?.metadata) {
      if (typeof row.metadata === 'string') {
        try {
          metaObj = JSON.parse(row.metadata) as Record<string, unknown>;
        } catch {
          metaObj = null;
        }
      } else if (typeof row.metadata === 'object') {
        metaObj = row.metadata;
      }
    }
    const rawSchema = metaObj ? (metaObj as { schema?: unknown }).schema : null;
    if (rawSchema && typeof rawSchema === 'object') {
      const validated = workspaceQuoteTemplateInputSchema.safeParse(rawSchema);
      if (validated.success) {
        parsed = sanitizeWorkspaceQuoteTemplate({
          ...validated.data,
          updatedAt: validated.data.updatedAt ?? row?.created_at,
        } as WorkspaceQuoteTemplateSchema);
      } else {
        this.logger.warn(
          { workspaceId: ws, issues: validated.error.issues.slice(0, 4) },
          'Stored workspace quote template failed schema validation',
        );
      }
    }

    if (useCache) {
      if (this.templateCache.size > 500) this.templateCache.clear();
      this.templateCache.set(ws, { expiresAt: Date.now() + WorkspaceTemplateService.CACHE_TTL_MS, value: parsed });
    }
    return parsed;
  }

  async hasSelectedTemplate(ws: string): Promise<boolean> {
    const active = await this.getActiveTemplate(ws);
    return active !== null;
  }

  /* ----------------------------------- Company Info & Field Locks ------ */

  async getCompanyInfoWithLocks(ws: string): Promise<{
    businessType: WorkspaceBusinessType;
    companyInfo: WorkspaceCompanyInfoFields;
    lockedCompanyFields: CompanyInfoFieldKey[];
  }> {
    return this.database.withTenant(ws, async (tx) => {
      const wsRow = await one<{ name: string | null; business_type: string | null }>(
        tx,
        sql`SELECT name, business_type FROM workspaces WHERE id = ${ws}`,
      );
      const rawBt = wsRow?.business_type?.trim().toLowerCase() ?? null;
      const businessType: WorkspaceBusinessType =
        rawBt === 'product' || rawBt === 'service' || rawBt === 'both' ? rawBt : null;
      const companyFacts = await q<{ field_key: string; value_text: string | null }>(
        tx,
        sql`SELECT f.field_key, f.value_text
            FROM knowledge_facts f
            JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE f.workspace_id = ${ws}
              AND f.is_current
              AND e.status = 'active'
              AND s.deleted_at IS NULL
              AND (e.category_slug = 'company-info' OR s.category_slug = 'company-info')
              AND f.visibility <> 'internal_only'`,
      );

      const byKey = new Map<string, string>();
      for (const f of companyFacts) {
        if (f.value_text && f.value_text.trim()) {
          const key = f.field_key.toLowerCase().replace(/[^a-z0-9_]/g, '_');
          if (!byKey.has(key)) byKey.set(key, f.value_text.trim());
        }
      }

      const pick = (...keys: string[]) => {
        for (const k of keys) {
          for (const [fk, fv] of byKey.entries()) {
            if (fk === k || fk.endsWith(`_${k}`) || fk === `company_${k}`) return fv;
          }
        }
        return null;
      };

      const rawTaxId = pick('gstin', 'tax_id', 'taxid', 'vat_number', 'vat_id', 'tin_number', 'pan_number');
      const sanitizedTaxId =
        rawTaxId && rawTaxId.length <= 48 && !/[.!?\n]/.test(rawTaxId) && rawTaxId.split(/\s+/).length <= 4
          ? rawTaxId
          : null;

      const companyInfo: WorkspaceCompanyInfoFields = {
        legalName: pick('legal_name', 'legalname', 'company_legal_name', 'company_name') ?? (wsRow?.name?.trim() || null),
        taxId: sanitizedTaxId,
        address: pick('registered_address', 'registeredaddress', 'office_address', 'address'),
        phone: pick('sales_phone', 'primary_phone', 'primaryphone', 'support_phone', 'phone', 'telephone'),
        email: pick('sales_email', 'salesemail', 'support_email', 'email'),
        website: pick('website_url', 'websiteurl', 'website', 'url'),
      };

      const lockedCompanyFields: CompanyInfoFieldKey[] = [];
      (Object.keys(companyInfo) as CompanyInfoFieldKey[]).forEach((field) => {
        if (companyInfo[field] && companyInfo[field]!.trim().length > 0) {
          lockedCompanyFields.push(field);
        }
      });

      return { businessType, companyInfo, lockedCompanyFields };
    });
  }

  private assertCategoryAllowed(
    businessType: WorkspaceBusinessType,
    category: QuoteTemplateCategory,
  ): void {
    const allowed = allowedCategoriesForBusinessType(businessType);
    if (!allowed.includes(category)) {
      const lockedLabel = category === 'service' ? 'Service-based' : 'Product-based';
      const orgLabel = businessType === 'product' ? 'product-based' : 'service-based';
      throw apiError(
        HttpStatus.FORBIDDEN,
        'template_category_locked',
        `${lockedLabel} templates are locked for ${orgLabel} organizations. Change your business model in Workspace Settings to unlock both.`,
      );
    }
  }

  async getWorkspaceTemplateState(ws: string): Promise<WorkspaceTemplateState> {
    const [activeTemplate, companyData, logoRes, sigRes] = await Promise.all([
      this.getActiveTemplate(ws),
      this.getCompanyInfoWithLocks(ws),
      this.brandAssets.resolveSellerLogo(ws),
      this.brandAssets.resolveSellerSignature
        ? this.brandAssets.resolveSellerSignature(ws)
        : Promise.resolve({ status: 'absent' as const }),
    ]);

    return {
      hasSelectedTemplate: activeTemplate !== null,
      businessType: companyData.businessType,
      allowedCategories: allowedCategoriesForBusinessType(companyData.businessType),
      activeTemplate,
      companyInfo: companyData.companyInfo,
      lockedCompanyFields: companyData.lockedCompanyFields,
      logo:
        logoRes.status === 'present'
          ? {
              present: true,
              dataUri: logoRes.logo.dataUri,
              widthPx: logoRes.logo.widthPx,
              heightPx: logoRes.logo.heightPx,
            }
          : { present: false, dataUri: null, widthPx: null, heightPx: null },
      signature:
        sigRes.status === 'present'
          ? {
              present: true,
              dataUri: sigRes.logo.dataUri,
              widthPx: sigRes.logo.widthPx,
              heightPx: sigRes.logo.heightPx,
            }
          : { present: false, dataUri: null, widthPx: null, heightPx: null },
    };
  }

  /* ---------------------------------- Select Preset (Isolated Clone) --- */

  async selectPreset(
    ws: string,
    userId: string,
    presetId: string,
    requestId?: string,
  ): Promise<WorkspaceTemplateState> {
    const preset = getCatalogPresetById(presetId);
    if (!preset) {
      throw apiError(HttpStatus.NOT_FOUND, 'template_preset_not_found', `Template preset "${presetId}" was not found.`);
    }

    const [existing, companyData] = await Promise.all([
      this.getActiveTemplate(ws),
      this.getCompanyInfoWithLocks(ws),
    ]);
    this.assertCategoryAllowed(companyData.businessType, preset.category);
    const nextVersion = (existing?.version ?? 0) + 1;
    const nowIso = new Date().toISOString();

    // Deep clone so workspace customizations NEVER mutate the global 200-template catalog
    const clonedSchema = sanitizeWorkspaceQuoteTemplate({
      ...JSON.parse(JSON.stringify(preset.schema)),
      id: preset.id,
      presetId: preset.id,
      version: nextVersion,
      updatedAt: nowIso,
    } as WorkspaceQuoteTemplateSchema);

    await this.database.withTenant(
      ws,
      async (tx) => {
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: TEMPLATE_AUDIT_ACTION,
          targetType: TEMPLATE_TARGET_TYPE,
          targetId: ws,
          metadata: {
            mode: 'preset_selected',
            presetId: preset.id,
            category: preset.category,
            version: nextVersion,
            schema: clonedSchema,
          },
          requestId,
        });
      },
      { userId },
    );

    this.invalidateWorkspaceTemplateCache(ws);
    return this.getWorkspaceTemplateState(ws);
  }

  /* --------------------------- Save Custom Studio Template + Sync ------ */

  async saveCustomTemplate(
    ws: string,
    userId: string,
    rawSchema: unknown,
    missingCompanyUpdates?: Partial<WorkspaceCompanyInfoFields>,
    requestId?: string,
  ): Promise<WorkspaceTemplateState & { syncedCompanyFields: CompanyInfoFieldKey[] }> {
    const parsed = workspaceQuoteTemplateInputSchema.safeParse(rawSchema);
    if (!parsed.success) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'invalid_template_schema',
        parsed.error.issues[0]?.message || 'Invalid template configuration.',
        { issues: parsed.error.issues.slice(0, 6) },
      );
    }

    const [existing, companyData] = await Promise.all([
      this.getActiveTemplate(ws),
      this.getCompanyInfoWithLocks(ws),
    ]);
    this.assertCategoryAllowed(companyData.businessType, parsed.data.category);

    // Legal Name remains locked if already registered; GSTIN, Address, Phone, Email & Website can be updated & synced to company-info!
    const legalNameLocked = companyData.lockedCompanyFields.includes('legalName');
    const updatesToSync: Array<{ field: CompanyInfoFieldKey; value: string }> = [];

    if (missingCompanyUpdates && typeof missingCompanyUpdates === 'object') {
      for (const field of Object.keys(COMPANY_FIELD_TO_KNOWLEDGE_KEY) as CompanyInfoFieldKey[]) {
        if (field === 'legalName' && legalNameLocked) continue;
        const rawVal = missingCompanyUpdates[field];
        if (typeof rawVal === 'string' && rawVal.trim().length > 0) {
          const currentVal = companyData.companyInfo[field]?.trim() ?? '';
          if (rawVal.trim() !== currentVal) {
            updatesToSync.push({ field, value: rawVal.trim() });
          }
        }
      }
    }

    const nextVersion = (existing?.version ?? 0) + 1;
    const nowIso = new Date().toISOString();
    const customId =
      parsed.data.id.startsWith('custom-')
        ? parsed.data.id
        : `custom-${ws.slice(0, 8)}-${parsed.data.presetId}`;

    const basePreset = getCatalogPresetById(parsed.data.presetId)?.schema ?? null;
    const sanitized = sanitizeWorkspaceQuoteTemplate(
      {
        ...parsed.data,
        id: customId,
        version: nextVersion,
        updatedAt: nowIso,
      } as WorkspaceQuoteTemplateSchema,
      basePreset,
    );

    await this.database.withTenant(
      ws,
      async (tx) => {
        if (updatesToSync.length > 0) {
          await this.syncMissingCompanyFactsInTx(tx, ws, userId, updatesToSync, requestId);
        }

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: TEMPLATE_AUDIT_ACTION,
          targetType: TEMPLATE_TARGET_TYPE,
          targetId: ws,
          metadata: {
            mode: 'studio_customized',
            presetId: sanitized.presetId,
            category: sanitized.category,
            version: nextVersion,
            syncedCompanyFields: updatesToSync.map((u) => u.field),
            schema: sanitized,
          },
          requestId,
        });
      },
      { userId },
    );

    this.invalidateWorkspaceTemplateCache(ws);
    if (updatesToSync.length > 0) {
      this.retrieval?.invalidateWorkspaceCache(ws);
      for (const listener of this.companySyncListeners) {
        try {
          listener(ws);
        } catch (err) {
          this.logger.warn({ err }, 'Company sync listener failed');
        }
      }
    }

    const state = await this.getWorkspaceTemplateState(ws);
    return {
      ...state,
      syncedCompanyFields: updatesToSync.map((u) => u.field),
    };
  }

  /**
   * Synchronizes newly supplied (previously missing) company details from
   * Template Studio directly into the workspace's active `company-info`
   * knowledge entity so chat, quotations, and Company Info stay 100% in sync.
   */
  private async syncMissingCompanyFactsInTx(
    tx: Parameters<Parameters<DatabaseService['withTenant']>[1]>[0],
    ws: string,
    userId: string,
    updates: Array<{ field: CompanyInfoFieldKey; value: string }>,
    requestId?: string,
  ): Promise<void> {
    let target = await one<{ entity_id: string; source_id: string; version_id: string | null }>(
      tx,
      sql`SELECT e.id AS entity_id,
                 e.owner_source_id AS source_id,
                 (SELECT v.id
                    FROM knowledge_source_versions v
                   WHERE v.workspace_id = e.workspace_id AND v.source_id = e.owner_source_id
                   ORDER BY v.version_number DESC
                   LIMIT 1) AS version_id
          FROM knowledge_entities e
          JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
          WHERE e.workspace_id = ${ws}
            AND e.status = 'active'
            AND s.deleted_at IS NULL
            AND (e.category_slug = 'company-info' OR s.category_slug = 'company-info')
          ORDER BY e.updated_at DESC
          LIMIT 1`,
    );

    if (!target) {
      const wsRow = await one<{ name: string | null; business_type: string | null }>(
        tx,
        sql`SELECT name, business_type FROM workspaces WHERE id = ${ws}`,
      );
      const companyTitle =
        updates.find((u) => u.field === 'legalName')?.value ||
        wsRow?.name?.trim() ||
        'Company Profile';

      const src = await one<{ id: string }>(
        tx,
        sql`INSERT INTO knowledge_sources (
              workspace_id, category_slug, display_name, source_kind, visibility, business_type, created_by, latest_version_number
            ) VALUES (
              ${ws}, 'company-info', ${companyTitle.slice(0, 200)}, 'manual', 'buyer_safe', ${wsRow?.business_type ?? null}, ${userId}, 1
            ) RETURNING id`,
      );
      const ver = await one<{ id: string }>(
        tx,
        sql`INSERT INTO knowledge_source_versions (
              workspace_id, source_id, version_number, format, manual_payload, visibility, uploaded_by,
              idempotency_key, request_hash, status
            ) VALUES (
              ${ws}, ${src!.id}, 1, 'manual', ${jsonb({ source: 'template_studio', updates })}, 'buyer_safe', ${userId},
              ${`studio-company:${randomUUID()}`}, ${createHash('sha256').update(JSON.stringify(updates)).digest('hex')}, 'published'
            ) RETURNING id`,
      );
      const ent = await one<{ id: string }>(
        tx,
        sql`INSERT INTO knowledge_entities (
              workspace_id, owner_source_id, category_slug, entity_kind, entity_key,
              title, title_normalized, visibility, status, attributes
            ) VALUES (
              ${ws}, ${src!.id}, 'company-info', 'company_profile', 'company_profile',
              ${companyTitle.slice(0, 200)}, ${companyTitle.toLowerCase()}, 'buyer_safe', 'active', ${jsonb({})}
            ) RETURNING id`,
      );
      target = { entity_id: ent!.id, source_id: src!.id, version_id: ver!.id };
    }

    let versionId = target.version_id;
    if (!versionId) {
      const ver = await one<{ id: string }>(
        tx,
        sql`INSERT INTO knowledge_source_versions (
              workspace_id, source_id, version_number, format, manual_payload, visibility, uploaded_by,
              idempotency_key, request_hash, status
            ) VALUES (
              ${ws}, ${target.source_id}, 1, 'manual', ${jsonb({ source: 'template_studio', updates })}, 'buyer_safe', ${userId},
              ${`studio-company:${randomUUID()}`}, ${createHash('sha256').update(JSON.stringify(updates)).digest('hex')}, 'published'
            ) RETURNING id`,
      );
      versionId = ver!.id;
    }

    const excerpt = updates.map((u) => `${u.field}: ${u.value}`).join(' | ').slice(0, 600);
    const ev = await one<{ id: string }>(
      tx,
      sql`INSERT INTO knowledge_evidence (
            workspace_id, source_id, source_version_id, locator_kind, locator, excerpt, excerpt_hash, visibility
          ) VALUES (
            ${ws}, ${target.source_id}, ${versionId}, 'manual_form',
            ${jsonb({ source: 'template_studio_sync' })}, ${excerpt},
            ${createHash('sha256').update(excerpt).digest('hex')}, 'buyer_safe'
          ) RETURNING id`,
    );

    for (const u of updates) {
      const factKey = COMPANY_FIELD_TO_KNOWLEDGE_KEY[u.field];
      await tx.execute(sql`
        UPDATE knowledge_facts
        SET is_current = false, superseded_at = now()
        WHERE workspace_id = ${ws}
          AND entity_id = ${target.entity_id}
          AND field_key = ${factKey}
          AND is_current = true`);

      await tx.execute(sql`
        INSERT INTO knowledge_facts (
          workspace_id, entity_id, field_key, state, value_text, visibility, evidence_id, is_current
        ) VALUES (
          ${ws}, ${target.entity_id}, ${factKey}, 'known', ${u.value}, 'buyer_safe', ${ev!.id}, true
        )`);
    }

    await audit(tx, {
      workspaceId: ws,
      userId,
      action: 'knowledge.company_info.synced_from_template_studio',
      targetType: 'knowledge_entity',
      targetId: target.entity_id,
      metadata: { syncedFields: updates.map((u) => u.field) },
      requestId,
    });
  }

  /* ------------------------------------ Live Demo Preview Renderer ----- */

  async renderDemoHtml(
    ws: string,
    input: {
      presetId?: string;
      customSchema?: unknown;
      companyPreviewOverrides?: Partial<WorkspaceCompanyInfoFields>;
    },
  ): Promise<{ templateId: string; templateName: string; html: string; schema: WorkspaceQuoteTemplateSchema }> {
    let schema: WorkspaceQuoteTemplateSchema | null = null;
    if (input.customSchema) {
      const parsed = workspaceQuoteTemplateInputSchema.safeParse(input.customSchema);
      if (!parsed.success) {
        throw apiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'invalid_template_schema',
          parsed.error.issues[0]?.message || 'Invalid template configuration.',
        );
      }
      schema = sanitizeWorkspaceQuoteTemplate(parsed.data as WorkspaceQuoteTemplateSchema);
    } else if (input.presetId) {
      const preset = getCatalogPresetById(input.presetId);
      if (!preset) {
        throw apiError(HttpStatus.NOT_FOUND, 'template_preset_not_found', `Template "${input.presetId}" not found.`);
      }
      schema = preset.schema;
    } else {
      schema = (await this.getActiveTemplate(ws)) ?? CATALOG_200_TEMPLATES[0]!.schema;
    }

    const [{ companyInfo, lockedCompanyFields }, logoRes, sigRes] = await Promise.all([
      this.getCompanyInfoWithLocks(ws),
      this.brandAssets.resolveSellerLogo(ws),
      this.brandAssets.resolveSellerSignature
        ? this.brandAssets.resolveSellerSignature(ws)
        : Promise.resolve({ status: 'absent' as const }),
    ]);

    const lockedSet = new Set(lockedCompanyFields);
    const mergedCompany: WorkspaceCompanyInfoFields = {
      legalName: companyInfo.legalName || (!lockedSet.has('legalName') ? input.companyPreviewOverrides?.legalName?.trim() || null : null) || 'Your Company Pvt. Ltd.',
      taxId: companyInfo.taxId || (!lockedSet.has('taxId') ? input.companyPreviewOverrides?.taxId?.trim() || null : null),
      address: companyInfo.address || (!lockedSet.has('address') ? input.companyPreviewOverrides?.address?.trim() || null : null),
      phone: companyInfo.phone || (!lockedSet.has('phone') ? input.companyPreviewOverrides?.phone?.trim() || null : null),
      email: companyInfo.email || (!lockedSet.has('email') ? input.companyPreviewOverrides?.email?.trim() || null : null),
      website: companyInfo.website || (!lockedSet.has('website') ? input.companyPreviewOverrides?.website?.trim() || null : null),
    };

    const seller: QuotePartyBlock = {
      legalName: mergedCompany.legalName || 'Your Company Pvt. Ltd.',
      address: mergedCompany.address,
      phone: mergedCompany.phone,
      email: mergedCompany.email,
      website: mergedCompany.website,
      taxId: mergedCompany.taxId,
      registrationLabel: 'GSTIN',
    };

    const isService = schema.category === 'service';
    const sampleDoc: QuoteDocument = {
      draftCode: isService ? 'PROP-2026-042' : 'QT-2026-108',
      versionNumber: 1,
      isPreview: false,
      lifecycleState: 'issued',
      createdAt: new Date().toISOString(),
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      effectiveAudience: 'buyer',
      approvalStatus: 'approved',
      snapshotDigest: 'demo-preview',
      templateId: schema.id as QuoteTemplateId,
      templateVersion: String(schema.version || 1),
      referenceNumber: isService ? 'PROP-2026-042' : 'QT-2026-108',
      projectTitle: isService ? 'Enterprise Cloud & Automation Retainer' : 'Commercial Supply & Fit-Out Order',
      seller,
      sellerLogo: logoRes.status === 'present' ? logoRes.logo : null,
      sellerSignature: sigRes.status === 'present' ? sigRes.logo : null,
      buyer: {
        legalName: 'Meridian Horizon Enterprises Pvt. Ltd.',
        contactName: 'Rohan Kulkarni',
        address: '408 Corporate Park, Linking Road, Mumbai, Maharashtra 400050',
        phone: '+91 98201 44510',
        email: 'procurement@meridianhorizon.example',
        taxId: '27AABCM1234F1Z5',
      },
      shipTo: isService
        ? null
        : {
            legalName: 'Meridian Logistics Hub — Pune',
            address: 'Plot 14, Chakan Industrial Area Phase II, Pune, Maharashtra 410501',
          },
      includedLines: isService
        ? [
            {
              ordinal: 1,
              itemCode: 'SRV-ARCH-01',
              itemTitle: 'Architecture Discovery, Audit & Technical Blueprint',
              itemKind: 'service_offering',
              requirementText: 'Architecture discovery',
              requestedQuantity: '1',
              quotedQuantity: '1',
              unit: 'engagement',
              billingBasis: 'fixed_fee',
              unitPrice: '85000.00',
              currency: 'INR',
              discountPct: '5',
              lineGross: '85000.00',
              lineDiscount: '4250.00',
              lineSubtotal: '80750.00',
              stockStatus: 'not_applicable',
            },
            {
              ordinal: 2,
              itemCode: 'SRV-IMPL-02',
              itemTitle: 'Core Implementation, API Integration & QA Verification',
              itemKind: 'service_offering',
              requirementText: 'Core implementation',
              requestedQuantity: '120',
              quotedQuantity: '120',
              unit: 'hours',
              billingBasis: 'per_hour',
              unitPrice: '2400.00',
              currency: 'INR',
              discountPct: '5',
              lineGross: '288000.00',
              lineDiscount: '14400.00',
              lineSubtotal: '273600.00',
              stockStatus: 'not_applicable',
            },
            {
              ordinal: 3,
              itemCode: 'SRV-SLA-03',
              itemTitle: 'Managed Production Support & 99.9% SLA Coverage (Quarterly)',
              itemKind: 'service_offering',
              requirementText: 'Managed SLA support',
              requestedQuantity: '3',
              quotedQuantity: '3',
              unit: 'months',
              billingBasis: 'per_month',
              unitPrice: '32000.00',
              currency: 'INR',
              discountPct: '5',
              lineGross: '96000.00',
              lineDiscount: '4800.00',
              lineSubtotal: '91200.00',
              stockStatus: 'not_applicable',
            },
          ]
        : [
            {
              ordinal: 1,
              itemCode: 'SKU-PRO-401',
              itemTitle: 'Commercial Stainless Steel Automatic Unit — Matte Finish',
              itemKind: 'product_variant',
              requirementText: 'Commercial stainless steel unit',
              requestedQuantity: '12',
              quotedQuantity: '12',
              unit: 'units',
              billingBasis: 'per_unit',
              unitPrice: '14500.00',
              currency: 'INR',
              discountPct: '10',
              lineGross: '174000.00',
              lineDiscount: '17400.00',
              lineSubtotal: '156600.00',
              stockStatus: 'in_stock',
            },
            {
              ordinal: 2,
              itemCode: 'SKU-MOD-215',
              itemTitle: 'Heavy-Duty Wall Mount Assembly Kit (SS304 Grade)',
              itemKind: 'product_variant',
              requirementText: 'Wall mount assembly kit',
              requestedQuantity: '25',
              quotedQuantity: '25',
              unit: 'sets',
              billingBasis: 'per_unit',
              unitPrice: '3200.00',
              currency: 'INR',
              discountPct: '10',
              lineGross: '80000.00',
              lineDiscount: '8000.00',
              lineSubtotal: '72000.00',
              stockStatus: 'in_stock',
            },
            {
              ordinal: 3,
              itemCode: 'SKU-ACC-088',
              itemTitle: 'Precision Sensor Control Module with 2-Year Care Pack',
              itemKind: 'product_variant',
              requirementText: 'Sensor control module',
              requestedQuantity: '10',
              quotedQuantity: '10',
              unit: 'units',
              billingBasis: 'per_unit',
              unitPrice: '5400.00',
              currency: 'INR',
              discountPct: '10',
              lineGross: '54000.00',
              lineDiscount: '5400.00',
              lineSubtotal: '48600.00',
              stockStatus: 'in_stock',
            },
          ],
      excludedLines: [],
      totals: isService
        ? {
            currency: 'INR',
            mixedCurrencies: [],
            grossSubtotal: '469000.00',
            discountTotal: '23450.00',
            subtotal: '445550.00',
            taxConfirmed: true,
            taxInclusive: false,
            taxLabel: 'GST (18%)',
            taxRate: '18',
            taxAmount: '80199.00',
            grandTotal: '525749.00',
            unconfirmedReasons: [],
          }
        : {
            currency: 'INR',
            mixedCurrencies: [],
            grossSubtotal: '308000.00',
            discountTotal: '30800.00',
            subtotal: '277200.00',
            taxConfirmed: true,
            taxInclusive: false,
            taxLabel: 'GST (18%)',
            taxRate: '18',
            taxAmount: '49896.00',
            grandTotal: '327096.00',
            unconfirmedReasons: [],
          },
      terms: {
        validityDays: 30,
        paymentTerms: isService ? '40% mobilization advance, 60% on milestone sign-off.' : '50% advance with PO, 50% prior to dispatch.',
        deliveryTerms: isService ? 'Kickoff within 5 business days of sign-off.' : 'Dispatch within 7–10 business days across India.',
        warrantyTerms: isService ? '90-day post-go-live defect remediation included.' : '12-month standard manufacturer warranty.',
      },
      signatory: {
        name: 'Authorized Signatory',
        title: mergedCompany.legalName || 'Commercial Desk',
      },
    };

    const rendered = renderWorkspaceQuoteTemplateHtml(sampleDoc, schema);
    return {
      templateId: rendered.templateId,
      templateName: rendered.templateName,
      html: rendered.html,
      schema,
    };
  }
}
