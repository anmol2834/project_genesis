import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import {
  PdfDirectEditorService,
  type DirectPdfEditInput,
} from '../../../infrastructure/pdf/pdf-direct-editor.service.js';
import { PdfService } from '../../../infrastructure/pdf/pdf.service.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import { audit, jsonb, one, q, uuidArray } from '../../knowledge/knowledge.db.js';
import { KnowledgeRetrievalService, type Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  computeCommercialTotals,
  resolveTaxSupplyType,
  type AdditionalChargeInput,
  type FreightChargeInput,
  type OrderDiscountInput,
} from '../../pricing/dto/pricing.contracts.js';
import { CommercialPricingService, type WorkspaceTaxSettingsView } from '../../pricing/services/commercial-pricing.service.js';
import type { ConversationActorScope } from '../../conversations/dto/conversation.contracts.js';
import { assertConversationThreadAccess } from '../../conversations/thread-access.js';
import { parseCommercialSearchQuery, evaluateCommercialSearch } from '../../conversations/commercial-file-search.js';
import { coerceRfqDocumentIntelligence } from '../../rfq/rfq-document-intelligence.js';
import {
  computeSnapshotDigest,
  type confirmDraftGenerationSchema,
  type createLinkedDocumentSchema,
  type createQuoteNoteSchema,
  type createQuoteReviewSchema,
  type DependencyChangeDiff,
  type issueDraftSchema,
  type patchQuoteReviewSchema,
  type prepareConfirmationSchema,
  type QuoteLineStatus,
  type QuoteReviewStatus,
  type quoteTypedCommandSchema,
  type reviseQuoteSchema,
  type UnresolvedDecisionItem,
} from '../dto/quotations.contracts.js';
import {
  computeCanonicalLineAmounts,
  normalizeCanonicalTotals,
  type QuoteDocument,
  type QuoteDocumentConfig,
  type QuotePartyBlock,
  type QuoteTemplateId,
} from '../templates/quote-document.model.js';
import { buildRunningHeaderFooterTemplates } from '../templates/template-primitives.js';
import {
  getCatalogPresetById,
  renderWorkspaceQuoteTemplateHtml,
  type WorkspaceQuoteTemplateSchema,
} from '../templates/custom-template-schema.js';
import {
  getQuoteTemplate,
  renderQuoteDocumentHtml,
} from '../templates/template-registry.js';
import { BrandAssetsService } from './brand-assets.service.js';
import { WorkspaceTemplateService } from './workspace-template.service.js';

const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const TITLE_MEASURE_UNIT_RE = /\b(rft|running\s*feet|sq\.?\s*ft|sqft|sq\.?\s*m|sqm|mtrs?|meters?|metres?|kg|kgs|litres?|liters?)\b/i;

function detectTitleBasisUnitConflict(title: string | null, basis: string | null, explicitUnit: string | null): string | null {
  if (!title || !basis) return null;
  if (explicitUnit && explicitUnit.trim().length > 0 && !/^(unit|units|pc|pcs|piece|pieces|nos|no)$/i.test(explicitUnit.trim())) {
    return null; // User explicitly confirmed the non-unit measure
  }
  const m = TITLE_MEASURE_UNIT_RE.exec(title);
  if (!m?.[1]) return null;
  const titleUnit = m[1].toUpperCase();
  if (/^per[_\s]?unit$/i.test(basis.trim())) {
    return `Title specifies "${titleUnit}" while structured price basis is "${basis.replace(/_/g, ' ')}". Confirm billing unit for this line.`;
  }
  return null;
}

const UNACCEPTED_RFQ_VERDICTS = new Set([
  'unknown_code_suggested_alternative',
  'ambiguous',
  'ambiguous_candidates',
  'conditional',
  'unsupported',
  'awaiting_clarification',
  'missing',
  'no_verified_match',
  'retrieval_failed',
  'pending',
  'excluded_by_user',
]);

const UNACCEPTED_RFQ_ROUTES = new Set([
  'description_fallback_for_unknown_code',
  'fuzzy_bulk',
  'semantic_only',
  'lexical_semantic',
  'discovery_none',
  'discovery_error',
  'exact_none',
]);

function normalizeCodeToken(code: string | null | undefined): string {
  return (code ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Authoritative RFQ-to-quote acceptance gate (Phase 1).
 * A fuzzy match, semantic candidate, unknown-code alternative, pending/failed line,
 * or clarification_needed line can NEVER be silently promoted into an accepted quote line.
 */
function isRfqLineResultAutoAccepted(r: {
  extracted_code: string | null;
  candidate_entity_id: string | null;
  candidate_code: string | null;
  result_status?: string | null;
  route_used?: string | null;
  verdict?: string | null;
  commercial_summary?: Record<string, unknown> | null;
}): boolean {
  if (!r.candidate_entity_id) return false;
  // Explicit human override in RFQ ledger that resolved identity + price + stock
  if (r.route_used === 'human_override' && r.result_status === 'verified' && r.verdict === 'human_selected_verified') {
    return true;
  }
  if (r.result_status && r.result_status !== 'verified') return false;
  if (r.verdict && UNACCEPTED_RFQ_VERDICTS.has(r.verdict)) return false;
  if (r.route_used && UNACCEPTED_RFQ_ROUTES.has(r.route_used)) return false;
  if (r.commercial_summary?.suggestedAlternative === true) return false;
  // If buyer specified an explicit code, the matched catalog code must match it unless explicitly accepted
  if (r.extracted_code && r.candidate_code) {
    if (normalizeCodeToken(r.extracted_code) !== normalizeCodeToken(r.candidate_code)) {
      return false;
    }
  }
  return true;
}

interface RequiredSpecConstraint {
  fieldKey: string;
  label?: string;
  operator: '>=' | '<=' | '=' | 'contains';
  valueNumeric?: number;
  valueText?: string;
  unit?: string | null;
}

interface ProposedCandidateRef {
  entityId: string;
  code: string;
  title: string;
  score?: number;
  route?: string;
  reason?: string;
}

function evaluateRequiredSpecsAgainstFacts(
  specs: RequiredSpecConstraint[],
  facts: Array<{ fieldKey: string; valueText: string | null; valueNumeric: string | null; unit: string | null; valueState: string }>,
): string[] {
  const failures: string[] = [];
  for (const spec of specs) {
    const keyNorm = spec.fieldKey.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matching = facts.filter((f) => {
      if (f.valueState !== 'value' && f.valueState !== 'zero') return false;
      const fk = f.fieldKey.toLowerCase().replace(/[^a-z0-9]/g, '');
      return fk === keyNorm || fk.includes(keyNorm) || keyNorm.includes(fk);
    });
    const label = spec.label || spec.fieldKey;
    if (matching.length === 0) {
      failures.push(`Required specification "${label}" is not verified on the selected offering.`);
      continue;
    }
    const satisfied = matching.some((f) => {
      if (spec.valueNumeric !== undefined) {
        const rawNum = f.valueNumeric ?? (f.valueText ? f.valueText.match(/[\d.]+/)?.[0] ?? null : null);
        if (rawNum === null) return false;
        const actual = Number(rawNum);
        if (!Number.isFinite(actual)) return false;
        if (spec.operator === '>=') return actual >= spec.valueNumeric;
        if (spec.operator === '<=') return actual <= spec.valueNumeric;
        return Math.abs(actual - spec.valueNumeric) < 1e-6;
      }
      if (spec.valueText) {
        const hay = `${f.valueText ?? ''} ${f.valueNumeric ?? ''} ${f.unit ?? ''}`.toLowerCase();
        const needle = spec.valueText.toLowerCase();
        return spec.operator === '=' ? hay.trim() === needle.trim() : hay.includes(needle);
      }
      return true;
    });
    if (!satisfied) {
      const actualDesc = matching
        .map((f) => `${f.valueText ?? f.valueNumeric ?? ''}${f.unit ? ` ${f.unit}` : ''}`.trim())
        .filter(Boolean)
        .join(', ');
      const expectedDesc =
        spec.valueNumeric !== undefined
          ? `${spec.operator} ${spec.valueNumeric}${spec.unit ? ` ${spec.unit}` : ''}`
          : `${spec.valueText ?? ''}`;
      failures.push(
        `Specification mismatch for "${label}": required ${expectedDesc}, selected offering has "${actualDesc || 'unverified'}".`,
      );
    }
  }
  return failures;
}

interface ComputedLineRecord {
  id?: string;
  ordinal: number;
  requirementText: string;
  rfqLineId: string | null;
  entityId: string | null;
  itemCode: string | null;
  itemTitle: string | null;
  itemKind: string;
  requestedQuantity: string | null;
  quotedQuantity: string | null;
  unit: string | null;
  billingBasis: string | null;
  unitPrice: string | null;
  currency: string | null;
  discountPct: string;
  lineSubtotal: string | null;
  stockStatus: string;
  stockQuantity: string | null;
  stockObservationId: string | null;
  stockBasis: string | null;
  stockIsStale: boolean;
  stockVerifiedAt: string | null;
  location: string;
  siteName: string | null;
  shortfallResolution: string | null;
  unitConflictReason: string | null;
  priceEvidenceId: string | null;
  sourceVersionId: string | null;
  excluded: boolean;
  excludedAcknowledged: boolean;
  overrideReason: string | null;
  gapReason: string | null;
  status: QuoteLineStatus;
  metadataJson: Record<string, unknown>;
}

@Injectable()
export class QuotationsService {
  private readonly logger = new Logger(QuotationsService.name);
  private readonly sellerProfileCache = new Map<string, { expiresAt: number; value: QuotePartyBlock }>();
  private static readonly SELLER_CACHE_TTL_MS = 60_000;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(CommercialPricingService) private readonly pricing: CommercialPricingService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(PdfService) private readonly pdf: PdfService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(BrandAssetsService) private readonly brandAssets: BrandAssetsService,
    @Optional() @Inject(WorkspaceTemplateService) private readonly workspaceTemplates?: WorkspaceTemplateService,
    @Optional() @Inject(PdfDirectEditorService) private readonly pdfDirectEditor?: PdfDirectEditorService,
  ) {
    this.workspaceTemplates?.registerCompanyInfoSyncListener((ws) => {
      this.sellerProfileCache.delete(ws);
    });
  }

  invalidateSellerProfileCache(ws: string): void {
    this.sellerProfileCache.delete(ws);
  }

  /* ------------------- Trusted Seller Profile (Company Info) ------------- */

  async resolveSellerProfile(ws: string): Promise<QuotePartyBlock> {
    const useCache = !process.env.VITEST && process.env.NODE_ENV !== 'test';
    if (useCache) {
      const hit = this.sellerProfileCache.get(ws);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }
    const profile = await this.database.withTenant(ws, async (tx) => {
      const wsRow = await one<{ name: string }>(tx, sql`SELECT name FROM workspaces WHERE id = ${ws}`);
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
            // Match exact key or underscore-bounded suffix only — NEVER blind substring (e.g. "pan" inside "company_overview"!)
            if (fk === k || fk.endsWith(`_${k}`) || fk === `company_${k}`) return fv;
          }
        }
        return null;
      };

      const rawTaxId = pick('gstin', 'tax_id', 'taxid', 'vat_number', 'vat_id', 'tin_number', 'pan_number');
      // Guard against accidentally treating multi-word prose/bio as a statutory Tax ID
      const sanitizedTaxId =
        rawTaxId && rawTaxId.length <= 48 && !/[.!?\n]/.test(rawTaxId) && rawTaxId.split(/\s+/).length <= 4
          ? rawTaxId
          : null;

      return {
        legalName: pick('legal_name', 'legalname', 'company_legal_name', 'company_name') ?? wsRow?.name ?? 'Workspace',
        tradingName: pick('trading_name', 'brand_name', 'dba'),
        address: pick('registered_address', 'registeredaddress', 'office_address', 'address'),
        cityStateZip: [pick('city'), pick('state'), pick('postal_code', 'pincode', 'zip')].filter(Boolean).join(', ') || null,
        country: pick('country'),
        email: pick('sales_email', 'salesemail', 'support_email', 'email'),
        phone: pick('sales_phone', 'primary_phone', 'primaryphone', 'support_phone', 'phone', 'telephone'),
        website: pick('website_url', 'websiteurl', 'website', 'url'),
        taxId: sanitizedTaxId,
        registrationLabel: pick('gstin') ? 'GSTIN' : pick('vat_number', 'vat_id') ? 'VAT' : 'Tax ID',
      };
    });
    if (useCache) {
      if (this.sellerProfileCache.size > 500) this.sellerProfileCache.clear();
      this.sellerProfileCache.set(ws, { expiresAt: Date.now() + QuotationsService.SELLER_CACHE_TTL_MS, value: profile });
    }
    return profile;
  }

  /**
   * Resolves the quotation template directly from the workspace's user-selected
   * or Studio-customized template (ZERO AI auto-selection overhead).
   *
   * Priority:
   *  1. Always check the workspace's live active customized template FIRST.
   *     If `preferWorkspaceActive` is set OR no conflicting preset was explicitly
   *     requested OR `requestedTemplateId` matches the active template's `id` or
   *     underlying `presetId` (e.g. review stored `'prod-005'` before customization
   *     saved `'custom-xxxx-prod-005'`), ALWAYS return the customized active schema!
   *  2. Only fall back to an uncustomized global catalog preset when the caller
   *     explicitly requests a different template override.
   */
  private async resolveWorkspaceTemplateSelection(
    ws: string,
    requestedTemplateId?: string | null,
    opts?: { preferWorkspaceActive?: boolean },
  ): Promise<{
    selectedId: QuoteTemplateId;
    version: string;
    name: string;
    mode: 'user_selected';
    reason: string;
    orientation: 'portrait' | 'landscape';
    schema: WorkspaceQuoteTemplateSchema | null;
  }> {
    const active = this.workspaceTemplates ? await this.workspaceTemplates.getActiveTemplate(ws) : null;
    const matchesActive =
      active !== null &&
      (Boolean(opts?.preferWorkspaceActive) ||
        !requestedTemplateId ||
        requestedTemplateId === active.id ||
        requestedTemplateId === active.presetId);

    if (active && matchesActive) {
      return {
        selectedId: active.id as QuoteTemplateId,
        version: String(active.version || 1),
        name: active.name,
        mode: 'user_selected',
        reason: `Workspace template: ${active.name}`,
        orientation: 'portrait',
        schema: active,
      };
    }

    if (requestedTemplateId) {
      const preset = getCatalogPresetById(requestedTemplateId);
      if (preset) {
        return {
          selectedId: preset.id as QuoteTemplateId,
          version: String(preset.schema.version || 1),
          name: preset.name,
          mode: 'user_selected',
          reason: `Selected template: ${preset.name}`,
          orientation: 'portrait',
          schema: preset.schema,
        };
      }
      if (/^(?:0[1-9]|1\d|20)-/.test(requestedTemplateId)) {
        const legacy = getQuoteTemplate(requestedTemplateId as QuoteTemplateId);
        return {
          selectedId: legacy.id,
          version: legacy.version,
          name: legacy.name,
          mode: 'user_selected',
          reason: `Selected template: ${legacy.name}`,
          orientation: legacy.orientation,
          schema: null,
        };
      }
    }

    if (active) {
      return {
        selectedId: active.id as QuoteTemplateId,
        version: String(active.version || 1),
        name: active.name,
        mode: 'user_selected',
        reason: `Workspace template: ${active.name}`,
        orientation: 'portrait',
        schema: active,
      };
    }

    // Fallback only for isolated backend unit tests that bypass workspace template setup
    const fallback = getQuoteTemplate('01-executive-letter');
    return {
      selectedId: fallback.id,
      version: fallback.version,
      name: fallback.name,
      mode: 'user_selected',
      reason: `Default template: ${fallback.name}`,
      orientation: fallback.orientation,
      schema: null,
    };
  }

  /**
   * Single deterministic tax-resolution cascade used across createReview,
   * patchReview, renderReviewPreviewHtml, prepareConfirmation, and confirmDraft:
   *  1. Explicit prompt / per-quote override (`docConfig.taxOverride`)
   *  2. Active template's fixed tax default (`activeSchema.taxDefaults.mode === 'fixed'`)
   *  3. Workspace tax settings (`this.pricing.getTaxSettings(ws)`)
   *
   * Note: Discount is NEVER defaulted here — it is strictly prompt-driven.
   */
  private resolveEffectiveTaxSettings(
    baseTaxSettings: WorkspaceTaxSettingsView,
    docConfig?: QuoteDocumentConfig | null,
    activeSchema?: WorkspaceQuoteTemplateSchema | null,
  ): WorkspaceTaxSettingsView {
    if (docConfig?.taxOverride?.enabled === true && typeof docConfig.taxOverride.ratePct === 'number') {
      const label = docConfig.taxOverride.label?.trim() || baseTaxSettings.taxLabel || 'GST';
      return {
        ...baseTaxSettings,
        configured: true,
        defaultRate: new Decimal(docConfig.taxOverride.ratePct).div(100).toFixed(),
        taxLabel: label,
        taxInclusive: Boolean(docConfig.taxOverride.inclusive),
        taxMode: /gst/i.test(label) ? 'gst' : 'flat',
      };
    }
    if (docConfig?.taxOverride?.enabled === false) {
      return {
        ...baseTaxSettings,
        configured: false,
        defaultRate: null,
        taxLabel: 'Tax excluded',
        taxInclusive: false,
        taxMode: 'none',
      };
    }
    const tplTax = activeSchema?.taxDefaults;
    if (tplTax?.mode === 'fixed' && tplTax.ratePct != null && Number.isFinite(tplTax.ratePct)) {
      const label = tplTax.label?.trim() || `GST (${tplTax.ratePct}%)`;
      return {
        ...baseTaxSettings,
        configured: true,
        defaultRate: new Decimal(tplTax.ratePct).div(100).toFixed(),
        taxLabel: label,
        taxInclusive: Boolean(tplTax.inclusive),
        taxMode: /gst/i.test(label) ? 'gst' : 'flat',
      };
    }
    return baseTaxSettings;
  }

  /**
   * Renders quotation HTML using the workspace's active Canva/preset schema
   * in a single fast (<2ms) pass without any AI template scoring.
   */
  private async renderDocumentHtmlFast(
    ws: string,
    doc: QuoteDocument,
    explicitSchema?: WorkspaceQuoteTemplateSchema | null,
  ): Promise<{ html: string; templateName: string; orientation: 'portrait' | 'landscape' }> {
    if (explicitSchema) {
      const res = renderWorkspaceQuoteTemplateHtml(doc, explicitSchema);
      return { html: res.html, templateName: res.templateName, orientation: 'portrait' };
    }

    const active = this.workspaceTemplates ? await this.workspaceTemplates.getActiveTemplate(ws) : null;
    if (active && (doc.templateId === active.id || !/^(?:0[1-9]|1\d|20)-/.test(String(doc.templateId)))) {
      const res = renderWorkspaceQuoteTemplateHtml(doc, active);
      return { html: res.html, templateName: res.templateName, orientation: 'portrait' };
    }

    const catalogPreset = getCatalogPresetById(String(doc.templateId));
    if (catalogPreset) {
      const res = renderWorkspaceQuoteTemplateHtml(doc, catalogPreset.schema);
      return { html: res.html, templateName: res.templateName, orientation: 'portrait' };
    }

    if (active) {
      const res = renderWorkspaceQuoteTemplateHtml(doc, active);
      return { html: res.html, templateName: res.templateName, orientation: 'portrait' };
    }

    const legacy = renderQuoteDocumentHtml(doc);
    return {
      html: legacy.html,
      templateName: legacy.template.name,
      orientation: legacy.template.orientation,
    };
  }

  /* ------------------- Authoritative Line & Review Evaluation ------------ */

  private async evaluateLines(
    ws: string,
    effectiveAudience: Projection,
    buyerScope: string | null,
    currencyHint: string | null,
    rawLines: Array<{
      id?: string;
      ordinal: number;
      requirementText: string;
      rfqLineId: string | null;
      entityId: string | null;
      itemCode: string | null;
      itemTitle: string | null;
      itemKind: string;
      requestedQuantity: string | null;
      quotedQuantity: string | null;
      unit: string | null;
      billingBasis: string | null;
      location?: string | null;
      siteName?: string | null;
      shortfallResolution?: string | null;
      discountPct: number | string;
      excluded: boolean;
      excludedAcknowledged: boolean;
      overrideReason: string | null;
      unitPriceOverride?: string | null;
      currencyOverride?: string | null;
      requestedCode?: string | null;
      proposedCandidates?: ProposedCandidateRef[];
      requiredSpecs?: RequiredSpecConstraint[];
      acknowledgeSpecVariance?: boolean;
      metadata?: Record<string, unknown>;
    }>,
    taxSettings: WorkspaceTaxSettingsView,
    extraDeps?: {
      templateId?: string;
      templateVersion?: string;
      logoAssetHash?: string | null;
      freightCharge?: FreightChargeInput | null;
      orderDiscount?: OrderDiscountInput | null;
      additionalCharges?: AdditionalChargeInput[] | null;
      supplyType?: 'intrastate' | 'interstate' | 'ut' | 'export' | 'none' | null;
    },
  ) {
    const computed: ComputedLineRecord[] = [];
    const unresolved: UnresolvedDecisionItem[] = [];
    const dependencyVersions: Record<string, unknown> = {
      taxRevision: taxSettings.revision,
      taxConfigured: taxSettings.configured,
      taxRate: taxSettings.defaultRate,
      taxMode: taxSettings.taxMode,
      templateId: extraDeps?.templateId ?? null,
      templateVersion: extraDeps?.templateVersion ?? null,
      logoAssetHash: extraDeps?.logoAssetHash ?? null,
      lines: {} as Record<string, unknown>,
    };
    const lineDeps = dependencyVersions.lines as Record<string, unknown>;
    let detectedCurrency: string | null = currencyHint ?? taxSettings.defaultCurrency ?? null;
    const currenciesSeen = new Set<string>();

    // Pre-sum shared inventory pool demand across all non-excluded lines sharing (entityId, location)
    const pooledDemandByEntityLoc = new Map<string, Decimal>();
    for (const raw of rawLines) {
      if (raw.excluded || !raw.entityId) continue;
      const qtyStr = raw.quotedQuantity ?? raw.requestedQuantity ?? null;
      if (!qtyStr) continue;
      try {
        const qDec = new Decimal(qtyStr);
        if (qDec.gt(0)) {
          const loc = (raw.location ?? 'default').trim() || 'default';
          const poolKey = `${raw.entityId}|${loc}`;
          pooledDemandByEntityLoc.set(poolKey, (pooledDemandByEntityLoc.get(poolKey) ?? new Decimal(0)).plus(qDec));
        }
      } catch {
        // ignore
      }
    }

    // Batch-fetch stock snapshots AND live prices in PARALLEL (eliminates N+1 and halves latency!)
    const bulkStockItems = rawLines
      .filter((r) => !r.excluded && Boolean(r.entityId))
      .map((r) => {
        const loc = (r.location ?? 'default').trim() || 'default';
        const poolKey = `${r.entityId}|${loc}`;
        return {
          entityId: r.entityId!,
          location: loc,
          requestedQuantity: pooledDemandByEntityLoc.get(poolKey)?.toString() ?? r.quotedQuantity ?? r.requestedQuantity ?? null,
        };
      });
    const priceItems = rawLines
      .filter((r) => !r.excluded && Boolean(r.entityId))
      .map((r) => ({
        key: r.id ?? `ordinal:${r.ordinal}`,
        entityId: r.entityId!,
        quantity: r.quotedQuantity ?? r.requestedQuantity ?? null,
        buyerScope,
      }));
    const stockByPoolKey = new Map<string, Awaited<ReturnType<CommercialPricingService['getStockSnapshot']>>>();
    const priceByLineKey = new Map<
      string,
      Awaited<ReturnType<CommercialPricingService['resolveEntityPrice']>>
    >();

    const [snaps, bulkPriceRes] = await Promise.all([
      bulkStockItems.length > 0
        ? this.pricing.getStockSnapshotsBulk(ws, {
            projection: effectiveAudience,
            items: bulkStockItems,
          })
        : Promise.resolve([]),
      priceItems.length > 0 && typeof this.pricing.resolveEntityPricesBulk === 'function'
        ? this.pricing.resolveEntityPricesBulk(ws, {
            projection: effectiveAudience,
            items: priceItems,
          })
        : Promise.resolve(null),
    ]);

    for (const s of snaps) {
      stockByPoolKey.set(`${s.entityId}|${s.location}`, s);
    }
    if (bulkPriceRes instanceof Map) {
      for (const [k, v] of bulkPriceRes.entries()) priceByLineKey.set(k, v);
    } else if (Array.isArray(bulkPriceRes)) {
      // Compatibility with array-returning test doubles
      for (const item of priceItems) {
        const match = (bulkPriceRes as Array<{ entityId?: string }>).find((x) => x.entityId === item.entityId);
        if (match) priceByLineKey.set(item.key, match as never);
      }
    }
    // Fallback for any line not returned by a mock double
    for (const item of priceItems) {
      if (!priceByLineKey.has(item.key)) {
        const single = await this.pricing.resolveEntityPrice(ws, {
          entityId: item.entityId,
          projection: effectiveAudience,
          quantity: item.quantity,
          buyerScope: item.buyerScope,
        });
        priceByLineKey.set(item.key, single);
      }
    }

    for (const raw of rawLines) {
      const qtyStr = raw.quotedQuantity ?? raw.requestedQuantity ?? null;
      const qtyDec = qtyStr !== null && qtyStr !== '' ? new Decimal(qtyStr) : null;
      const discountPct = new Decimal(raw.discountPct ?? 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

      const lineLoc = (raw.location ?? 'default').trim() || 'default';
      if (raw.excluded) {
        computed.push({
          id: raw.id,
          ordinal: raw.ordinal,
          requirementText: raw.requirementText,
          rfqLineId: raw.rfqLineId,
          entityId: raw.entityId,
          itemCode: raw.itemCode,
          itemTitle: raw.itemTitle,
          itemKind: raw.itemKind,
          requestedQuantity: raw.requestedQuantity,
          quotedQuantity: qtyStr,
          unit: raw.unit,
          billingBasis: raw.billingBasis,
          unitPrice: null,
          currency: detectedCurrency,
          discountPct,
          lineSubtotal: null,
          stockStatus: 'excluded',
          stockQuantity: null,
          stockObservationId: null,
          stockBasis: null,
          stockIsStale: false,
          stockVerifiedAt: null,
          location: lineLoc,
          siteName: raw.siteName ?? null,
          shortfallResolution: raw.shortfallResolution ?? null,
          unitConflictReason: null,
          priceEvidenceId: null,
          sourceVersionId: null,
          excluded: true,
          excludedAcknowledged: raw.excludedAcknowledged,
          overrideReason: raw.overrideReason,
          gapReason: raw.overrideReason || 'Excluded from quote by reviewer',
          status: 'excluded',
          metadataJson: {},
        });
        if (!raw.excludedAcknowledged) {
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'exclusion_unacknowledged',
            severity: 'warning',
            message: `Line #${raw.ordinal} is excluded; acknowledge excluded items during confirmation.`,
          });
        }
        continue;
      }

      if (!raw.entityId) {
        const existingMeta = raw.metadata ?? {};
        // Quote-only custom line with explicit user-supplied price (never touches published catalog!)
        const rawUnitOverride =
          (raw as { unitPriceOverride?: string | null }).unitPriceOverride ??
          (typeof existingMeta.manualUnitPrice === 'string' ? existingMeta.manualUnitPrice : null) ??
          (typeof existingMeta.quoteOnlyUnitPrice === 'string' ? existingMeta.quoteOnlyUnitPrice : null);
        const rawCurOverride =
          (raw as { currencyOverride?: string | null }).currencyOverride ??
          (typeof existingMeta.manualCurrency === 'string' ? existingMeta.manualCurrency : null) ??
          (typeof existingMeta.quoteOnlyCurrency === 'string' ? existingMeta.quoteOnlyCurrency : null) ??
          'INR';
        const customStockStatus =
          typeof existingMeta.manualStockStatus === 'string' && existingMeta.manualStockStatus.trim()
            ? existingMeta.manualStockStatus.trim()
            : 'unknown';
        if (raw.itemKind === 'custom_item' && rawUnitOverride && qtyDec && qtyDec.gt(0)) {
          const customPrice = new Decimal(rawUnitOverride);
          const gross = customPrice.times(qtyDec);
          const net = gross.times(new Decimal(100).minus(discountPct)).dividedBy(100);
          currenciesSeen.add(rawCurOverride);
          if (!detectedCurrency) detectedCurrency = rawCurOverride;
          computed.push({
            id: raw.id,
            ordinal: raw.ordinal,
            requirementText: raw.requirementText,
            rfqLineId: raw.rfqLineId,
            entityId: null,
            itemCode: raw.itemCode ?? 'CUSTOM',
            itemTitle: raw.itemTitle ?? raw.requirementText,
            itemKind: 'custom_item',
            requestedQuantity: raw.requestedQuantity,
            quotedQuantity: qtyStr,
            unit: raw.unit ?? 'pcs',
            billingBasis: raw.billingBasis ?? 'per_unit',
            unitPrice: customPrice.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            currency: rawCurOverride,
            discountPct,
            lineSubtotal: net.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            stockStatus: customStockStatus,
            stockQuantity: null,
            stockObservationId: null,
            stockBasis: null,
            stockIsStale: false,
            stockVerifiedAt: null,
            location: lineLoc,
            siteName: raw.siteName ?? null,
            shortfallResolution: null,
            unitConflictReason: null,
            priceEvidenceId: null,
            sourceVersionId: null,
            excluded: false,
            excludedAcknowledged: false,
            overrideReason: raw.overrideReason ?? 'Quote-only custom item supplied in conversation',
            gapReason: null,
            status: 'verified',
            metadataJson: {
              ...existingMeta,
              quoteOnly: true,
              quoteOnlyUnitPrice: customPrice.toFixed(2),
              quoteOnlyCurrency: rawCurOverride,
            },
          });
          continue;
        }

        const proposedCandidates =
          raw.proposedCandidates ??
          (Array.isArray(existingMeta.proposedCandidates)
            ? (existingMeta.proposedCandidates as ProposedCandidateRef[])
            : []);
        const requestedCode =
          raw.requestedCode ??
          (typeof existingMeta.requestedCode === 'string' ? existingMeta.requestedCode : raw.itemCode ?? null);
        const rfqResultStatus =
          typeof existingMeta.rfqResultStatus === 'string' ? existingMeta.rfqResultStatus : null;
        const substitutionPending = proposedCandidates.length > 0;
        const topProposed = proposedCandidates[0] ?? null;

        let gapCode = 'offering_unmatched';
        let gapMessage = `Line #${raw.ordinal} ("${raw.requirementText.slice(0, 60)}") has no matched offering. Select an offering or exclude it.`;
        let gapReason = 'No verified catalog offering selected for this line.';
        let lineStatus: QuoteLineStatus = 'unresolved';

        if (rfqResultStatus === 'pending') {
          gapCode = 'rfq_line_pending';
          gapReason = 'RFQ line is still being processed by the worker.';
          gapMessage = `Line #${raw.ordinal} ("${raw.requirementText.slice(0, 60)}") is still pending verification.`;
          lineStatus = 'needs_decision';
        } else if (rfqResultStatus === 'failed') {
          gapCode = 'rfq_line_failed';
          gapReason = 'RFQ line lookup failed and requires retry or manual resolution.';
          gapMessage = `Line #${raw.ordinal} ("${raw.requirementText.slice(0, 60)}") failed retrieval; retry or resolve manually.`;
          lineStatus = 'needs_decision';
        } else if (substitutionPending && topProposed) {
          gapCode = 'substitution_unaccepted';
          gapReason = requestedCode
            ? `Requested "${requestedCode}" was not found; proposed alternative ${topProposed.code} (${topProposed.title}) requires explicit acceptance.`
            : `Proposed candidate ${topProposed.code} (${topProposed.title}) requires explicit confirmation.`;
          gapMessage = `Line #${raw.ordinal}: ${gapReason}`;
          lineStatus = 'needs_decision';
        }

        computed.push({
          id: raw.id,
          ordinal: raw.ordinal,
          requirementText: raw.requirementText,
          rfqLineId: raw.rfqLineId,
          entityId: null,
          itemCode: requestedCode,
          itemTitle: raw.itemTitle ?? null,
          itemKind: raw.itemKind,
          requestedQuantity: raw.requestedQuantity,
          quotedQuantity: qtyStr,
          unit: raw.unit,
          billingBasis: raw.billingBasis,
          unitPrice: null,
          currency: null,
          discountPct,
          lineSubtotal: null,
          stockStatus: 'unknown',
          stockQuantity: null,
          stockObservationId: null,
          stockBasis: null,
          stockIsStale: false,
          stockVerifiedAt: null,
          location: lineLoc,
          siteName: raw.siteName ?? null,
          shortfallResolution: raw.shortfallResolution ?? null,
          unitConflictReason: null,
          priceEvidenceId: null,
          sourceVersionId: null,
          excluded: false,
          excludedAcknowledged: false,
          overrideReason: raw.overrideReason,
          gapReason,
          status: lineStatus,
          metadataJson: {
            ...existingMeta,
            requestedCode,
            proposedCandidates,
            substitutionPending,
            ...(raw.requiredSpecs?.length ? { requiredSpecs: raw.requiredSpecs } : {}),
          },
        });
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: gapCode,
          severity: 'blocking',
          message: gapMessage,
        });
        continue;
      }

      const lineKey = raw.id ?? `ordinal:${raw.ordinal}`;
      const priceRes =
        priceByLineKey.get(lineKey) ??
        (await this.pricing.resolveEntityPrice(ws, {
          entityId: raw.entityId,
          projection: effectiveAudience,
          quantity: qtyStr,
          buyerScope,
        }));
      const stockSnap = stockByPoolKey.get(`${raw.entityId}|${lineLoc}`) ?? null;

      if (!priceRes.entity) {
        computed.push({
          id: raw.id,
          ordinal: raw.ordinal,
          requirementText: raw.requirementText,
          rfqLineId: raw.rfqLineId,
          entityId: raw.entityId,
          itemCode: raw.itemCode,
          itemTitle: raw.itemTitle,
          itemKind: raw.itemKind,
          requestedQuantity: raw.requestedQuantity,
          quotedQuantity: qtyStr,
          unit: raw.unit,
          billingBasis: raw.billingBasis,
          unitPrice: null,
          currency: null,
          discountPct,
          lineSubtotal: null,
          stockStatus: 'unknown',
          stockQuantity: null,
          stockObservationId: null,
          stockBasis: null,
          stockIsStale: false,
          stockVerifiedAt: null,
          location: lineLoc,
          siteName: raw.siteName ?? null,
          shortfallResolution: raw.shortfallResolution ?? null,
          unitConflictReason: null,
          priceEvidenceId: null,
          sourceVersionId: null,
          excluded: false,
          excludedAcknowledged: false,
          overrideReason: raw.overrideReason,
          gapReason: 'Offering is no longer active or visible in the selected audience scope.',
          status: 'unresolved',
          metadataJson: { visibilityRevoked: true },
        });
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'visibility_revoked',
          severity: 'blocking',
          message: `Line #${raw.ordinal} offering is no longer available in ${effectiveAudience} scope.`,
        });
        continue;
      }

      const entity = priceRes.entity;
      const lineMeta = (raw.metadata ?? {}) as Record<string, unknown>;
      const manualUnitPrice =
        (raw as { unitPriceOverride?: string | null }).unitPriceOverride ??
        (typeof lineMeta.manualUnitPrice === 'string' && lineMeta.manualUnitPrice.trim()
          ? lineMeta.manualUnitPrice.trim()
          : null);
      const manualCurrency =
        (raw as { currencyOverride?: string | null }).currencyOverride ??
        (typeof lineMeta.manualCurrency === 'string' && lineMeta.manualCurrency.trim()
          ? lineMeta.manualCurrency.trim()
          : null);
      const manualItemTitle =
        typeof lineMeta.manualItemTitle === 'string' && lineMeta.manualItemTitle.trim()
          ? lineMeta.manualItemTitle.trim()
          : null;
      const manualItemCode =
        lineMeta.manualItemCode !== undefined ? (lineMeta.manualItemCode as string | null) : undefined;
      const manualStockStatus =
        typeof lineMeta.manualStockStatus === 'string' && lineMeta.manualStockStatus.trim()
          ? lineMeta.manualStockStatus.trim()
          : null;

      let unitPrice: string | null = null;
      let catalogUnitPrice: string | null = priceRes.status === 'resolved' ? priceRes.effectiveAmount : null;
      let priceOverridden = false;
      let currency: string | null = null;
      let billingBasis: string | null = raw.billingBasis ?? null;
      let priceEvidenceId: string | null = null;
      let gapReason: string | null = null;
      let status: QuoteLineStatus = 'verified';

      if (manualUnitPrice !== null) {
        unitPrice = new Decimal(manualUnitPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
        priceOverridden =
          catalogUnitPrice === null || !new Decimal(unitPrice).equals(new Decimal(catalogUnitPrice));
        currency =
          manualCurrency ??
          (priceRes.status === 'resolved' ? priceRes.chosen.currency : null) ??
          currencyHint ??
          'INR';
        billingBasis = (priceRes.status === 'resolved' ? priceRes.chosen.basis : null) ?? billingBasis ?? 'per_unit';
        priceEvidenceId = priceRes.status === 'resolved' ? priceRes.chosen.evidenceId : null;
        if (currency) {
          currenciesSeen.add(currency);
          if (!detectedCurrency) detectedCurrency = currency;
        }
      } else if (priceRes.status === 'resolved') {
        unitPrice = priceRes.effectiveAmount;
        catalogUnitPrice = priceRes.effectiveAmount;
        currency = priceRes.chosen.currency;
        billingBasis = priceRes.chosen.basis ?? billingBasis;
        priceEvidenceId = priceRes.chosen.evidenceId;
        if (currency) {
          currenciesSeen.add(currency);
          if (!detectedCurrency) detectedCurrency = currency;
        }
      } else if (priceRes.status === 'stale') {
        gapReason = priceRes.reason ?? 'Published price is stale and must be refreshed before quoting.';
        status = 'needs_decision';
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'price_stale',
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): ${gapReason}`,
        });
      } else if (priceRes.status === 'ineligible') {
        gapReason = priceRes.reason ?? 'No eligible price for this buyer scope / quantity / date.';
        status = 'needs_decision';
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: `price_${priceRes.reasonCode ?? 'ineligible'}`,
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): ${gapReason}`,
        });
      } else if (priceRes.status === 'conflicting') {
        gapReason = priceRes.reason ?? 'Multiple conflicting published prices exist.';
        status = 'needs_decision';
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'price_conflicting',
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): ${gapReason}`,
        });
      } else {
        gapReason = 'No published price found for this offering.';
        status = 'needs_decision';
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'price_missing',
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): No published price is available.`,
        });
      }

      if (!qtyDec || qtyDec.lte(0)) {
        status = 'needs_decision';
        gapReason = gapReason ?? 'Quantity must be greater than zero to quote this line.';
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'quantity_missing',
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): Specify a positive quantity or exclude the line.`,
        });
      }

      // Detect title vs structured price basis unit conflict (e.g. RFT in title vs per_unit price basis)
      const unitConflictReason = detectTitleBasisUnitConflict(entity.title, billingBasis, raw.unit);
      if (unitConflictReason) {
        status = 'needs_decision';
        gapReason = gapReason ?? unitConflictReason;
        unresolved.push({
          lineId: raw.id ?? `ordinal:${raw.ordinal}`,
          ordinal: raw.ordinal,
          code: 'unit_conflict',
          severity: 'blocking',
          message: `Line #${raw.ordinal} (${entity.code}): ${unitConflictReason}`,
        });
      }

      // Recheck hard technical specifications even AFTER explicit replacement acceptance (Phase 1.3)!
      const requiredSpecs =
        raw.requiredSpecs ??
        (Array.isArray(raw.metadata?.requiredSpecs) ? (raw.metadata.requiredSpecs as RequiredSpecConstraint[]) : []);
      const ackSpecVariance = Boolean(raw.acknowledgeSpecVariance ?? raw.metadata?.acknowledgeSpecVariance);
      let specMismatchReasons: string[] = [];
      if (requiredSpecs.length > 0 && !ackSpecVariance && typeof this.retrieval?.getEntitySnapshot === 'function') {
        const snap = await this.retrieval.getEntitySnapshot(ws, entity.entityId, effectiveAudience);
        specMismatchReasons = evaluateRequiredSpecsAgainstFacts(requiredSpecs, snap?.facts ?? []);
        if (specMismatchReasons.length > 0) {
          status = 'needs_decision';
          gapReason = gapReason ?? specMismatchReasons[0];
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'specification_mismatch',
            severity: 'blocking',
            message: `Line #${raw.ordinal} (${entity.code}): ${specMismatchReasons.join(' ')}`,
          });
        }
      }

      // Evaluate stock status against POOLED demand & freshness policy (Section 2, 4, 10):
      // A stale snapshot MUST NEVER yield `verified_sufficient`!
      const pooledDemand = pooledDemandByEntityLoc.get(`${entity.entityId}|${lineLoc}`) ?? qtyDec;
      let stockStatus = 'unknown';
      let stockQuantity: string | null = null;
      let stockObservationId: string | null = null;
      const stockBasis = stockSnap?.basis ?? null;
      const stockIsStale = Boolean(stockSnap?.isStale);
      const stockVerifiedAt = stockSnap?.verifiedAt ?? null;

      if (stockSnap && stockSnap.availableQuantity !== null) {
        stockQuantity = stockSnap.availableQuantity;
        stockObservationId = stockSnap.observationId;
        const have = new Decimal(stockSnap.availableQuantity);
        if (stockSnap.erpConflictFlagged) {
          stockStatus = 'conflict_erp';
          if (status === 'verified') status = 'conditional';
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'stock_erp_conflict',
            severity: 'warning',
            message: `Line #${raw.ordinal} (${entity.code}): Manual stock (${stockSnap.availableQuantity}) conflicts with ERP stock (${stockSnap.erpAuthoritativeQuantity ?? 'unknown'}).`,
          });
        } else if (stockSnap.isStale) {
          stockStatus = 'stale';
          if (status === 'verified') status = 'conditional';
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'stock_stale',
            severity: 'warning',
            message: `Line #${raw.ordinal} (${entity.code}): Stock verification (${stockSnap.availableQuantity} ${stockSnap.unit}) is stale (older than ${stockSnap.freshnessHours}h); re-verify or proceed conditionally.`,
          });
        } else if (stockSnap.basis === 'physical_on_hand') {
          stockStatus = 'on_hand_only';
          if (status === 'verified') status = 'conditional';
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'stock_on_hand_only',
            severity: 'warning',
            message: `Line #${raw.ordinal} (${entity.code}): Only physical on-hand stock (${stockSnap.availableQuantity}) is recorded; verify sellable stock.`,
          });
        } else if (pooledDemand && have.lt(pooledDemand)) {
          stockStatus = 'insufficient';
          if (status === 'verified') status = 'conditional';
          const shortBy = pooledDemand.minus(have).toString();
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'stock_insufficient',
            severity: 'warning',
            message: `Line #${raw.ordinal} (${entity.code}): ${pooledDemand.toString()} requested across pool, ${stockSnap.availableQuantity} available (${shortBy} short).`,
          });
        } else {
          stockStatus = 'verified_sufficient';
        }
      } else if (entity.kind === 'service_offering') {
        // Service offerings never prompt for physical warehouse inventory (Phase 5)
        stockStatus = 'service_not_applicable';
      } else {
        stockStatus = 'unverified';
        if (entity.kind === 'product_variant' && status === 'verified') {
          status = 'conditional';
          unresolved.push({
            lineId: raw.id ?? `ordinal:${raw.ordinal}`,
            ordinal: raw.ordinal,
            code: 'stock_unverified',
            severity: 'warning',
            message: `Line #${raw.ordinal} (${entity.code}): Stock is unverified; record stock verification or proceed conditionally.`,
          });
        }
      }

      if (manualStockStatus) {
        stockStatus = manualStockStatus;
      }

      const lineDiscountAmount =
        typeof lineMeta.discountAmount === 'string' && lineMeta.discountAmount.trim()
          ? lineMeta.discountAmount.trim()
          : null;
      const lineTaxRatePct =
        lineMeta.taxRatePct !== undefined && lineMeta.taxRatePct !== null && String(lineMeta.taxRatePct).trim() !== ''
          ? Number(lineMeta.taxRatePct)
          : null;
      const lineHsnSacCode =
        typeof lineMeta.hsnSacCode === 'string' && lineMeta.hsnSacCode.trim()
          ? lineMeta.hsnSacCode.trim().toUpperCase()
          : null;

      const canonicalAmt = computeCanonicalLineAmounts({
        unitPrice,
        quotedQuantity: qtyStr,
        discountPct,
        discountAmount: lineDiscountAmount,
      });
      const lineSubtotal = canonicalAmt.lineSubtotal;
      const resolvedUnit = raw.unit ?? (stockSnap ? stockSnap.unit : null);
      const resolvedCode = manualItemCode !== undefined ? manualItemCode : entity.code;
      const resolvedTitle = manualItemTitle ?? entity.title;

      const depKey = `ordinal:${raw.ordinal}`;
      lineDeps[depKey] = {
        entityId: entity.entityId,
        code: resolvedCode ?? entity.code,
        unitPrice,
        currency,
        unit: resolvedUnit,
        location: lineLoc,
        priceEvidenceId,
        stockQuantity,
        stockStatus,
        stockBasis,
        stockIsStale,
        stockVerifiedAt,
        stockObservationId,
        stockRevision: stockSnap ? stockSnap.revision : null,
      };

      computed.push({
        id: raw.id,
        ordinal: raw.ordinal,
        requirementText: raw.requirementText,
        rfqLineId: raw.rfqLineId,
        entityId: entity.entityId,
        itemCode: resolvedCode,
        itemTitle: resolvedTitle,
        itemKind: entity.kind,
        requestedQuantity: raw.requestedQuantity,
        quotedQuantity: qtyStr,
        unit: resolvedUnit,
        billingBasis,
        unitPrice,
        currency,
        discountPct,
        lineSubtotal,
        stockStatus,
        stockQuantity,
        stockObservationId,
        stockBasis,
        stockIsStale,
        stockVerifiedAt,
        location: lineLoc,
        siteName: raw.siteName ?? null,
        shortfallResolution: raw.shortfallResolution ?? null,
        unitConflictReason,
        priceEvidenceId,
        sourceVersionId: entity.sourceVersionId,
        excluded: false,
        excludedAcknowledged: false,
        overrideReason: raw.overrideReason,
        gapReason,
        status,
        metadataJson: {
          ...(raw.metadata ?? {}),
          ...(catalogUnitPrice !== null ? { catalogUnitPrice } : {}),
          priceOverridden,
          ...(lineDiscountAmount !== null ? { discountAmount: lineDiscountAmount } : {}),
          ...(lineTaxRatePct !== null && Number.isFinite(lineTaxRatePct) ? { taxRatePct: lineTaxRatePct } : {}),
          ...(lineHsnSacCode !== null ? { hsnSacCode: lineHsnSacCode } : {}),
          stockSourceKind: stockSnap ? stockSnap.sourceKind : null,
          stockVerifiedAt,
          stockIsStale,
          stockBasis,
          pooledDemand: pooledDemand ? pooledDemand.toString() : null,
          ...(requiredSpecs.length > 0 ? { requiredSpecs } : {}),
          ...(ackSpecVariance ? { acknowledgeSpecVariance: true } : {}),
          ...(specMismatchReasons.length > 0 ? { specMismatchReasons } : {}),
        },
      });
    }

    if (currenciesSeen.size > 1) {
      unresolved.push({
        lineId: 'review',
        ordinal: 0,
        code: 'mixed_currencies',
        severity: 'blocking',
        message: `Lines contain multiple currencies (${[...currenciesSeen].join(', ')}). Quote each currency separately or exclude mismatched lines.`,
      });
    }

    const freightCharge = extraDeps?.freightCharge ?? null;
    if (freightCharge?.mode === 'unresolved') {
      unresolved.push({
        lineId: 'review',
        ordinal: 0,
        code: 'freight_unresolved',
        severity: 'blocking',
        message: 'Delivery/freight charge inclusion or amount is unresolved; confirm before finalizing totals.',
      });
    }

    const includedPriced = computed.filter((l) => !l.excluded && l.unitPrice !== null && l.quotedQuantity !== null && Number(l.quotedQuantity) > 0);
    const totals = computeCommercialTotals(
      includedPriced.map((l) => {
        const lm = (l.metadataJson ?? {}) as Record<string, unknown>;
        return {
          lineId: l.id ?? `ordinal:${l.ordinal}`,
          quantity: l.quotedQuantity,
          unitPrice: l.unitPrice,
          discountPct: l.discountPct,
          discountAmount: typeof lm.discountAmount === 'string' ? lm.discountAmount : null,
          taxRatePct:
            typeof lm.taxRatePct === 'number' || typeof lm.taxRatePct === 'string' ? lm.taxRatePct : null,
          hsnSacCode: typeof lm.hsnSacCode === 'string' ? lm.hsnSacCode : null,
          catalogUnitPrice: typeof lm.catalogUnitPrice === 'string' ? lm.catalogUnitPrice : null,
          priceOverridden: Boolean(lm.priceOverridden),
          currency: l.currency ?? detectedCurrency,
          excluded: false,
        };
      }),
      {
        configured: taxSettings.configured,
        defaultRate: taxSettings.defaultRate,
        taxLabel: taxSettings.taxLabel,
        taxInclusive: taxSettings.taxInclusive,
        taxMode: taxSettings.taxMode,
        supplyType: extraDeps?.supplyType ?? null,
      },
      freightCharge,
      extraDeps?.orderDiscount ?? null,
      extraDeps?.additionalCharges ?? null,
    );

    const hasBlocking = unresolved.some((u) => u.severity === 'blocking');
    const reviewStatus: QuoteReviewStatus =
      computed.filter((l) => !l.excluded).length === 0 || hasBlocking ? 'AWAITING_DECISIONS' : 'READY_FOR_REVIEW';

    return {
      lines: computed,
      unresolved,
      totals,
      currency: detectedCurrency,
      dependencyVersions,
      reviewStatus,
    };
  }

  /* ------------------- Create Quote Review ------------------------------- */

  async createReview(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    input: z.infer<typeof createQuoteReviewSchema>,
    canViewAll = false,
    opts?: { skipThreadAccessCheck?: boolean },
  ) {
    if (input.threadId && !opts?.skipThreadAccessCheck) {
      await assertConversationThreadAccess(this.database, ws, input.threadId, { userId, canViewAll }, 'write');
    }
    let rfqCarriedFacts: {
      buyerName?: string | null;
      buyerContactName?: string | null;
      buyerPhone?: string | null;
      buyerEmail?: string | null;
      buyerAddress?: string | null;
      buyerTaxId?: string | null;
      freightCharge?: FreightChargeInput | null;
      paymentTerms?: string | null;
    } | null = null;

    if (input.rfqJobId) {
      const rfqOwner = await this.database.withTenant(ws, (tx) =>
        one<{ created_by: string | null; thread_id: string | null; manifest: Record<string, unknown> | null }>(
          tx,
          sql`SELECT created_by, thread_id, manifest FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${input.rfqJobId}`,
        ),
      );
      if (!rfqOwner) throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
      if (rfqOwner.created_by !== userId) {
        if (canViewAll) {
          throw apiError(
            HttpStatus.FORBIDDEN,
            'rfq_read_only',
            'You have read-only visibility into teammate RFQ jobs.',
          );
        }
        throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
      }
      // Server-side RFQ thread verification (Section 6.1): reject cross-thread spoofing,
      // and bind to the RFQ's originating thread when present without silently hijacking standalone RFQ center jobs.
      if (input.threadId && rfqOwner.thread_id && input.threadId !== rfqOwner.thread_id) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'rfq_thread_mismatch',
          'RFQ job belongs to a different conversation thread.',
        );
      }
      if (!input.threadId && rfqOwner.thread_id) {
        input.threadId = rfqOwner.thread_id;
      }

      // Idempotent RFQ -> Quote Review handoff: reuse active non-cancelled review for the same rfqJobId
      if (!input.lines?.length) {
        const existingReview = await this.database.withTenant(ws, (tx) =>
          one<{ id: string }>(
            tx,
            sql`SELECT id FROM quote_reviews
                WHERE workspace_id = ${ws}
                  AND rfq_job_id = ${input.rfqJobId}
                  AND created_by = ${userId}
                  AND status <> 'CANCELLED'
                ORDER BY created_at DESC
                LIMIT 1`,
          ),
        );
        if (existingReview) {
          return this.getReview(ws, existingReview.id, effectiveAudience, { userId, canViewAll });
        }
      }

      const mf = (rfqOwner.manifest?.messageFacts ?? null) as Record<string, unknown> | null;
      const di = (rfqOwner.manifest?.documentIntelligence ?? null) as Record<string, unknown> | null;
      const diClient =
        typeof di?.clientName === 'string' && di.clientName.trim() ? di.clientName.trim() : null;
      const diPhone =
        Array.isArray(di?.phones) && typeof di.phones[0] === 'string' ? di.phones[0] : null;
      const diEmail =
        Array.isArray(di?.emails) && typeof di.emails[0] === 'string' ? di.emails[0] : null;
      const diGstin =
        Array.isArray(di?.gstins) && typeof di.gstins[0] === 'string' ? di.gstins[0] : null;
      if (mf || di) {
        rfqCarriedFacts = {
          buyerName: (typeof mf?.buyerName === 'string' ? mf.buyerName : null) ?? diClient,
          buyerContactName: typeof mf?.buyerContactName === 'string' ? mf.buyerContactName : null,
          buyerPhone: (typeof mf?.buyerPhone === 'string' ? mf.buyerPhone : null) ?? diPhone,
          buyerEmail: (typeof mf?.buyerEmail === 'string' ? mf.buyerEmail : null) ?? diEmail,
          buyerAddress: typeof mf?.buyerAddress === 'string' ? mf.buyerAddress : null,
          buyerTaxId: (typeof mf?.buyerTaxId === 'string' ? mf.buyerTaxId : null) ?? diGstin,
          freightCharge: (mf?.freightCharge as FreightChargeInput | null | undefined) ?? null,
          paymentTerms: typeof mf?.paymentTerms === 'string' ? mf.paymentTerms : null,
        };
      }
    }
    const taxSettings = await this.pricing.getTaxSettings(ws);
    const seedLines: Array<{
      ordinal: number;
      requirementText: string;
      rfqLineId: string | null;
      entityId: string | null;
      itemCode: string | null;
      itemTitle: string | null;
      itemKind: string;
      requestedQuantity: string | null;
      quotedQuantity: string | null;
      unit: string | null;
      billingBasis: string | null;
      location: string;
      siteName: string | null;
      shortfallResolution: string | null;
      discountPct: number;
      excluded: boolean;
      excludedAcknowledged: boolean;
      overrideReason: string | null;
      unitPriceOverride?: string | null;
      currencyOverride?: string | null;
      requestedCode?: string | null;
      proposedCandidates?: ProposedCandidateRef[];
      requiredSpecs?: RequiredSpecConstraint[];
      acknowledgeSpecVariance?: boolean;
      metadata?: Record<string, unknown>;
    }> = [];

    if (input.rfqJobId) {
      const rfqLines = await this.database.withTenant(ws, (tx) =>
        q<{
          line_id: string;
          line_ordinal: number;
          raw_text: string;
          extracted_code: string | null;
          extracted_description: string;
          quantity: string | null;
          unit: string | null;
          shared_heading: string | null;
          conditions: Record<string, unknown> | null;
          source_coordinates: Record<string, unknown> | null;
          result_revision: number | null;
          result_status: string | null;
          route_used: string | null;
          verdict: string | null;
          missing_data: string[] | null;
          next_action: string | null;
          evidence_refs: unknown[] | null;
          candidates: Array<{ entityId?: string; code?: string; title?: string; score?: number }> | null;
          candidate_entity_id: string | null;
          candidate_code: string | null;
          candidate_title: string | null;
          entity_kind: string | null;
          commercial_summary: Record<string, unknown> | null;
        }>(
          tx,
          sql`WITH latest AS (
                SELECT DISTINCT ON (rfq_line_id) *
                FROM rfq_line_results
                WHERE workspace_id = ${ws} AND rfq_job_id = ${input.rfqJobId}
                ORDER BY rfq_line_id, revision DESC
              )
              SELECT l.id AS line_id, l.line_ordinal, l.raw_text, l.extracted_code, l.extracted_description,
                     l.quantity, l.unit, l.shared_heading, l.conditions, l.source_coordinates,
                     r.revision AS result_revision, r.status AS result_status, r.route_used, r.verdict,
                     r.missing_data, r.next_action, r.evidence_refs, r.candidates,
                     r.candidate_entity_id, r.candidate_code, r.candidate_title,
                     e.entity_kind, r.commercial_summary
              FROM rfq_lines l
              LEFT JOIN latest r ON r.rfq_line_id = l.id
              LEFT JOIN knowledge_entities e ON e.workspace_id = l.workspace_id AND e.id = r.candidate_entity_id
              WHERE l.workspace_id = ${ws} AND l.rfq_job_id = ${input.rfqJobId}
              ORDER BY l.line_ordinal ASC`,
        ),
      );
      for (const r of rfqLines) {
        const excluded = Boolean(r.commercial_summary?.excluded);
        const autoAccepted = !excluded && isRfqLineResultAutoAccepted(r);
        // Build deduplicated proposed candidates list for any unaccepted suggestion
        const proposedMap = new Map<string, ProposedCandidateRef>();
        if (r.candidate_entity_id && r.candidate_code && r.candidate_title) {
          proposedMap.set(r.candidate_entity_id, {
            entityId: r.candidate_entity_id,
            code: r.candidate_code,
            title: r.candidate_title,
            route: r.route_used ?? undefined,
            reason: r.next_action ?? undefined,
          });
        }
        for (const c of r.candidates ?? []) {
          if (c.entityId && c.code && c.title && !proposedMap.has(c.entityId)) {
            proposedMap.set(c.entityId, {
              entityId: c.entityId,
              code: c.code,
              title: c.title,
              score: c.score,
              route: r.route_used ?? undefined,
            });
          }
        }
        const proposedCandidates = autoAccepted ? [] : [...proposedMap.values()];
        const provenanceMeta: Record<string, unknown> = {
          requestedCode: r.extracted_code,
          requestedDescription: r.extracted_description || r.raw_text,
          sourceLineId: r.line_id,
          sourceLineRevision: r.result_revision ?? 1,
          sourceCoordinates: r.source_coordinates ?? null,
          sharedHeading: r.shared_heading ?? null,
          conditions: r.conditions ?? {},
          rfqResultStatus: r.result_status ?? 'pending',
          rfqVerdict: r.verdict ?? 'pending',
          rfqRouteUsed: r.route_used ?? null,
          rfqMissingData: r.missing_data ?? [],
          rfqNextAction: r.next_action ?? null,
          rfqEvidenceRefs: r.evidence_refs ?? [],
          proposedCandidates,
          substitutionPending: !autoAccepted && proposedCandidates.length > 0,
          acceptedSubstitution:
            autoAccepted && r.route_used === 'human_override' && r.commercial_summary?.acceptedBy
              ? {
                  proposedEntityId: r.candidate_entity_id,
                  requestedCode: r.extracted_code,
                  sourceLineId: r.line_id,
                  sourceLineRevision: r.result_revision ?? 1,
                  acceptedBy: r.commercial_summary.acceptedBy,
                  acceptedAt: r.commercial_summary.acceptedAt ?? null,
                }
              : null,
        };

        seedLines.push({
          ordinal: r.line_ordinal,
          requirementText: r.extracted_description || r.raw_text,
          rfqLineId: r.line_id,
          entityId: autoAccepted ? r.candidate_entity_id : null,
          requestedCode: r.extracted_code,
          itemCode: autoAccepted ? (r.candidate_code ?? r.extracted_code) : r.extracted_code,
          itemTitle: autoAccepted ? r.candidate_title : null,
          itemKind: r.entity_kind ?? 'product_variant',
          requestedQuantity: r.quantity,
          quotedQuantity: r.quantity,
          unit: r.unit,
          billingBasis: typeof r.commercial_summary?.basis === 'string' ? r.commercial_summary.basis : null,
          location: 'default',
          siteName: typeof r.commercial_summary?.siteName === 'string' ? r.commercial_summary.siteName : null,
          shortfallResolution: null,
          discountPct:
            typeof r.conditions?.discountPct === 'number' && Number.isFinite(r.conditions.discountPct)
              ? r.conditions.discountPct
              : 0,
          excluded,
          excludedAcknowledged: excluded,
          overrideReason: excluded ? 'Excluded during RFQ review' : null,
          proposedCandidates,
          metadata: {
            ...provenanceMeta,
            ...(typeof r.conditions?.taxRatePct === 'number' ? { taxRatePct: r.conditions.taxRatePct } : {}),
            ...(typeof r.conditions?.hsnSacCode === 'string' ? { hsnSacCode: r.conditions.hsnSacCode } : {}),
          },
        });
      }
    }

    if (input.lines?.length) {
      const startOrd = seedLines.length;
      input.lines.forEach((l, idx) => {
        const hasPendingSub = !l.entityId && Boolean(l.proposedCandidates?.length);
        const acceptedSub =
          l.entityId && l.acceptSubstitution && l.acceptSubstitution.proposedEntityId === l.entityId
            ? {
                proposedEntityId: l.entityId,
                requestedCode: l.requestedCode ?? l.itemCode ?? null,
                sourceLineId: l.rfqLineId ?? null,
                sourceLineRevision: l.acceptSubstitution.sourceLineRevision ?? 1,
                acceptedBy: userId,
                acceptedAt: new Date().toISOString(),
                reason: l.acceptSubstitution.reason ?? null,
              }
            : null;
        seedLines.push({
          ordinal: startOrd + idx + 1,
          requirementText: l.requirementText,
          rfqLineId: l.rfqLineId ?? null,
          entityId: l.entityId ?? null,
          requestedCode: l.requestedCode ?? l.itemCode ?? null,
          itemCode: l.itemCode ?? null,
          itemTitle: l.itemTitle ?? null,
          itemKind: l.itemKind ?? 'product_variant',
          requestedQuantity: l.requestedQuantity ?? null,
          quotedQuantity: l.quotedQuantity ?? l.requestedQuantity ?? null,
          unit: l.unit ?? null,
          billingBasis: l.billingBasis ?? null,
          location: l.location ?? 'default',
          siteName: l.siteName ?? null,
          shortfallResolution: l.shortfallResolution ?? null,
          discountPct: l.discountPct ?? 0,
          unitPriceOverride: l.unitPriceOverride ?? null,
          currencyOverride: l.currencyOverride ?? null,
          excluded: l.excluded ?? false,
          excludedAcknowledged: l.excludedAcknowledged ?? false,
          overrideReason: l.overrideReason ?? null,
          proposedCandidates: l.proposedCandidates ?? [],
          requiredSpecs: l.requiredSpecs,
          acknowledgeSpecVariance: l.acknowledgeSpecVariance,
          metadata: {
            requestedCode: l.requestedCode ?? l.itemCode ?? null,
            proposedCandidates: l.proposedCandidates ?? [],
            substitutionPending: hasPendingSub,
            acceptedSubstitution: acceptedSub,
            ...(l.discountAmount ? { discountAmount: l.discountAmount } : {}),
            ...(l.taxRatePct !== undefined && l.taxRatePct !== null ? { taxRatePct: l.taxRatePct } : {}),
            ...(l.hsnSacCode ? { hsnSacCode: l.hsnSacCode.toUpperCase() } : {}),
            ...(l.unitPriceOverride ? { manualUnitPrice: l.unitPriceOverride } : {}),
            ...(l.currencyOverride ? { manualCurrency: l.currencyOverride } : {}),
            ...(l.requiredSpecs?.length ? { requiredSpecs: l.requiredSpecs } : {}),
            ...(l.acknowledgeSpecVariance ? { acknowledgeSpecVariance: true } : {}),
          },
        });
      });
    }

    // Resolve workspace active template first (cached 0ms) so template taxDefaults apply seamlessly
    const [templatePick, sellerProfileForCreate] = await Promise.all([
      this.resolveWorkspaceTemplateSelection(ws, input.templateId ?? null, {
        preferWorkspaceActive: !input.templateId,
      }),
      this.resolveSellerProfile(ws),
    ]);
    const initialDocConfig =
      ((input.terms as { documentConfig?: QuoteDocumentConfig | null } | undefined)?.documentConfig ?? null);
    const effectiveTaxSettings = this.resolveEffectiveTaxSettings(
      taxSettings,
      initialDocConfig,
      templatePick.schema,
    );

    const resolvedBuyerName = input.buyerName ?? rfqCarriedFacts?.buyerName ?? null;
    const resolvedBuyerDetails = {
      ...(rfqCarriedFacts?.buyerContactName ? { contactName: rfqCarriedFacts.buyerContactName } : {}),
      ...(rfqCarriedFacts?.buyerPhone ? { phone: rfqCarriedFacts.buyerPhone } : {}),
      ...(rfqCarriedFacts?.buyerEmail ? { email: rfqCarriedFacts.buyerEmail } : {}),
      ...(rfqCarriedFacts?.buyerAddress ? { address: rfqCarriedFacts.buyerAddress } : {}),
      ...(rfqCarriedFacts?.buyerTaxId ? { taxId: rfqCarriedFacts.buyerTaxId } : {}),
      ...(input.buyerDetails ?? {}),
    };
    const initialSupplyType = resolveTaxSupplyType(
      {
        gstin: sellerProfileForCreate?.taxId,
        address: sellerProfileForCreate?.address,
        country: sellerProfileForCreate?.country,
      },
      {
        gstin: resolvedBuyerDetails.taxId,
        state: (resolvedBuyerDetails as { state?: string | null }).state,
        stateCode: (resolvedBuyerDetails as { stateCode?: string | null }).stateCode,
        address: resolvedBuyerDetails.address,
        country: (resolvedBuyerDetails as { country?: string | null }).country,
      },
    );
    const initialAdditionalCharges: AdditionalChargeInput[] = (input.additionalCharges ?? []).map((c) => ({
      ...c,
      taxable: c.taxable ?? true,
    }));

    const [activeLogo, evaluatedInitial] = await Promise.all([
      this.brandAssets.resolveSellerLogo(ws),
      this.evaluateLines(
        ws,
        effectiveAudience,
        input.buyerScope ?? null,
        input.currency ?? null,
        seedLines,
        effectiveTaxSettings,
        {
          freightCharge: input.freightCharge ?? rfqCarriedFacts?.freightCharge ?? null,
          orderDiscount: input.orderDiscount ?? null,
          additionalCharges: initialAdditionalCharges.length > 0 ? initialAdditionalCharges : null,
          supplyType: initialSupplyType,
        },
      ),
    ]);
    const activeLogoId = activeLogo.status === 'present' ? activeLogo.metadata.id : null;
    const activeLogoHash = activeLogo.status === 'present' ? activeLogo.metadata.sha256 : null;
    const initialFreight: FreightChargeInput | null = input.freightCharge ?? rfqCarriedFacts?.freightCharge ?? null;
    const initialOrderDiscount: OrderDiscountInput | null = input.orderDiscount ?? null;
    const initialTerms = {
      ...(rfqCarriedFacts?.paymentTerms ? { paymentTerms: rfqCarriedFacts.paymentTerms } : {}),
      ...(input.terms ?? {}),
      ...(initialFreight ? { freightCharge: initialFreight } : {}),
      ...(initialAdditionalCharges.length > 0 ? { additionalCharges: initialAdditionalCharges } : {}),
      ...(input.bankDetails ? { bankDetails: input.bankDetails } : {}),
      ...(initialOrderDiscount && initialOrderDiscount.mode !== 'none' ? { orderDiscount: initialOrderDiscount } : {}),
    };

    const evaluated = {
      ...evaluatedInitial,
      dependencyVersions: {
        ...evaluatedInitial.dependencyVersions,
        templateId: templatePick.selectedId,
        templateVersion: templatePick.version,
        logoAssetHash: activeLogoHash,
      },
    };

    const reviewId = await this.database.withTenant(
      ws,
      async (tx) => {
        const review = await one<{ id: string }>(
          tx,
          sql`INSERT INTO quote_reviews (
                workspace_id, thread_id, rfq_job_id, buyer_name, buyer_scope, effective_audience,
                currency, status, revision, tax_settings_snapshot, terms_json,
                unresolved_decisions, totals_json, dependency_versions,
                template_id, template_version, template_selection_reason, template_selection_mode,
                seller_logo_asset_id, seller_logo_skipped, buyer_details_json, locale,
                created_by, updated_by
              ) VALUES (
                ${ws}, ${input.threadId ?? null}, ${input.rfqJobId ?? null}, ${resolvedBuyerName},
                ${input.buyerScope ?? null}, ${effectiveAudience}, ${evaluated.currency}, ${evaluated.reviewStatus},
                1, ${JSON.stringify(effectiveTaxSettings)}::jsonb, ${JSON.stringify(initialTerms)}::jsonb,
                ${JSON.stringify(evaluated.unresolved)}::jsonb, ${JSON.stringify(evaluated.totals)}::jsonb,
                ${JSON.stringify(evaluated.dependencyVersions)}::jsonb,
                ${templatePick.selectedId}, ${templatePick.version}, ${templatePick.reason}, ${templatePick.mode},
                ${activeLogoId}, false, ${JSON.stringify(resolvedBuyerDetails)}::jsonb, ${input.locale ?? 'en-IN'},
                ${userId}, ${userId}
              ) RETURNING id`,
        );

        // Set-based chunked insert (500 rows/chunk) instead of N sequential per-line round-trips
        const INSERT_CHUNK = 500;
        for (let offset = 0; offset < evaluated.lines.length; offset += INSERT_CHUNK) {
          const chunk = evaluated.lines.slice(offset, offset + INSERT_CHUNK).map((l) => ({
            ordinal: l.ordinal,
            requirement_text: l.requirementText,
            rfq_line_id: l.rfqLineId,
            entity_id: l.entityId,
            item_code: l.itemCode,
            item_title: l.itemTitle,
            item_kind: l.itemKind,
            requested_quantity: l.requestedQuantity,
            quoted_quantity: l.quotedQuantity,
            unit: l.unit,
            billing_basis: l.billingBasis,
            unit_price: l.unitPrice,
            currency: l.currency,
            discount_pct: l.discountPct,
            line_subtotal: l.lineSubtotal,
            stock_status: l.stockStatus,
            stock_observation_id: l.stockObservationId,
            stock_basis: l.stockBasis,
            stock_is_stale: l.stockIsStale,
            stock_verified_at: l.stockVerifiedAt ?? null,
            location: l.location,
            site_name: l.siteName,
            shortfall_resolution: l.shortfallResolution,
            unit_conflict_reason: l.unitConflictReason,
            price_evidence_id: l.priceEvidenceId,
            source_version_id: l.sourceVersionId,
            excluded: l.excluded,
            excluded_acknowledged: l.excludedAcknowledged,
            override_reason: l.overrideReason,
            gap_reason: l.gapReason,
            status: l.status,
            metadata_json: l.metadataJson,
          }));
          await tx.execute(sql`
            INSERT INTO quote_review_lines (
              workspace_id, review_id, ordinal, requirement_text, rfq_line_id, entity_id,
              item_code, item_title, item_kind, requested_quantity, quoted_quantity, unit,
              billing_basis, unit_price, currency, discount_pct, line_subtotal,
              stock_status, stock_observation_id, stock_basis, stock_is_stale, stock_verified_at,
              location, site_name, shortfall_resolution, unit_conflict_reason,
              price_evidence_id, source_version_id,
              excluded, excluded_acknowledged, override_reason, gap_reason, status, metadata_json
            )
            SELECT
              ${ws}, ${review!.id}, x.ordinal, x.requirement_text, x.rfq_line_id, x.entity_id,
              x.item_code, x.item_title, x.item_kind, x.requested_quantity, x.quoted_quantity, x.unit,
              x.billing_basis, x.unit_price, x.currency, x.discount_pct, x.line_subtotal,
              x.stock_status, x.stock_observation_id, x.stock_basis, x.stock_is_stale, x.stock_verified_at,
              x.location, x.site_name, x.shortfall_resolution, x.unit_conflict_reason,
              x.price_evidence_id, x.source_version_id,
              x.excluded, x.excluded_acknowledged, x.override_reason, x.gap_reason, x.status, x.metadata_json
            FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS x(
              ordinal integer,
              requirement_text text,
              rfq_line_id uuid,
              entity_id uuid,
              item_code text,
              item_title text,
              item_kind text,
              requested_quantity numeric,
              quoted_quantity numeric,
              unit text,
              billing_basis text,
              unit_price numeric,
              currency text,
              discount_pct numeric,
              line_subtotal numeric,
              stock_status text,
              stock_observation_id uuid,
              stock_basis text,
              stock_is_stale boolean,
              stock_verified_at timestamptz,
              location text,
              site_name text,
              shortfall_resolution text,
              unit_conflict_reason text,
              price_evidence_id uuid,
              source_version_id uuid,
              excluded boolean,
              excluded_acknowledged boolean,
              override_reason text,
              gap_reason text,
              status text,
              metadata_json jsonb
            )`);
        }

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.review.created',
          targetType: 'quote_review',
          targetId: review!.id,
          metadata: {
            lineCount: evaluated.lines.length,
            status: evaluated.reviewStatus,
            rfqJobId: input.rfqJobId ?? null,
            effectiveAudience,
          },
        });

        return review!.id;
      },
      { userId },
    );

    return this.getReview(ws, reviewId, effectiveAudience);
  }

  /* ------------------- Read Reviews -------------------------------------- */

  async listReviews(ws: string, effectiveAudience: Projection, limit = 30, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        thread_id: string | null;
        rfq_job_id: string | null;
        buyer_name: string | null;
        buyer_scope: string | null;
        effective_audience: string;
        currency: string | null;
        status: string;
        revision: number;
        totals_json: Record<string, unknown>;
        unresolved_decisions: unknown[];
        line_count: number;
        draft_count: number;
        created_by: string | null;
        created_by_name: string | null;
        created_by_role: string | null;
        is_own_review: boolean;
        updated_at: string;
        created_at: string;
      }>(
        tx,
        sql`SELECT r.id, r.thread_id, r.rfq_job_id, r.buyer_name, r.buyer_scope, r.effective_audience,
                   r.currency, r.status, r.revision, r.totals_json, r.unresolved_decisions,
                   r.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   COALESCE(m.role, 'member') AS created_by_role,
                   ${actor ? sql`(r.created_by = ${actor.userId})` : sql`true`} AS is_own_review,
                   (SELECT count(*)::int FROM quote_review_lines l WHERE l.workspace_id = r.workspace_id AND l.review_id = r.id) AS line_count,
                   (SELECT count(*)::int FROM quote_draft_versions d WHERE d.workspace_id = r.workspace_id AND d.review_id = r.id) AS draft_count,
                   r.updated_at, r.created_at
            FROM quote_reviews r
            LEFT JOIN users u ON u.id = r.created_by
            LEFT JOIN memberships m ON m.workspace_id = r.workspace_id AND m.user_id = r.created_by
            WHERE r.workspace_id = ${ws}
              ${effectiveAudience === 'buyer' ? sql`AND r.effective_audience = 'buyer'` : sql``}
              ${actor && !actor.canViewAll ? sql`AND r.created_by = ${actor.userId}` : sql``}
            ORDER BY r.updated_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  async getReview(ws: string, reviewId: string, effectiveAudience: Projection, actor?: ConversationActorScope) {
    const sellerProfile = await this.resolveSellerProfile(ws);
    return this.database.withTenant(ws, async (tx) => {
      const review = await one<{
        id: string;
        thread_id: string | null;
        rfq_job_id: string | null;
        buyer_name: string | null;
        buyer_scope: string | null;
        effective_audience: Projection;
        currency: string | null;
        status: QuoteReviewStatus;
        revision: number;
        tax_settings_snapshot: Record<string, unknown>;
        terms_json: Record<string, unknown>;
        unresolved_decisions: UnresolvedDecisionItem[];
        totals_json: Record<string, unknown>;
        dependency_versions: Record<string, unknown>;
        template_id: QuoteTemplateId;
        template_version: string;
        template_selection_reason: string | null;
        template_selection_mode: 'auto' | 'user_selected';
        seller_logo_asset_id: string | null;
        seller_logo_skipped: boolean;
        buyer_details_json: Record<string, unknown>;
        locale: string;
        created_by: string | null;
        updated_by: string | null;
        cancelled_at: string | null;
        created_at: string;
        updated_at: string;
      }>(
        tx,
        sql`SELECT * FROM quote_reviews WHERE workspace_id = ${ws} AND id = ${reviewId}`,
      );
      if (!review) throw apiError(HttpStatus.NOT_FOUND, 'quote_review_not_found', 'Quote review not found.');
      if (actor && !actor.canViewAll && review.created_by !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'quote_review_not_found', 'Quote review not found.');
      }
      if (review.effective_audience === 'internal' && effectiveAudience === 'buyer') {
        throw apiError(HttpStatus.FORBIDDEN, 'internal_review_denied', 'This internal quote review cannot be accessed in buyer scope.');
      }

      const lines = await q<{
        id: string;
        ordinal: number;
        requirement_text: string;
        rfq_line_id: string | null;
        entity_id: string | null;
        item_code: string | null;
        item_title: string | null;
        item_kind: string;
        requested_quantity: string | null;
        quoted_quantity: string | null;
        unit: string | null;
        billing_basis: string | null;
        unit_price: string | null;
        currency: string | null;
        discount_pct: string;
        line_subtotal: string | null;
        stock_status: string;
        stock_observation_id: string | null;
        stock_basis: string | null;
        stock_is_stale: boolean;
        stock_verified_at: string | null;
        location: string;
        site_name: string | null;
        shortfall_resolution: string | null;
        unit_conflict_reason: string | null;
        price_evidence_id: string | null;
        source_version_id: string | null;
        excluded: boolean;
        excluded_acknowledged: boolean;
        override_reason: string | null;
        gap_reason: string | null;
        status: QuoteLineStatus;
        metadata_json: Record<string, unknown>;
      }>(
        tx,
        sql`SELECT id, ordinal, requirement_text, rfq_line_id, entity_id, item_code, item_title, item_kind,
                   requested_quantity::text, quoted_quantity::text, unit, billing_basis, unit_price::text,
                   currency, discount_pct::text, line_subtotal::text, stock_status, stock_observation_id,
                   stock_basis, stock_is_stale, stock_verified_at, location, site_name,
                   shortfall_resolution, unit_conflict_reason,
                   price_evidence_id, source_version_id, excluded, excluded_acknowledged, override_reason,
                   gap_reason, status, metadata_json
            FROM quote_review_lines
            WHERE workspace_id = ${ws} AND review_id = ${reviewId}
            ORDER BY ordinal ASC`,
      );

      const drafts = await q<{
        id: string;
        version_number: number;
        draft_code: string;
        approval_status: string;
        snapshot_digest: string;
        totals_json: Record<string, unknown>;
        template_id: QuoteTemplateId;
        template_version: string;
        pdf_status: string;
        pdf_page_count: number | null;
        pdf_size_bytes: number | null;
        pdf_render_ms: number | null;
        pdf_error: string | null;
        created_by: string | null;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, version_number, draft_code, approval_status, snapshot_digest, totals_json,
                   template_id, template_version, pdf_status, pdf_page_count, pdf_size_bytes,
                   pdf_render_ms, pdf_error, created_by, created_at
            FROM quote_draft_versions
            WHERE workspace_id = ${ws} AND review_id = ${reviewId}
            ORDER BY version_number DESC`,
      );

      return {
        id: review.id,
        threadId: review.thread_id,
        rfqJobId: review.rfq_job_id,
        buyerName: review.buyer_name,
        buyerScope: review.buyer_scope,
        buyerDetails: review.buyer_details_json ?? {},
        sellerProfile,
        effectiveAudience: review.effective_audience,
        currency: review.currency,
        locale: review.locale ?? 'en-IN',
        templateId: review.template_id ?? '01-executive-letter',
        templateVersion: review.template_version ?? '1.0.0',
        templateSelectionReason: review.template_selection_reason,
        templateSelectionMode: review.template_selection_mode ?? 'auto',
        sellerLogoAssetId: review.seller_logo_asset_id,
        sellerLogoSkipped: Boolean(review.seller_logo_skipped),
        status: review.status,
        revision: review.revision,
        taxSettingsSnapshot: review.tax_settings_snapshot,
        terms: review.terms_json,
        unresolvedDecisions: review.unresolved_decisions ?? [],
        totals: normalizeCanonicalTotals(review.totals_json),
        dependencyVersions: review.dependency_versions,
        createdBy: review.created_by,
        updatedBy: review.updated_by,
        cancelledAt: review.cancelled_at,
        createdAt: review.created_at,
        updatedAt: review.updated_at,
        lines: lines.map((l) => ({
          id: l.id,
          ordinal: l.ordinal,
          requirementText: l.requirement_text,
          rfqLineId: l.rfq_line_id,
          entityId: l.entity_id,
          itemCode: l.item_code,
          itemTitle: l.item_title,
          itemKind: l.item_kind,
          requestedQuantity: l.requested_quantity,
          quotedQuantity: l.quoted_quantity,
          unit: l.unit,
          billingBasis: l.billing_basis,
          unitPrice: l.unit_price,
          currency: l.currency,
          discountPct: l.discount_pct,
          lineSubtotal: l.line_subtotal,
          stockStatus: l.stock_status,
          stockObservationId: l.stock_observation_id,
          stockBasis: l.stock_basis,
          stockIsStale: Boolean(l.stock_is_stale),
          stockVerifiedAt: l.stock_verified_at,
          location: l.location ?? 'default',
          siteName: l.site_name,
          shortfallResolution: l.shortfall_resolution,
          unitConflictReason: l.unit_conflict_reason,
          priceEvidenceId: l.price_evidence_id,
          sourceVersionId: l.source_version_id,
          excluded: l.excluded,
          excludedAcknowledged: l.excluded_acknowledged,
          overrideReason: l.override_reason,
          gapReason: l.gap_reason,
          status: l.status,
          metadata: l.metadata_json ?? {},
        })),
        drafts: drafts.map((d) => ({
          id: d.id,
          versionNumber: d.version_number,
          draftCode: d.draft_code,
          approvalStatus: d.approval_status,
          snapshotDigest: d.snapshot_digest,
          totals: normalizeCanonicalTotals(d.totals_json),
          templateId: d.template_id ?? '01-executive-letter',
          templateVersion: d.template_version ?? '1.0.0',
          pdfStatus: d.pdf_status ?? 'ready',
          pdfPageCount: d.pdf_page_count,
          pdfSizeBytes: d.pdf_size_bytes,
          pdfRenderMs: d.pdf_render_ms,
          pdfError: d.pdf_error,
          createdBy: d.created_by,
          createdAt: d.created_at,
        })),
      };
    });
  }

  /* ------------------- Collaborative Edit (Increments Revision) ---------- */

  async patchReview(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: z.infer<typeof patchQuoteReviewSchema>,
    canViewAll = false,
    opts?: { canManageAdminFields?: boolean; skipRevisionHistory?: boolean },
  ) {
    const existing = await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll });
    if (existing.createdBy && existing.createdBy !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'quote_read_only',
          'You have read-only visibility into teammate quote reviews.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'quote_review_not_found', 'Quote review not found.');
    }
    if (existing.revision !== input.expectedRevision) {
      throw apiError(
        HttpStatus.CONFLICT,
        'review_revision_conflict',
        `Quote review has changed (current revision ${existing.revision}, expected ${input.expectedRevision}). Refresh before saving.`,
        { currentRevision: existing.revision },
      );
    }

    // Strict server-side RBAC for Admin-controlled company/policy fields
    if (opts?.canManageAdminFields === false) {
      const prevTerms = (existing.terms ?? {}) as Record<string, unknown>;
      const prevDocCfg = (prevTerms.documentConfig ?? {}) as Record<string, unknown>;
      const prevSellerOvr = JSON.stringify(prevDocCfg.sellerOverrides ?? null);
      const restrictedViolations: string[] = [];

      if (input.terms?.paymentTerms !== undefined && input.terms.paymentTerms !== (prevTerms.paymentTerms ?? undefined)) {
        restrictedViolations.push('paymentTerms');
      }
      if (input.terms?.deliveryTerms !== undefined && input.terms.deliveryTerms !== (prevTerms.deliveryTerms ?? undefined)) {
        restrictedViolations.push('deliveryTerms');
      }
      if (input.terms?.validityDays !== undefined && input.terms.validityDays !== (prevTerms.validityDays ?? undefined)) {
        restrictedViolations.push('validityDays');
      }
      if (input.terms?.warrantyTerms !== undefined && input.terms.warrantyTerms !== (prevTerms.warrantyTerms ?? undefined)) {
        restrictedViolations.push('warrantyTerms');
      }
      if (input.bankDetails !== undefined && JSON.stringify(input.bankDetails ?? null) !== JSON.stringify(prevTerms.bankDetails ?? null)) {
        restrictedViolations.push('bankDetails');
      }
      const incomingSellerOvr = input.documentConfig?.sellerOverrides ?? input.terms?.documentConfig?.sellerOverrides;
      if (incomingSellerOvr !== undefined && JSON.stringify(incomingSellerOvr ?? null) !== prevSellerOvr) {
        restrictedViolations.push('sellerOverrides');
      }
      if (restrictedViolations.length > 0) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'admin_authorization_required',
          `Only Workspace Admins can modify company/policy fields (${restrictedViolations.join(', ')}).`,
          { restrictedFields: restrictedViolations },
        );
      }
    }

    if (input.cancel) {
      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE quote_reviews
            SET status = 'CANCELLED', cancelled_at = now(), revision = revision + 1, updated_by = ${userId}, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${reviewId} AND revision = ${input.expectedRevision}`);
          await audit(tx, { workspaceId: ws, userId, action: 'quote.review.cancelled', targetType: 'quote_review', targetId: reviewId });
        },
        { userId },
      );
      return this.getReview(ws, reviewId, effectiveAudience);
    }

    const updateByLineId = new Map((input.lineUpdates ?? []).map((u) => [u.lineId, u]));
    const mergedRawLines: Array<{
      id?: string;
      ordinal: number;
      requirementText: string;
      rfqLineId: string | null;
      entityId: string | null;
      itemCode: string | null;
      itemTitle: string | null;
      itemKind: string;
      requestedQuantity: string | null;
      quotedQuantity: string | null;
      unit: string | null;
      billingBasis: string | null;
      location: string;
      siteName: string | null;
      shortfallResolution: string | null;
      discountPct: number;
      excluded: boolean;
      excludedAcknowledged: boolean;
      overrideReason: string | null;
      unitPriceOverride?: string | null;
      currencyOverride?: string | null;
      requestedCode?: string | null;
      proposedCandidates?: ProposedCandidateRef[];
      requiredSpecs?: RequiredSpecConstraint[];
      acknowledgeSpecVariance?: boolean;
      metadata?: Record<string, unknown>;
    }> = existing.lines.map((l) => {
      const patch = updateByLineId.get(l.id);
      const prevMeta = (l.metadata ?? {}) as Record<string, unknown>;
      const prevProposed = Array.isArray(prevMeta.proposedCandidates)
        ? (prevMeta.proposedCandidates as ProposedCandidateRef[])
        : [];
      const prevSubPending = Boolean(prevMeta.substitutionPending);

      // Phase 1.3: Explicit substitution acceptance bound to THIS line & proposedEntityId!
      // Changing entityId on a line invalidates any previous acceptance unless a fresh explicit
      // acceptSubstitution matching the new entityId is supplied.
      let nextEntityId = l.entityId;
      let nextMeta: Record<string, unknown> = { ...prevMeta };

      if (patch?.acceptSubstitution) {
        const acceptedId = patch.acceptSubstitution.proposedEntityId;
        if (patch.entityId && patch.entityId !== acceptedId) {
          throw apiError(
            HttpStatus.BAD_REQUEST,
            'substitution_acceptance_mismatch',
            'Accepted substitution entity ID must match the selected entityId.',
          );
        }
        nextEntityId = acceptedId;
        nextMeta = {
          ...nextMeta,
          substitutionPending: false,
          acceptedSubstitution: {
            proposedEntityId: acceptedId,
            requestedCode: prevMeta.requestedCode ?? l.itemCode ?? null,
            sourceLineId: l.rfqLineId ?? prevMeta.sourceLineId ?? null,
            sourceLineRevision: patch.acceptSubstitution.sourceLineRevision ?? prevMeta.sourceLineRevision ?? 1,
            acceptedBy: userId,
            acceptedAt: new Date().toISOString(),
            reason: patch.acceptSubstitution.reason ?? null,
          },
          decisionHistory: [
            ...(Array.isArray(prevMeta.decisionHistory) ? prevMeta.decisionHistory : []),
            {
              action: 'accept_substitution',
              proposedEntityId: acceptedId,
              actorId: userId,
              at: new Date().toISOString(),
              reason: patch.acceptSubstitution.reason ?? null,
            },
          ],
        };
      } else if (patch && patch.entityId !== undefined) {
        const isProposedSubstitution =
          prevSubPending &&
          patch.entityId !== null &&
          prevProposed.some((c) => c.entityId === patch.entityId);
        if (isProposedSubstitution) {
          throw apiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'explicit_substitution_acceptance_required',
            'Replacing an unresolved requested item with a proposed alternative requires explicit substitution acceptance.',
          );
        }
        if (patch.entityId !== l.entityId) {
          // Entity changed -> invalidate any previous substitution acceptance & spec variance acknowledgment!
          nextEntityId = patch.entityId;
          nextMeta = {
            ...nextMeta,
            acceptedSubstitution: null,
            acknowledgeSpecVariance: false,
            ...(patch.entityId ? { substitutionPending: false } : {}),
          };
        }
      }

      if (patch?.acknowledgeSpecVariance !== undefined) {
        nextMeta = { ...nextMeta, acknowledgeSpecVariance: patch.acknowledgeSpecVariance };
      }
      if (patch?.itemTitle !== undefined) {
        nextMeta = { ...nextMeta, manualItemTitle: patch.itemTitle };
      }
      if (patch?.itemCode !== undefined) {
        nextMeta = { ...nextMeta, manualItemCode: patch.itemCode };
      }
      if (patch?.description !== undefined) {
        nextMeta = { ...nextMeta, manualDescription: patch.description };
      }
      if (patch?.unitPriceOverride !== undefined) {
        nextMeta = { ...nextMeta, manualUnitPrice: patch.unitPriceOverride };
        if (!nextEntityId) {
          nextMeta = { ...nextMeta, quoteOnlyUnitPrice: patch.unitPriceOverride };
        }
      }
      if (patch?.currencyOverride !== undefined) {
        nextMeta = { ...nextMeta, manualCurrency: patch.currencyOverride };
      }
      if (patch?.stockStatus !== undefined) {
        nextMeta = { ...nextMeta, manualStockStatus: patch.stockStatus };
      }
      if (patch?.discountAmount !== undefined) {
        if (patch.discountAmount === null || patch.discountAmount === '') delete nextMeta.discountAmount;
        else nextMeta = { ...nextMeta, discountAmount: patch.discountAmount };
      }
      if (patch?.taxRatePct !== undefined) {
        if (patch.taxRatePct === null) delete nextMeta.taxRatePct;
        else nextMeta = { ...nextMeta, taxRatePct: patch.taxRatePct };
      }
      if (patch?.hsnSacCode !== undefined) {
        if (!patch.hsnSacCode) delete nextMeta.hsnSacCode;
        else nextMeta = { ...nextMeta, hsnSacCode: patch.hsnSacCode.toUpperCase() };
      }

      return {
        id: l.id,
        ordinal: patch?.ordinal !== undefined ? patch.ordinal : l.ordinal,
        requirementText: l.requirementText,
        rfqLineId: l.rfqLineId,
        entityId: nextEntityId,
        requestedCode: typeof nextMeta.requestedCode === 'string' ? nextMeta.requestedCode : l.itemCode,
        itemCode: patch?.itemCode !== undefined ? patch.itemCode : l.itemCode,
        itemTitle: patch?.itemTitle !== undefined ? patch.itemTitle : l.itemTitle,
        itemKind: l.itemKind,
        requestedQuantity: l.requestedQuantity,
        quotedQuantity: patch && patch.quotedQuantity !== undefined ? patch.quotedQuantity : l.quotedQuantity,
        unit: patch && patch.unit !== undefined ? patch.unit : l.unit,
        billingBasis: l.billingBasis,
        location: patch && patch.location !== undefined ? patch.location : l.location,
        siteName: patch && patch.siteName !== undefined ? patch.siteName : l.siteName,
        shortfallResolution: patch && patch.shortfallResolution !== undefined ? patch.shortfallResolution : l.shortfallResolution,
        discountPct: patch && patch.discountPct !== undefined ? patch.discountPct : Number(l.discountPct),
        excluded: patch && patch.excluded !== undefined ? patch.excluded : l.excluded,
        excludedAcknowledged:
          patch && patch.excludedAcknowledged !== undefined ? patch.excludedAcknowledged : l.excludedAcknowledged,
        overrideReason: patch && patch.overrideReason !== undefined ? patch.overrideReason : l.overrideReason,
        unitPriceOverride: patch?.unitPriceOverride,
        currencyOverride: patch?.currencyOverride,
        proposedCandidates: prevProposed,
        requiredSpecs: Array.isArray(nextMeta.requiredSpecs)
          ? (nextMeta.requiredSpecs as RequiredSpecConstraint[])
          : undefined,
        acknowledgeSpecVariance: Boolean(nextMeta.acknowledgeSpecVariance),
        metadata: nextMeta,
      };
    });
    mergedRawLines.sort((a, b) => a.ordinal - b.ordinal);

    if (input.addLines?.length) {
      let maxOrd = mergedRawLines.reduce((m, l) => Math.max(m, l.ordinal), 0);
      for (const add of input.addLines) {
        maxOrd += 1;
        const addMeta: Record<string, unknown> = {};
        if (add.unitPriceOverride !== undefined && add.unitPriceOverride !== null && String(add.unitPriceOverride).trim() !== '') {
          addMeta.manualUnitPrice = String(add.unitPriceOverride).trim();
        }
        if (add.currencyOverride !== undefined && add.currencyOverride !== null && String(add.currencyOverride).trim() !== '') {
          addMeta.manualCurrency = String(add.currencyOverride).trim();
        }
        if (add.itemTitle?.trim()) addMeta.manualItemTitle = add.itemTitle.trim();
        if (add.itemCode !== undefined) addMeta.manualItemCode = add.itemCode;
        if (add.discountAmount) addMeta.discountAmount = add.discountAmount;
        if (add.taxRatePct !== undefined && add.taxRatePct !== null) addMeta.taxRatePct = add.taxRatePct;
        if (add.hsnSacCode) addMeta.hsnSacCode = add.hsnSacCode.toUpperCase();
        mergedRawLines.push({
          id: undefined,
          ordinal: maxOrd,
          requirementText: add.requirementText,
          rfqLineId: add.rfqLineId ?? null,
          entityId: add.entityId ?? null,
          itemCode: add.itemCode ?? null,
          itemTitle: add.itemTitle ?? null,
          itemKind: add.itemKind ?? 'product_variant',
          requestedQuantity: add.requestedQuantity ?? null,
          quotedQuantity: add.quotedQuantity ?? add.requestedQuantity ?? null,
          unit: add.unit ?? null,
          billingBasis: add.billingBasis ?? null,
          location: add.location ?? 'default',
          siteName: add.siteName ?? null,
          shortfallResolution: add.shortfallResolution ?? null,
          discountPct: add.discountPct ?? 0,
          excluded: add.excluded ?? false,
          excludedAcknowledged: add.excludedAcknowledged ?? false,
          overrideReason: add.overrideReason ?? null,
          unitPriceOverride: add.unitPriceOverride,
          currencyOverride: add.currencyOverride,
          metadata: Object.keys(addMeta).length > 0 ? addMeta : undefined,
        });
      }
    }

    const nextBuyerScope = input.buyerScope !== undefined ? input.buyerScope : existing.buyerScope;
    const nextCurrency = input.currency !== undefined ? input.currency : existing.currency;
    const nextLogoSkipped =
      input.sellerLogoSkipped !== undefined ? input.sellerLogoSkipped : existing.sellerLogoSkipped;
    const nextLogoAssetId =
      input.sellerLogoAssetId !== undefined ? input.sellerLogoAssetId : existing.sellerLogoAssetId;
    const [taxSettings, resolvedLogo] = await Promise.all([
      this.pricing.getTaxSettings(ws),
      !nextLogoSkipped
        ? this.brandAssets.resolveSellerLogo(ws, input.sellerLogoAssetId ?? null)
        : Promise.resolve({ status: 'absent' as const }),
    ]);
    const effectiveLogoId = resolvedLogo.status === 'present' ? resolvedLogo.metadata.id : nextLogoAssetId;
    const effectiveLogoHash = resolvedLogo.status === 'present' ? resolvedLogo.metadata.sha256 : null;

    const existingFreight = (existing.terms as { freightCharge?: FreightChargeInput } | null)?.freightCharge ?? null;
    const nextFreight: FreightChargeInput | null = input.freightCharge !== undefined ? input.freightCharge : existingFreight;
    const existingOrderDiscount =
      (existing.terms as { orderDiscount?: OrderDiscountInput } | null)?.orderDiscount ?? null;
    const nextOrderDiscount: OrderDiscountInput | null =
      input.orderDiscount !== undefined ? input.orderDiscount : existingOrderDiscount;
    const existingAdditionalCharges = Array.isArray(
      (existing.terms as { additionalCharges?: AdditionalChargeInput[] } | null)?.additionalCharges,
    )
      ? ((existing.terms as { additionalCharges: AdditionalChargeInput[] }).additionalCharges)
      : [];
    const nextAdditionalCharges: AdditionalChargeInput[] =
      input.additionalCharges !== undefined
        ? input.additionalCharges.map((c) => ({ ...c, taxable: c.taxable ?? true }))
        : existingAdditionalCharges;
    const existingBankDetails = (existing.terms as { bankDetails?: Record<string, unknown> | null } | null)?.bankDetails ?? null;
    const nextBankDetails = input.bankDetails !== undefined ? input.bankDetails : existingBankDetails;

    const existingDocConfig =
      ((existing.terms as { documentConfig?: QuoteDocumentConfig | null } | null)?.documentConfig ?? null);
    const incomingDocConfig =
      input.documentConfig !== undefined
        ? input.documentConfig
        : input.terms?.documentConfig !== undefined
          ? input.terms.documentConfig
          : undefined;
    const nextDocConfig: QuoteDocumentConfig | null =
      incomingDocConfig === undefined
        ? existingDocConfig
        : incomingDocConfig === null
          ? null
          : {
              ...(existingDocConfig ?? {}),
              ...incomingDocConfig,
              sellerOverrides:
                incomingDocConfig.sellerOverrides !== undefined
                  ? incomingDocConfig.sellerOverrides === null
                    ? null
                    : { ...(existingDocConfig?.sellerOverrides ?? {}), ...incomingDocConfig.sellerOverrides }
                  : existingDocConfig?.sellerOverrides,
              hiddenSections:
                incomingDocConfig.hiddenSections !== undefined
                  ? { ...(existingDocConfig?.hiddenSections ?? {}), ...incomingDocConfig.hiddenSections }
                  : existingDocConfig?.hiddenSections,
              customFields:
                incomingDocConfig.customFields !== undefined
                  ? incomingDocConfig.customFields
                  : existingDocConfig?.customFields,
              taxOverride:
                incomingDocConfig.taxOverride !== undefined
                  ? incomingDocConfig.taxOverride
                  : existingDocConfig?.taxOverride,
            };

    // Strictly use workspace's live active customized template unless caller explicitly overrides
    const explicitTemplateId = input.templateId ?? null;
    const resolvedTpl = await this.resolveWorkspaceTemplateSelection(
      ws,
      explicitTemplateId ?? existing.templateId ?? null,
      { preferWorkspaceActive: !explicitTemplateId },
    );
    const effectiveTaxSettings = this.resolveEffectiveTaxSettings(
      taxSettings,
      nextDocConfig,
      resolvedTpl.schema,
    );

    const nextBuyerName = input.buyerName !== undefined ? input.buyerName : existing.buyerName;
    const nextBuyerDetails = input.buyerDetails
      ? { ...(existing.buyerDetails as Record<string, unknown>), ...input.buyerDetails }
      : existing.buyerDetails;
    const nextSupplyType = resolveTaxSupplyType(
      {
        gstin: nextDocConfig?.sellerOverrides?.taxId ?? existing.sellerProfile?.taxId,
        address: nextDocConfig?.sellerOverrides?.address ?? existing.sellerProfile?.address,
        country: existing.sellerProfile?.country,
      },
      {
        gstin: (nextBuyerDetails as { taxId?: string | null })?.taxId,
        state: (nextBuyerDetails as { state?: string | null })?.state,
        stateCode: (nextBuyerDetails as { stateCode?: string | null })?.stateCode,
        address: (nextBuyerDetails as { address?: string | null })?.address,
        country: (nextBuyerDetails as { country?: string | null })?.country,
      },
    );

    const evaluatedInitial = await this.evaluateLines(
      ws,
      existing.effectiveAudience,
      nextBuyerScope,
      nextCurrency,
      mergedRawLines,
      effectiveTaxSettings,
      {
        logoAssetHash: effectiveLogoHash,
        freightCharge: nextFreight,
        orderDiscount: nextOrderDiscount,
        additionalCharges: nextAdditionalCharges.length > 0 ? nextAdditionalCharges : null,
        supplyType: nextSupplyType,
      },
    );

    // Build structured field-level revision history entry + undo snapshot
    const prevRevisionHistory = Array.isArray(
      (existing.terms as { revisionHistory?: unknown[] } | null)?.revisionHistory,
    )
      ? ([...((existing.terms as { revisionHistory: Array<Record<string, unknown>> }).revisionHistory)] as Array<Record<string, unknown>>)
      : [];
    const fieldChanges: Array<{ field: string; previousValue: unknown; newValue: unknown }> = [];
    if (nextBuyerName !== existing.buyerName) {
      fieldChanges.push({ field: 'buyerName', previousValue: existing.buyerName, newValue: nextBuyerName });
    }
    if (input.buyerDetails) {
      const prevBd = (existing.buyerDetails ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(input.buyerDetails)) {
        if (v !== undefined && prevBd[k] !== v) {
          fieldChanges.push({ field: `buyerDetails.${k}`, previousValue: prevBd[k] ?? null, newValue: v });
        }
      }
    }
    if (input.additionalCharges !== undefined && JSON.stringify(existingAdditionalCharges) !== JSON.stringify(nextAdditionalCharges)) {
      fieldChanges.push({
        field: 'additionalCharges',
        previousValue: existingAdditionalCharges,
        newValue: nextAdditionalCharges,
      });
    }
    if (input.orderDiscount !== undefined && JSON.stringify(existingOrderDiscount) !== JSON.stringify(nextOrderDiscount)) {
      fieldChanges.push({
        field: 'orderDiscount',
        previousValue: existingOrderDiscount,
        newValue: nextOrderDiscount,
      });
    }
    if (input.freightCharge !== undefined && JSON.stringify(existingFreight) !== JSON.stringify(nextFreight)) {
      fieldChanges.push({
        field: 'freightCharge',
        previousValue: existingFreight,
        newValue: nextFreight,
      });
    }
    for (const lu of input.lineUpdates ?? []) {
      const prevLine = existing.lines.find((x) => x.id === lu.lineId);
      if (!prevLine) continue;
      if (lu.quotedQuantity !== undefined && lu.quotedQuantity !== prevLine.quotedQuantity) {
        fieldChanges.push({
          field: `line[${prevLine.ordinal}].quotedQuantity`,
          previousValue: prevLine.quotedQuantity,
          newValue: lu.quotedQuantity,
        });
      }
      if (lu.unitPriceOverride !== undefined && lu.unitPriceOverride !== prevLine.unitPrice) {
        fieldChanges.push({
          field: `line[${prevLine.ordinal}].unitPrice`,
          previousValue: prevLine.unitPrice,
          newValue: lu.unitPriceOverride,
        });
      }
      if (lu.discountPct !== undefined && Number(lu.discountPct) !== Number(prevLine.discountPct)) {
        fieldChanges.push({
          field: `line[${prevLine.ordinal}].discountPct`,
          previousValue: Number(prevLine.discountPct),
          newValue: lu.discountPct,
        });
      }
      if (lu.excluded !== undefined && lu.excluded !== prevLine.excluded) {
        fieldChanges.push({
          field: `line[${prevLine.ordinal}].excluded`,
          previousValue: prevLine.excluded,
          newValue: lu.excluded,
        });
      }
    }
    if (input.addLines?.length) {
      fieldChanges.push({
        field: 'lines.added',
        previousValue: existing.lines.length,
        newValue: existing.lines.length + input.addLines.length,
      });
    }
    if (existing.totals?.grandTotal !== evaluatedInitial.totals.grandTotal) {
      fieldChanges.push({
        field: 'totals.grandTotal',
        previousValue: existing.totals?.grandTotal ?? null,
        newValue: evaluatedInitial.totals.grandTotal ?? null,
      });
    }

    const nextRevisionHistory = opts?.skipRevisionHistory
      ? prevRevisionHistory
      : [
          ...prevRevisionHistory.slice(-39),
          {
            id: `rev_${existing.revision + 1}_${Date.now()}`,
            quotationId: reviewId,
            revision: existing.revision + 1,
            fromRevision: existing.revision,
            timestamp: new Date().toISOString(),
            userId,
            source: input.editSource ?? 'manual',
            changes: fieldChanges,
            snapshotBefore: {
              buyerName: existing.buyerName,
              buyerDetails: existing.buyerDetails ?? {},
              freightCharge: existingFreight,
              orderDiscount: existingOrderDiscount,
              additionalCharges: existingAdditionalCharges,
              lines: existing.lines.map((l) => ({
                lineId: l.id,
                ordinal: l.ordinal,
                quotedQuantity: l.quotedQuantity,
                unitPriceOverride:
                  typeof (l.metadata as Record<string, unknown>)?.manualUnitPrice === 'string'
                    ? ((l.metadata as Record<string, unknown>).manualUnitPrice as string)
                    : null,
                discountPct: Number(l.discountPct ?? 0),
                discountAmount:
                  typeof (l.metadata as Record<string, unknown>)?.discountAmount === 'string'
                    ? ((l.metadata as Record<string, unknown>).discountAmount as string)
                    : null,
                taxRatePct:
                  typeof (l.metadata as Record<string, unknown>)?.taxRatePct === 'number'
                    ? ((l.metadata as Record<string, unknown>).taxRatePct as number)
                    : null,
                hsnSacCode:
                  typeof (l.metadata as Record<string, unknown>)?.hsnSacCode === 'string'
                    ? ((l.metadata as Record<string, unknown>).hsnSacCode as string)
                    : null,
                excluded: l.excluded,
              })),
            },
          },
        ];

    const nextTermsBase = {
      ...(input.terms ? { ...existing.terms, ...input.terms } : existing.terms),
      ...(nextFreight ? { freightCharge: nextFreight } : {}),
      additionalCharges: nextAdditionalCharges,
      revisionHistory: nextRevisionHistory,
    } as Record<string, unknown>;
    if (nextBankDetails) {
      nextTermsBase.bankDetails = nextBankDetails;
    } else if (input.bankDetails === null) {
      delete nextTermsBase.bankDetails;
    }
    if (nextDocConfig) {
      nextTermsBase.documentConfig = nextDocConfig;
    } else {
      delete nextTermsBase.documentConfig;
    }
    if (nextOrderDiscount && nextOrderDiscount.mode !== 'none') {
      nextTermsBase.orderDiscount = nextOrderDiscount;
    } else {
      delete nextTermsBase.orderDiscount;
    }
    const nextTerms = nextTermsBase;
    const nextLocale = input.locale ?? existing.locale ?? 'en-IN';

    const nextTemplateId: QuoteTemplateId = resolvedTpl.selectedId;
    const nextTemplateVersion = resolvedTpl.version;
    const nextTemplateMode = 'user_selected' as const;
    const nextTemplateReason = resolvedTpl.reason;

    const evaluated = {
      ...evaluatedInitial,
      dependencyVersions: {
        ...evaluatedInitial.dependencyVersions,
        templateId: nextTemplateId,
        templateVersion: nextTemplateVersion,
      },
    };

    await this.database.withTenant(
      ws,
      async (tx) => {
        const locked = await one<{ revision: number }>(
          tx,
          sql`SELECT revision FROM quote_reviews WHERE workspace_id = ${ws} AND id = ${reviewId} FOR UPDATE`,
        );
        if (!locked || locked.revision !== input.expectedRevision) {
          throw apiError(HttpStatus.CONFLICT, 'review_revision_conflict', 'Quote review was updated concurrently. Refresh and retry.');
        }

        const nextRev = locked.revision + 1;
        await tx.execute(sql`
          UPDATE quote_reviews
          SET buyer_name = ${nextBuyerName},
              buyer_scope = ${nextBuyerScope},
              buyer_details_json = ${JSON.stringify(nextBuyerDetails ?? {})}::jsonb,
              currency = ${evaluated.currency},
              locale = ${nextLocale},
              template_id = ${nextTemplateId},
              template_version = ${nextTemplateVersion},
              template_selection_mode = ${nextTemplateMode},
              template_selection_reason = ${nextTemplateReason},
              seller_logo_asset_id = ${effectiveLogoId},
              seller_logo_skipped = ${nextLogoSkipped},
              status = ${evaluated.reviewStatus},
              revision = ${nextRev},
              tax_settings_snapshot = ${JSON.stringify(effectiveTaxSettings)}::jsonb,
              terms_json = ${JSON.stringify(nextTerms)}::jsonb,
              unresolved_decisions = ${JSON.stringify(evaluated.unresolved)}::jsonb,
              totals_json = ${JSON.stringify(evaluated.totals)}::jsonb,
              dependency_versions = ${JSON.stringify(evaluated.dependencyVersions)}::jsonb,
              updated_by = ${userId},
              updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${reviewId}`);

        for (const l of evaluated.lines) {
          if (l.id) {
            await tx.execute(sql`
              UPDATE quote_review_lines
              SET ordinal = ${l.ordinal},
                  entity_id = ${l.entityId},
                  item_code = ${l.itemCode},
                  item_title = ${l.itemTitle},
                  item_kind = ${l.itemKind},
                  quoted_quantity = ${l.quotedQuantity},
                  unit = ${l.unit},
                  billing_basis = ${l.billingBasis},
                  location = ${l.location},
                  site_name = ${l.siteName},
                  shortfall_resolution = ${l.shortfallResolution},
                  unit_conflict_reason = ${l.unitConflictReason},
                  unit_price = ${l.unitPrice},
                  currency = ${l.currency},
                  discount_pct = ${l.discountPct},
                  line_subtotal = ${l.lineSubtotal},
                  stock_status = ${l.stockStatus},
                  stock_observation_id = ${l.stockObservationId},
                  stock_basis = ${l.stockBasis},
                  stock_is_stale = ${l.stockIsStale},
                  stock_verified_at = ${l.stockVerifiedAt ? sql`${l.stockVerifiedAt}::timestamptz` : sql`NULL`},
                  price_evidence_id = ${l.priceEvidenceId},
                  excluded = ${l.excluded},
                  excluded_acknowledged = ${l.excludedAcknowledged},
                  override_reason = ${l.overrideReason},
                  gap_reason = ${l.gapReason},
                  status = ${l.status},
                  metadata_json = ${JSON.stringify(l.metadataJson)}::jsonb,
                  updated_at = now()
              WHERE workspace_id = ${ws} AND review_id = ${reviewId} AND id = ${l.id}`);
          } else {
            await tx.execute(sql`
              INSERT INTO quote_review_lines (
                workspace_id, review_id, ordinal, requirement_text, rfq_line_id, entity_id,
                item_code, item_title, item_kind, requested_quantity, quoted_quantity, unit,
                billing_basis, location, site_name, shortfall_resolution, unit_conflict_reason,
                unit_price, currency, discount_pct, line_subtotal,
                stock_status, stock_observation_id, stock_basis, stock_is_stale, stock_verified_at,
                price_evidence_id,
                excluded, excluded_acknowledged, override_reason, gap_reason, status, metadata_json
              ) VALUES (
                ${ws}, ${reviewId}, ${l.ordinal}, ${l.requirementText}, ${l.rfqLineId}, ${l.entityId},
                ${l.itemCode}, ${l.itemTitle}, ${l.itemKind}, ${l.requestedQuantity}, ${l.quotedQuantity}, ${l.unit},
                ${l.billingBasis}, ${l.location}, ${l.siteName}, ${l.shortfallResolution}, ${l.unitConflictReason},
                ${l.unitPrice}, ${l.currency}, ${l.discountPct}, ${l.lineSubtotal},
                ${l.stockStatus}, ${l.stockObservationId}, ${l.stockBasis}, ${l.stockIsStale},
                ${l.stockVerifiedAt ? sql`${l.stockVerifiedAt}::timestamptz` : sql`NULL`},
                ${l.priceEvidenceId},
                ${l.excluded}, ${l.excludedAcknowledged}, ${l.overrideReason}, ${l.gapReason}, ${l.status},
                ${JSON.stringify(l.metadataJson)}::jsonb
              )`);
          }
        }

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.review.updated',
          targetType: 'quote_review',
          targetId: reviewId,
          metadata: {
            revision: nextRev,
            status: evaluated.reviewStatus,
            source: input.editSource ?? 'manual',
            changesCount: fieldChanges.length,
            changes: fieldChanges.slice(0, 20),
          },
        });
      },
      { userId },
    );

    return this.getReview(ws, reviewId, effectiveAudience);
  }

  /* ------------------- Revision History & Undo ---------------------------- */

  async getRevisionHistory(
    ws: string,
    reviewId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ) {
    const rev = await this.getReview(ws, reviewId, effectiveAudience, actor);
    const rawHistory = Array.isArray((rev.terms as { revisionHistory?: unknown[] } | null)?.revisionHistory)
      ? ((rev.terms as { revisionHistory: Array<Record<string, unknown>> }).revisionHistory)
      : [];
    return {
      quotationId: rev.id,
      currentRevision: rev.revision,
      entries: [...rawHistory]
        .reverse()
        .map((e) => ({
          id: String(e.id ?? ''),
          quotationId: rev.id,
          revision: Number(e.revision ?? 0),
          fromRevision: Number(e.fromRevision ?? 0),
          timestamp: String(e.timestamp ?? ''),
          userId: typeof e.userId === 'string' ? e.userId : null,
          source: e.source === 'ai' ? ('ai' as const) : ('manual' as const),
          changes: Array.isArray(e.changes)
            ? (e.changes as Array<{ field: string; previousValue: unknown; newValue: unknown }>)
            : [],
          canUndo: Boolean(e.snapshotBefore),
        })),
    };
  }

  async undoLastRevision(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    expectedRevision: number,
    canViewAll = false,
    opts?: { canManageAdminFields?: boolean },
  ) {
    const rev = await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll });
    const rawHistory = Array.isArray((rev.terms as { revisionHistory?: unknown[] } | null)?.revisionHistory)
      ? ([...((rev.terms as { revisionHistory: Array<Record<string, unknown>> }).revisionHistory)])
      : [];
    const lastEntry = rawHistory.pop();
    const snap = (lastEntry?.snapshotBefore ?? null) as {
      buyerName?: string | null;
      buyerDetails?: Record<string, unknown>;
      freightCharge?: FreightChargeInput | null;
      orderDiscount?: OrderDiscountInput | null;
      additionalCharges?: AdditionalChargeInput[];
      lines?: Array<{
        lineId: string;
        ordinal: number;
        quotedQuantity: string | null;
        unitPriceOverride?: string | null;
        discountPct: number;
        discountAmount?: string | null;
        taxRatePct?: number | null;
        hsnSacCode?: string | null;
        excluded: boolean;
      }>;
    } | null;
    if (!snap) {
      throw apiError(HttpStatus.BAD_REQUEST, 'no_revision_to_undo', 'No previous revision snapshot is available to undo.');
    }

    const existingLineIds = new Set(rev.lines.map((l) => l.id));
    const snapLineMap = new Map((snap.lines ?? []).map((l) => [l.lineId, l]));
    const lineUpdates = rev.lines.map((l) => {
      const prev = snapLineMap.get(l.id);
      if (prev && existingLineIds.has(l.id)) {
        return {
          lineId: l.id,
          ordinal: prev.ordinal,
          quotedQuantity: prev.quotedQuantity,
          unitPriceOverride: prev.unitPriceOverride ?? undefined,
          discountPct: prev.discountPct,
          discountAmount: prev.discountAmount ?? null,
          taxRatePct: prev.taxRatePct ?? null,
          hsnSacCode: prev.hsnSacCode ?? null,
          excluded: prev.excluded,
          excludedAcknowledged: prev.excluded,
        };
      }
      // Line was added in the undone revision -> mark excluded cleanly
      return { lineId: l.id, excluded: true, excludedAcknowledged: true };
    });

    const restored = await this.patchReview(
      ws,
      userId,
      effectiveAudience,
      reviewId,
      {
        expectedRevision,
        audience: effectiveAudience,
        buyerName: snap.buyerName ?? null,
        buyerDetails: (snap.buyerDetails ?? {}) as z.infer<typeof patchQuoteReviewSchema>['buyerDetails'],
        ...(snap.freightCharge ? { freightCharge: snap.freightCharge as z.infer<typeof patchQuoteReviewSchema>['freightCharge'] } : {}),
        orderDiscount: (snap.orderDiscount ?? { mode: 'none', value: '0' }) as z.infer<typeof patchQuoteReviewSchema>['orderDiscount'],
        additionalCharges: (snap.additionalCharges ?? []).map((c) => ({
          id: c.id,
          category: c.category,
          label: c.label,
          amount: c.amount,
          currency: c.currency ?? null,
          taxable: c.taxable ?? true,
          taxRatePct: c.taxRatePct !== undefined && c.taxRatePct !== null ? Number(c.taxRatePct) : null,
        })),
        lineUpdates,
        editSource: 'manual',
      },
      canViewAll,
      { canManageAdminFields: opts?.canManageAdminFields, skipRevisionHistory: true },
    );

    // Trim the undone entry from persisted revisionHistory
    await this.database.withTenant(
      ws,
      async (tx) => {
        const nextTerms = { ...(restored.terms ?? {}), revisionHistory: rawHistory };
        await tx.execute(sql`
          UPDATE quote_reviews
          SET terms_json = ${JSON.stringify(nextTerms)}::jsonb, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${reviewId}`);
      },
      { userId },
    );

    return this.getReview(ws, reviewId, effectiveAudience);
  }

  /* ------------------- Dependency Drift Check ---------------------------- */

  private diffDependencies(
    savedDeps: Record<string, unknown>,
    freshDeps: Record<string, unknown>,
  ): DependencyChangeDiff[] {
    const diffs: DependencyChangeDiff[] = [];
    if (savedDeps.taxRevision !== freshDeps.taxRevision || savedDeps.taxRate !== freshDeps.taxRate) {
      diffs.push({
        kind: 'tax',
        field: 'taxSettings',
        previous: { revision: savedDeps.taxRevision, rate: savedDeps.taxRate },
        current: { revision: freshDeps.taxRevision, rate: freshDeps.taxRate },
        message: 'Workspace tax settings changed since this review was prepared.',
      });
    }
    const savedLines = (savedDeps.lines as Record<string, Record<string, unknown>>) ?? {};
    const freshLines = (freshDeps.lines as Record<string, Record<string, unknown>>) ?? {};
    for (const [lineKey, prev] of Object.entries(savedLines)) {
      const cur = freshLines[lineKey];
      if (!cur) {
        diffs.push({
          kind: 'visibility',
          lineId: lineKey,
          itemCode: (prev.code as string) ?? null,
          field: 'visibility',
          previous: 'visible',
          current: 'revoked_or_missing',
          message: `Offering ${prev.code ?? lineKey} is no longer available in this scope.`,
        });
        continue;
      }
      if (prev.unitPrice !== cur.unitPrice || prev.currency !== cur.currency || prev.priceEvidenceId !== cur.priceEvidenceId) {
        diffs.push({
          kind: 'price',
          lineId: lineKey,
          itemCode: (cur.code as string) ?? null,
          field: 'unitPrice',
          previous: `${prev.currency ?? ''} ${prev.unitPrice ?? 'none'}`.trim(),
          current: `${cur.currency ?? ''} ${cur.unitPrice ?? 'none'}`.trim(),
          message: `Published price or source for ${cur.code ?? lineKey} changed (${prev.unitPrice ?? 'none'} → ${cur.unitPrice ?? 'none'}).`,
        });
      }
      if (
        prev.stockQuantity !== cur.stockQuantity ||
        prev.stockStatus !== cur.stockStatus ||
        prev.stockRevision !== cur.stockRevision ||
        prev.stockIsStale !== cur.stockIsStale ||
        prev.location !== cur.location ||
        prev.unit !== cur.unit
      ) {
        diffs.push({
          kind: 'stock',
          lineId: lineKey,
          itemCode: (cur.code as string) ?? null,
          field: 'stock',
          previous: { qty: prev.stockQuantity, status: prev.stockStatus, rev: prev.stockRevision, stale: prev.stockIsStale },
          current: { qty: cur.stockQuantity, status: cur.stockStatus, rev: cur.stockRevision, stale: cur.stockIsStale },
          message: `Stock verification, freshness, unit, or location for ${cur.code ?? lineKey} changed (${prev.stockStatus} → ${cur.stockStatus}).`,
        });
      }
    }
    if (savedDeps.templateId && freshDeps.templateId && (savedDeps.templateId !== freshDeps.templateId || savedDeps.templateVersion !== freshDeps.templateVersion)) {
      diffs.push({
        kind: 'template',
        field: 'templateId',
        previous: savedDeps.templateId,
        current: freshDeps.templateId,
        message: 'Selected PDF template changed since confirmation was prepared.',
      });
    }
    if (savedDeps.logoAssetHash !== undefined && freshDeps.logoAssetHash !== undefined && savedDeps.logoAssetHash !== freshDeps.logoAssetHash) {
      diffs.push({
        kind: 'branding',
        field: 'logoAssetHash',
        previous: savedDeps.logoAssetHash,
        current: freshDeps.logoAssetHash,
        message: 'Company logo asset changed since confirmation was prepared.',
      });
    }
    return diffs;
  }

  /* ------------------- Step 1 of Generation: Prepare Confirmation -------- */

  async prepareConfirmation(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: z.infer<typeof prepareConfirmationSchema>,
    canViewAll = false,
    prefetchedReview?: Awaited<ReturnType<QuotationsService['getReview']>>,
  ) {
    const review = prefetchedReview ?? (await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll }));
    if (review.createdBy && review.createdBy !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'quote_read_only',
          'You have read-only visibility into teammate quote reviews.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'quote_review_not_found', 'Quote review not found.');
    }
    if (review.status === 'CANCELLED') {
      throw apiError(HttpStatus.CONFLICT, 'review_cancelled', 'Cancelled quote reviews cannot generate a draft.');
    }
    if (review.revision !== input.expectedRevision) {
      throw apiError(
        HttpStatus.CONFLICT,
        'review_revision_conflict',
        `Quote review revision changed (current ${review.revision}, expected ${input.expectedRevision}). Refresh before confirming.`,
        { currentRevision: review.revision },
      );
    }

    // Re-evaluate live prices, stock, visibility, tax, active template & latest workspace logo in parallel
    const [taxSettings, resolvedLogo, sellerProfile, finalTemplatePick] = await Promise.all([
      this.pricing.getTaxSettings(ws),
      !review.sellerLogoSkipped
        ? this.brandAssets.resolveSellerLogo(ws)
        : Promise.resolve({ status: 'absent' as const }),
      this.resolveSellerProfile(ws),
      this.resolveWorkspaceTemplateSelection(ws, review.templateId ?? null, { preferWorkspaceActive: true }),
    ]);
    const logoAssetHash = resolvedLogo.status === 'present' ? resolvedLogo.metadata.sha256 : null;
    const reviewDocCfg =
      (review.terms as { documentConfig?: QuoteDocumentConfig | null } | null)?.documentConfig ?? null;
    const effectiveTaxSettings = this.resolveEffectiveTaxSettings(
      taxSettings,
      reviewDocCfg,
      finalTemplatePick.schema,
    );

    const fresh = await this.evaluateLines(
      ws,
      review.effectiveAudience,
      review.buyerScope,
      review.currency,
      review.lines.map((l) => ({
        id: l.id,
        ordinal: l.ordinal,
        requirementText: l.requirementText,
        rfqLineId: l.rfqLineId,
        entityId: l.entityId,
        itemCode: l.itemCode,
        itemTitle: l.itemTitle,
        itemKind: l.itemKind,
        requestedQuantity: l.requestedQuantity,
        quotedQuantity: l.quotedQuantity,
        unit: l.unit,
        billingBasis: l.billingBasis,
        location: l.location,
        siteName: l.siteName,
        shortfallResolution: l.shortfallResolution,
        discountPct: Number(l.discountPct),
        excluded: l.excluded,
        excludedAcknowledged: input.acknowledgeUnresolvedExclusions ? true : l.excludedAcknowledged,
        overrideReason: l.overrideReason,
        metadata: l.metadata,
      })),
      effectiveTaxSettings,
      {
        templateId: finalTemplatePick.selectedId,
        templateVersion: finalTemplatePick.version,
        logoAssetHash,
        freightCharge: (review.terms as { freightCharge?: FreightChargeInput } | null)?.freightCharge ?? null,
        orderDiscount: (review.terms as { orderDiscount?: OrderDiscountInput } | null)?.orderDiscount ?? null,
        additionalCharges: Array.isArray(
          (review.terms as { additionalCharges?: AdditionalChargeInput[] } | null)?.additionalCharges,
        )
          ? (review.terms as { additionalCharges: AdditionalChargeInput[] }).additionalCharges
          : null,
        supplyType: resolveTaxSupplyType(
          {
            gstin: sellerProfile?.taxId,
            address: sellerProfile?.address,
            country: sellerProfile?.country,
          },
          {
            gstin: (review.buyerDetails as { taxId?: string | null } | null)?.taxId,
            state: (review.buyerDetails as { state?: string | null } | null)?.state,
            stateCode: (review.buyerDetails as { stateCode?: string | null } | null)?.stateCode,
            address: (review.buyerDetails as { address?: string | null } | null)?.address,
            country: (review.buyerDetails as { country?: string | null } | null)?.country,
          },
        ),
      },
    );

    const blocking = fresh.unresolved.filter((u) => u.severity === 'blocking');
    const includedLines = fresh.lines.filter((l) => !l.excluded);
    if (!includedLines.length) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'quote_no_included_lines',
        'At least one verified line must be included to generate a draft quotation.',
      );
    }
    if (blocking.length > 0) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'quote_blocking_decisions_remaining',
        'Resolve or explicitly exclude all blocking items before confirming draft generation.',
        { blocking },
      );
    }

    const excludedLines = fresh.lines.filter((l) => l.excluded);
    if (excludedLines.some((l) => !l.excludedAcknowledged) && !input.acknowledgeUnresolvedExclusions) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'quote_exclusions_unacknowledged',
        'Excluded lines must be explicitly acknowledged before preparing confirmation.',
        { excludedCount: excludedLines.length },
      );
    }

    const isTemplateTaxDefaultSyncOnly =
      finalTemplatePick.schema?.taxDefaults?.mode === 'fixed' &&
      (review.dependencyVersions as { taxRevision?: unknown } | null)?.taxRevision ===
        (fresh.dependencyVersions as { taxRevision?: unknown } | null)?.taxRevision;

    const diffs = this.diffDependencies(review.dependencyVersions, fresh.dependencyVersions).filter(
      // Logo uploads/removals, template switches, and workspace template taxDefaults updates are captured cleanly
      (d) =>
        d.kind !== 'branding' &&
        d.kind !== 'template' &&
        !(d.kind === 'tax' && isTemplateTaxDefaultSyncOnly),
    );
    if (diffs.length > 0) {
      // Update the review to the latest live data with incremented revision and return 409 so human inspects changes!
      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE quote_reviews
            SET revision = revision + 1,
                status = ${fresh.reviewStatus},
                tax_settings_snapshot = ${JSON.stringify(effectiveTaxSettings)}::jsonb,
                unresolved_decisions = ${JSON.stringify(fresh.unresolved)}::jsonb,
                totals_json = ${JSON.stringify(fresh.totals)}::jsonb,
                dependency_versions = ${JSON.stringify(fresh.dependencyVersions)}::jsonb,
                updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${reviewId}`);
          for (const l of fresh.lines) {
            if (!l.id) continue;
            await tx.execute(sql`
              UPDATE quote_review_lines
              SET unit_price = ${l.unitPrice}, line_subtotal = ${l.lineSubtotal},
                  stock_status = ${l.stockStatus}, stock_observation_id = ${l.stockObservationId},
                  price_evidence_id = ${l.priceEvidenceId}, status = ${l.status}, gap_reason = ${l.gapReason},
                  updated_at = now()
              WHERE workspace_id = ${ws} AND review_id = ${reviewId} AND id = ${l.id}`);
          }
        },
        { userId },
      );
      throw apiError(
        HttpStatus.CONFLICT,
        'review_dependencies_changed',
        'Underlying price, stock, tax, or visibility data changed since your last view. Review the updated totals before confirming.',
        { changes: diffs, newRevision: review.revision + 1 },
      );
    }

    // Strictly use workspace-selected/designed template (zero AI auto-selection)
    const finalTemplateId = finalTemplatePick.selectedId;
    const finalTemplateVersion = finalTemplatePick.version;

    const snapshotPayload = {
      reviewId,
      revision: review.revision,
      effectiveAudience: review.effectiveAudience,
      buyerName: review.buyerName,
      buyerScope: review.buyerScope,
      buyerDetails: review.buyerDetails ?? {},
      seller: sellerProfile,
      sellerLogoAssetId: resolvedLogo.status === 'present' ? resolvedLogo.metadata.id : null,
      logoAssetHash,
      templateId: finalTemplateId,
      templateVersion: finalTemplateVersion,
      templateSelectionReason: finalTemplatePick.reason,
      templateSchema: finalTemplatePick.schema ?? null,
      locale: review.locale ?? 'en-IN',
      currency: fresh.currency,
      terms: review.terms,
      taxSettings: {
        configured: effectiveTaxSettings.configured,
        taxMode: effectiveTaxSettings.taxMode,
        defaultRate: effectiveTaxSettings.defaultRate,
        taxLabel: effectiveTaxSettings.taxLabel,
        taxInclusive: effectiveTaxSettings.taxInclusive,
        revision: effectiveTaxSettings.revision,
      },
      includedLines: includedLines.map((l) => ({
        id: l.id,
        ordinal: l.ordinal,
        entityId: l.entityId,
        itemCode: l.itemCode,
        itemTitle: l.itemTitle,
        itemKind: l.itemKind,
        requirementText: l.requirementText,
        description:
          typeof l.metadataJson?.manualDescription === 'string' ? l.metadataJson.manualDescription : null,
        quotedQuantity: l.quotedQuantity,
        unit: l.unit,
        billingBasis: l.billingBasis,
        location: l.location,
        siteName: l.siteName,
        unitPrice: l.unitPrice,
        catalogUnitPrice:
          typeof l.metadataJson?.catalogUnitPrice === 'string' ? l.metadataJson.catalogUnitPrice : null,
        priceOverridden: Boolean(l.metadataJson?.priceOverridden),
        currency: l.currency,
        discountPct: l.discountPct,
        discountAmount:
          typeof l.metadataJson?.discountAmount === 'string' ? l.metadataJson.discountAmount : null,
        taxRatePct:
          typeof l.metadataJson?.taxRatePct === 'number' || typeof l.metadataJson?.taxRatePct === 'string'
            ? l.metadataJson.taxRatePct
            : null,
        hsnSacCode:
          typeof l.metadataJson?.hsnSacCode === 'string' ? l.metadataJson.hsnSacCode : null,
        lineSubtotal: l.lineSubtotal,
        stockStatus: l.stockStatus,
        stockObservationId: l.stockObservationId,
        priceEvidenceId: l.priceEvidenceId,
      })),
      excludedLines: excludedLines.map((l) => ({
        id: l.id,
        ordinal: l.ordinal,
        requirementText: l.requirementText,
        reason: l.gapReason ?? l.overrideReason ?? 'Excluded by reviewer',
      })),
      totals: fresh.totals,
    };

    const snapshotDigest = computeSnapshotDigest(snapshotPayload);
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();

    const requiresApproval = this.evaluateApprovalRequirement(taxSettings, fresh.totals.grandTotal);

    const challenge = await this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{ id: string }>(
          tx,
          sql`INSERT INTO quote_confirmation_challenges (
                workspace_id, review_id, actor_user_id, action, expected_revision,
                snapshot_digest, dependency_versions, snapshot_payload, expires_at
              ) VALUES (
                ${ws}, ${reviewId}, ${userId}, 'generate_draft', ${review.revision},
                ${snapshotDigest}, ${JSON.stringify(fresh.dependencyVersions)}::jsonb,
                ${JSON.stringify(snapshotPayload)}::jsonb, ${expiresAt}::timestamptz
              ) RETURNING id`,
        );

        await tx.execute(sql`
          UPDATE quote_reviews
          SET status = 'AWAITING_EXPLICIT_CONFIRMATION', updated_by = ${userId}, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${reviewId}`);

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.confirmation.prepared',
          targetType: 'quote_review',
          targetId: reviewId,
          metadata: { challengeId: row!.id, revision: review.revision, snapshotDigest },
        });

        return row!;
      },
      { userId },
    );

    return {
      challengeId: challenge.id,
      reviewId,
      expectedRevision: review.revision,
      snapshotDigest,
      expiresAt,
      requiresExplicitConfirmation: true,
      approvalPolicy: requiresApproval,
      warnings: fresh.unresolved.filter((u) => u.severity === 'warning'),
      snapshot: snapshotPayload,
    };
  }

  private evaluateApprovalRequirement(
    taxSettings: WorkspaceTaxSettingsView,
    grandTotalStr: string | null,
  ): { required: boolean; reason: string } {
    if (taxSettings.requireManagerApproval) {
      return { required: true, reason: 'Workspace policy requires manager approval for all quotation drafts.' };
    }
    if (taxSettings.approvalThresholdAmount !== null && grandTotalStr !== null) {
      const total = new Decimal(grandTotalStr);
      const threshold = new Decimal(taxSettings.approvalThresholdAmount);
      if (total.gte(threshold)) {
        return {
          required: true,
          reason: `Draft total (${grandTotalStr}) meets or exceeds configured workspace approval threshold (${taxSettings.approvalThresholdAmount}).`,
        };
      }
    }
    return { required: false, reason: 'Workspace approval threshold not triggered.' };
  }

  /* ------------------- Step 2: Explicit Human Confirmation → Draft ------- */

  async confirmDraftGeneration(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: z.infer<typeof confirmDraftGenerationSchema>,
    canViewAll = false,
  ) {
    if (input.explicitConfirmation !== true) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'explicit_confirmation_required',
        'Draft quotation generation requires explicit human confirmation.',
      );
    }

    // Pre-fetch workspace tax, branding, & review lines with IDENTICAL evaluation inputs to prepareConfirmation
    const reviewForCheck = await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll });
    if (reviewForCheck.createdBy && reviewForCheck.createdBy !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'quote_read_only',
          'You have read-only visibility into teammate quote reviews.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'quote_review_not_found', 'Quote review not found.');
    }
    const [liveTaxSettings, liveLogoRes, liveTemplatePick] = await Promise.all([
      this.pricing.getTaxSettings(ws),
      !reviewForCheck.sellerLogoSkipped
        ? this.brandAssets.resolveSellerLogo(ws)
        : Promise.resolve({ status: 'absent' as const }),
      this.resolveWorkspaceTemplateSelection(ws, reviewForCheck.templateId ?? null, { preferWorkspaceActive: true }),
    ]);
    const liveLogoAssetHash = liveLogoRes.status === 'present' ? liveLogoRes.metadata.sha256 : null;
    const liveDocCfg =
      (reviewForCheck.terms as { documentConfig?: QuoteDocumentConfig | null } | null)?.documentConfig ?? null;
    const effectiveLiveTaxSettings = this.resolveEffectiveTaxSettings(
      liveTaxSettings,
      liveDocCfg,
      liveTemplatePick.schema,
    );
    const liveEval = await this.evaluateLines(
      ws,
      reviewForCheck.effectiveAudience,
      reviewForCheck.buyerScope,
      reviewForCheck.currency,
      reviewForCheck.lines.map((l) => ({
        id: l.id,
        ordinal: l.ordinal,
        requirementText: l.requirementText,
        rfqLineId: l.rfqLineId,
        entityId: l.entityId,
        itemCode: l.itemCode,
        itemTitle: l.itemTitle,
        itemKind: l.itemKind,
        requestedQuantity: l.requestedQuantity,
        quotedQuantity: l.quotedQuantity,
        unit: l.unit,
        billingBasis: l.billingBasis,
        location: l.location,
        siteName: l.siteName,
        shortfallResolution: l.shortfallResolution,
        discountPct: Number(l.discountPct),
        excluded: l.excluded,
        excludedAcknowledged: true,
        overrideReason: l.overrideReason,
        metadata: l.metadata,
      })),
      effectiveLiveTaxSettings,
      {
        templateId: reviewForCheck.templateId,
        templateVersion: reviewForCheck.templateVersion,
        logoAssetHash: liveLogoAssetHash,
        freightCharge: (reviewForCheck.terms as { freightCharge?: FreightChargeInput } | null)?.freightCharge ?? null,
        orderDiscount: (reviewForCheck.terms as { orderDiscount?: OrderDiscountInput } | null)?.orderDiscount ?? null,
      },
    );

    return this.database.withTenant(
      ws,
      async (tx) => {
        // 1) Idempotent double-click replay check
        const existingDraft = await one<{
          id: string;
          review_id: string;
          confirmation_challenge_id: string;
          version_number: number;
          draft_code: string;
          template_id: QuoteTemplateId | null;
          template_version: string | null;
          approval_status: string;
          snapshot_digest: string;
          snapshot_payload: Record<string, unknown>;
          totals_json: Record<string, unknown>;
          pdf_status: 'queued' | 'rendering' | 'ready' | 'failed' | null;
          pdf_page_count: number | null;
          pdf_size_bytes: number | null;
          pdf_render_ms: number | null;
          pdf_error: string | null;
          created_at: string;
        }>(
          tx,
          sql`SELECT id, review_id, confirmation_challenge_id, version_number, draft_code,
                     template_id, template_version, approval_status, snapshot_digest,
                     snapshot_payload, totals_json, pdf_status, pdf_page_count,
                     pdf_size_bytes, pdf_render_ms, pdf_error, created_at
              FROM quote_draft_versions
              WHERE workspace_id = ${ws} AND idempotency_key = ${input.idempotencyKey}`,
        );
        if (existingDraft) {
          if (
            existingDraft.review_id === reviewId &&
            existingDraft.confirmation_challenge_id === input.challengeId
          ) {
            return {
              idempotentReplay: true,
              draft: {
                id: existingDraft.id,
                reviewId: existingDraft.review_id,
                versionNumber: existingDraft.version_number,
                draftCode: existingDraft.draft_code,
                templateId: existingDraft.template_id ?? '01-executive-letter',
                templateVersion: existingDraft.template_version ?? '1.0.0',
                approvalStatus: existingDraft.approval_status,
                snapshotDigest: existingDraft.snapshot_digest,
                snapshot: existingDraft.snapshot_payload,
                totals: normalizeCanonicalTotals(existingDraft.totals_json),
                pdfStatus: existingDraft.pdf_status ?? 'ready',
                pdfPageCount: existingDraft.pdf_page_count,
                pdfSizeBytes: existingDraft.pdf_size_bytes,
                pdfRenderMs: existingDraft.pdf_render_ms,
                pdfError: existingDraft.pdf_error,
                createdAt: existingDraft.created_at,
              },
            };
          }
          throw apiError(
            HttpStatus.CONFLICT,
            'idempotency_conflict',
            'Idempotency key was already used for a different draft confirmation.',
          );
        }

        // 2) Lock challenge + review rows
        const challenge = await one<{
          id: string;
          review_id: string;
          actor_user_id: string;
          expected_revision: number;
          snapshot_digest: string;
          dependency_versions: Record<string, unknown>;
          snapshot_payload: Record<string, unknown>;
          expires_at: string;
          consumed_at: string | null;
        }>(
          tx,
          sql`SELECT id, review_id, actor_user_id, expected_revision, snapshot_digest,
                     dependency_versions, snapshot_payload, expires_at, consumed_at
              FROM quote_confirmation_challenges
              WHERE workspace_id = ${ws} AND id = ${input.challengeId}
              FOR UPDATE`,
        );

        if (!challenge || challenge.review_id !== reviewId) {
          throw apiError(HttpStatus.NOT_FOUND, 'confirmation_challenge_not_found', 'Confirmation challenge not found for this review.');
        }
        if (challenge.actor_user_id !== userId) {
          throw apiError(
            HttpStatus.FORBIDDEN,
            'confirmation_actor_mismatch',
            'A confirmation challenge can only be confirmed by the user who prepared it.',
          );
        }
        if (challenge.consumed_at !== null) {
          throw apiError(
            HttpStatus.CONFLICT,
            'challenge_already_consumed',
            'This confirmation challenge has already been used. Prepare a fresh confirmation to generate another draft version.',
          );
        }
        if (new Date(challenge.expires_at).getTime() <= Date.now()) {
          throw apiError(
            HttpStatus.GONE,
            'challenge_expired',
            'This confirmation challenge has expired. Review the latest totals and confirm again.',
          );
        }

        const review = await one<{
          id: string;
          revision: number;
          status: QuoteReviewStatus;
          effective_audience: Projection;
          buyer_name: string | null;
          currency: string | null;
        }>(
          tx,
          sql`SELECT id, revision, status, effective_audience, buyer_name, currency
              FROM quote_reviews
              WHERE workspace_id = ${ws} AND id = ${reviewId}
              FOR UPDATE`,
        );
        if (!review || review.status === 'CANCELLED') {
          throw apiError(HttpStatus.CONFLICT, 'review_unavailable', 'Quote review is no longer active.');
        }
        if (review.revision !== challenge.expected_revision || review.revision !== input.expectedRevision) {
          throw apiError(
            HttpStatus.CONFLICT,
            'review_revision_conflict',
            'Quote review was modified after confirmation was prepared. Review the updated version and confirm again.',
            { currentRevision: review.revision, expectedRevision: input.expectedRevision },
          );
        }
        if (challenge.snapshot_digest !== input.snapshotDigest) {
          throw apiError(
            HttpStatus.CONFLICT,
            'snapshot_digest_mismatch',
            'Confirmed snapshot digest does not match the prepared review.',
          );
        }

        // 3) Revalidate live dependencies (price/stock/tax/visibility) at confirmation time!
        const diffs = this.diffDependencies(challenge.dependency_versions, liveEval.dependencyVersions);
        if (diffs.length > 0) {
          throw apiError(
            HttpStatus.CONFLICT,
            'review_dependencies_changed',
            'Underlying price, stock, tax, or visibility changed after you opened confirmation. Refresh and confirm the updated snapshot.',
            { changes: diffs },
          );
        }

        // 4) Compute version number, draft code, approval policy
        const verRow = await one<{ max_ver: number }>(
          tx,
          sql`SELECT COALESCE(max(version_number), 0)::int AS max_ver
              FROM quote_draft_versions
              WHERE workspace_id = ${ws} AND review_id = ${reviewId}`,
        );
        const versionNumber = (verRow?.max_ver ?? 0) + 1;
        const draftCode = `QT-${reviewId.slice(0, 6).toUpperCase()}-V${versionNumber}`;

        const snapshot = challenge.snapshot_payload as {
          totals?: { grandTotal?: string | null };
          templateId?: QuoteTemplateId;
          templateVersion?: string;
          logoAssetHash?: string | null;
          locale?: string;
          includedLines?: Array<{ priceEvidenceId?: string | null; stockObservationId?: string | null }>;
        };
        const approvalPolicy = this.evaluateApprovalRequirement(
          liveTaxSettings,
          snapshot.totals?.grandTotal ?? null,
        );
        const approvalStatus = approvalPolicy.required ? 'pending_approval' : 'not_required';
        const evidenceRefs = (snapshot.includedLines ?? []).flatMap((l) => [
          ...(l.priceEvidenceId ? [{ evidenceId: l.priceEvidenceId, kind: 'price' }] : []),
          ...(l.stockObservationId ? [{ observationId: l.stockObservationId, kind: 'stock' }] : []),
        ]);

        const tplId: QuoteTemplateId = snapshot.templateId ?? '01-executive-letter';
        const tplVer = snapshot.templateVersion ?? '1.0.0';
        const logoHash = snapshot.logoAssetHash ?? null;
        const locale = snapshot.locale ?? 'en-IN';
        const pdfCacheKey = createHash('sha256')
          .update(
            JSON.stringify([
              ws,
              reviewId,
              versionNumber,
              review.effective_audience,
              challenge.snapshot_digest,
              tplId,
              tplVer,
              logoHash,
              locale,
            ]),
          )
          .digest('hex');

        const resolvedOwnerTurnId = input.ownerTurnId ?? null;
        const resolvedCaseId = input.caseId ?? null;
        const draft = await one<{ id: string; created_at: string }>(
          tx,
          sql`INSERT INTO quote_draft_versions (
                workspace_id, review_id, version_number, draft_code, confirmation_challenge_id,
                idempotency_key, effective_audience, buyer_name, currency, snapshot_digest,
                snapshot_payload, totals_json, source_versions, evidence_refs, created_by, approval_status,
                template_id, template_version, logo_asset_hash, locale, pdf_status, pdf_cache_key,
                authorization_method, owner_turn_id, case_id
              ) VALUES (
                ${ws}, ${reviewId}, ${versionNumber}, ${draftCode}, ${challenge.id},
                ${input.idempotencyKey}, ${review.effective_audience}, ${review.buyer_name},
                ${review.currency}, ${challenge.snapshot_digest},
                ${JSON.stringify(challenge.snapshot_payload)}::jsonb,
                ${JSON.stringify(snapshot.totals ?? {})}::jsonb,
                '[]'::jsonb, ${JSON.stringify(evidenceRefs)}::jsonb, ${userId}, ${approvalStatus},
                ${tplId}, ${tplVer}, ${logoHash}, ${locale}, 'queued', ${pdfCacheKey},
                'manual_confirm', ${resolvedOwnerTurnId}, ${resolvedCaseId}
              ) RETURNING id, created_at`,
        );

        await tx.execute(sql`
          UPDATE quote_confirmation_challenges
          SET consumed_at = now(), idempotency_key = ${input.idempotencyKey}, draft_version_id = ${draft!.id}
          WHERE workspace_id = ${ws} AND id = ${challenge.id}`);

        await tx.execute(sql`
          UPDATE quote_reviews
          SET status = 'DRAFT_CREATED', updated_by = ${userId}, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${reviewId}`);

        let approvalId: string | null = null;
        if (approvalPolicy.required) {
          const ap = await one<{ id: string }>(
            tx,
            sql`INSERT INTO quote_approvals (
                  workspace_id, draft_version_id, requested_by, status, policy_reason
                ) VALUES (
                  ${ws}, ${draft!.id}, ${userId}, 'pending', ${approvalPolicy.reason}
                ) RETURNING id`,
          );
          approvalId = ap?.id ?? null;
        }

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.draft.created',
          targetType: 'quote_draft_version',
          targetId: draft!.id,
          metadata: {
            reviewId,
            draftCode,
            versionNumber,
            templateId: tplId,
            challengeId: challenge.id,
            snapshotDigest: challenge.snapshot_digest,
            approvalStatus,
            approvalId,
          },
        });

        return {
          idempotentReplay: false,
          draft: {
            id: draft!.id,
            reviewId,
            versionNumber,
            draftCode,
            templateId: tplId,
            templateVersion: tplVer,
            approvalStatus,
            approvalId,
            approvalPolicyReason: approvalPolicy.reason,
            snapshotDigest: challenge.snapshot_digest,
            snapshot: challenge.snapshot_payload,
            totals: normalizeCanonicalTotals(snapshot.totals as Record<string, unknown> | undefined),
            pdfStatus: 'queued' as 'queued' | 'rendering' | 'ready' | 'failed',
            pdfPageCount: null as number | null,
            pdfSizeBytes: null as number | null,
            pdfRenderMs: null as number | null,
            pdfError: null as string | null,
            createdAt: draft!.created_at,
          },
        };
      },
      { userId },
    ).then(async (committed) => {
      // Automatically render & cache the immutable PDF immediately after draft commit (Section 1 & 7).
      // If rendering fails, the committed draft is RETAINED intact with pdfStatus='failed' for retry!
      if (!committed.idempotentReplay) {
        const rendered = await this.renderDraftPdfArtifact(ws, userId, committed.draft.id, effectiveAudience);
        committed.draft.pdfStatus = rendered.pdfStatus;
        committed.draft.pdfPageCount = rendered.pageCount;
        committed.draft.pdfSizeBytes = rendered.sizeBytes;
        committed.draft.pdfRenderMs = rendered.renderMs;
        committed.draft.pdfError = rendered.error;

        // Truthful receipt wording (Section 6.2): NEVER claim "generated" when rendering failed!
        const truthfulSummary =
          rendered.pdfStatus === 'ready'
            ? `Generated Quotation PDF ${committed.draft.draftCode} (v${committed.draft.versionNumber}).`
            : rendered.pdfStatus === 'failed'
              ? `Draft ${committed.draft.draftCode} saved. PDF creation failed.`
              : `Preparing Quotation PDF ${committed.draft.draftCode} (v${committed.draft.versionNumber}).`;

        // Settle active review_quote action & record durable per-turn artifact ownership
        await this.database.withTenant(
          ws,
          async (tx) => {
            const settled = await one<{ id: string; thread_id: string; turn_id: string | null; case_id: string | null }>(
              tx,
              sql`UPDATE conversation_workflow_actions
                  SET state = 'committed',
                      receipt_json = ${JSON.stringify({
                        summary: truthfulSummary,
                        draftId: committed.draft.id,
                        draftCode: committed.draft.draftCode,
                        pdfStatus: rendered.pdfStatus,
                      })}::jsonb,
                      actor_user_id = ${userId},
                      settled_at = now(),
                      updated_at = now()
                  WHERE workspace_id = ${ws}
                    AND review_id = ${reviewId}
                    AND action_kind = 'review_quote'
                    AND state = 'proposed'
                  RETURNING id, thread_id, turn_id, case_id`,
            );
            const ownerTurn = input.ownerTurnId ?? settled?.turn_id ?? null;
            const threadIdForLink = settled?.thread_id ?? reviewForCheck.threadId ?? null;
            if (ownerTurn && threadIdForLink) {
              await tx.execute(sql`
                INSERT INTO conversation_turn_artifacts (
                  workspace_id, thread_id, owner_turn_id, case_id, review_id,
                  draft_version_id, action_id, audience, generation_source
                ) VALUES (
                  ${ws}, ${threadIdForLink}, ${ownerTurn}, ${input.caseId ?? settled?.case_id ?? null},
                  ${reviewId}, ${committed.draft.id}, ${settled?.id ?? null},
                  ${reviewForCheck.effectiveAudience}, 'manual_confirm'
                )
                ON CONFLICT (workspace_id, draft_version_id) DO NOTHING`);
            }
          },
          { userId },
        );
      }
      return committed;
    });
  }

  /**
   * Explicit server-side direct draft authorization variant (Section 6.2).
   * Used ONLY when the authenticated user issued an affirmative create command
   * (or supplied the last missing field of one) in chat or RFQ continuation.
   *
   * Guarantees:
   *  - Records true authorization_method ('chat_requested_draft' | 'rfq_requested_draft')
   *    — NEVER fabricates explicitConfirmation: true as if a human clicked a modal!
   *  - Reuses prepareConfirmation live evaluation, dependency checks, approval policy,
   *    immutable draft commit, and PDF rendering.
   *  - Atomically links conversation_turn_artifacts to the exact ownerTurnId.
   *  - Never calls issueDraft, bypasses approval, or sends externally.
   */
  async authorizeAndGenerateDirectDraft(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      threadId: string;
      ownerTurnId: string;
      caseId?: string | null;
      authorizationMethod: 'chat_requested_draft' | 'rfq_requested_draft';
      authorizationEvidence: {
        sourceTurnId: string;
        clarifyingTurnIds?: string[];
        operation: string;
        inputRevision: number;
      };
      prefetchedReview?: Awaited<ReturnType<QuotationsService['getReview']>>;
      isFreshReview?: boolean;
    },
    canViewAll = false,
  ) {
    // 1) Idempotent replay by idempotencyKey (skip separate pre-tx when caller just created a brand-new review;
    //    the commit tx still checks idempotency_key atomically before insert!)
    if (!input.isFreshReview) {
      const existingByIdem = await this.database.withTenant(ws, (tx) =>
        one<{
          id: string;
          review_id: string;
          version_number: number;
          draft_code: string;
          template_id: QuoteTemplateId | null;
          template_version: string | null;
          approval_status: string;
          snapshot_digest: string;
          snapshot_payload: Record<string, unknown>;
          totals_json: Record<string, unknown>;
          pdf_status: 'queued' | 'rendering' | 'ready' | 'failed' | null;
          pdf_page_count: number | null;
          pdf_size_bytes: number | null;
          pdf_render_ms: number | null;
          pdf_error: string | null;
          created_at: string;
        }>(
          tx,
          sql`SELECT id, review_id, version_number, draft_code, template_id, template_version,
                     approval_status, snapshot_digest, snapshot_payload, totals_json,
                     pdf_status, pdf_page_count, pdf_size_bytes, pdf_render_ms, pdf_error, created_at
              FROM quote_draft_versions
              WHERE workspace_id = ${ws} AND idempotency_key = ${input.idempotencyKey}`,
        ),
      );
      if (existingByIdem) {
        if (existingByIdem.review_id !== reviewId) {
          throw apiError(
            HttpStatus.CONFLICT,
            'idempotency_conflict',
            'Direct draft idempotency key was already used for a different review.',
          );
        }
        return {
          idempotentReplay: true,
          authorizationMethod: input.authorizationMethod,
          draft: {
            id: existingByIdem.id,
            reviewId: existingByIdem.review_id,
            versionNumber: existingByIdem.version_number,
            draftCode: existingByIdem.draft_code,
            templateId: existingByIdem.template_id ?? '01-executive-letter',
            templateVersion: existingByIdem.template_version ?? '1.0.0',
            approvalStatus: existingByIdem.approval_status,
            snapshotDigest: existingByIdem.snapshot_digest,
            snapshot: existingByIdem.snapshot_payload,
            totals: normalizeCanonicalTotals(existingByIdem.totals_json),
            pdfStatus: existingByIdem.pdf_status ?? 'ready',
            pdfPageCount: existingByIdem.pdf_page_count,
            pdfSizeBytes: existingByIdem.pdf_size_bytes,
            pdfRenderMs: existingByIdem.pdf_render_ms,
            pdfError: existingByIdem.pdf_error,
            createdAt: existingByIdem.created_at,
          },
        };
      }
    }

    // 2) Run full live evaluation & snapshot preparation via prepareConfirmation
    const prepared = await this.prepareConfirmation(
      ws,
      userId,
      effectiveAudience,
      reviewId,
      {
        expectedRevision: input.expectedRevision,
        audience: effectiveAudience,
        acknowledgeUnresolvedExclusions: false,
      },
      canViewAll,
      input.prefetchedReview,
    );

    const liveTaxSettings = await this.pricing.getTaxSettings(ws);
    const committed = await this.database.withTenant(
      ws,
      async (tx) => {
        // Record true server-side authorization provenance on the challenge row (never forged human click)
        await tx.execute(sql`
          UPDATE quote_confirmation_challenges
          SET authorization_method = ${input.authorizationMethod},
              authorization_evidence_json = ${jsonb(input.authorizationEvidence)},
              owner_turn_id = ${input.ownerTurnId},
              case_id = ${input.caseId ?? null}
          WHERE workspace_id = ${ws} AND id = ${prepared.challengeId}`);

        const review = await one<{
          id: string;
          revision: number;
          status: QuoteReviewStatus;
          effective_audience: Projection;
          buyer_name: string | null;
          currency: string | null;
        }>(
          tx,
          sql`SELECT id, revision, status, effective_audience, buyer_name, currency
              FROM quote_reviews
              WHERE workspace_id = ${ws} AND id = ${reviewId}
              FOR UPDATE`,
        );
        if (!review || review.status === 'CANCELLED') {
          throw apiError(HttpStatus.CONFLICT, 'review_unavailable', 'Quote review is no longer active.');
        }
        if (review.revision !== prepared.expectedRevision) {
          throw apiError(
            HttpStatus.CONFLICT,
            'review_revision_conflict',
            'Quote review changed concurrently during direct draft preparation.',
          );
        }

        const verRow = await one<{ max_ver: number }>(
          tx,
          sql`SELECT COALESCE(max(version_number), 0)::int AS max_ver
              FROM quote_draft_versions
              WHERE workspace_id = ${ws} AND review_id = ${reviewId}`,
        );
        const versionNumber = (verRow?.max_ver ?? 0) + 1;
        const draftCode = `QT-${reviewId.slice(0, 6).toUpperCase()}-V${versionNumber}`;

        const snapshot = prepared.snapshot as {
          totals?: { grandTotal?: string | null };
          templateId?: QuoteTemplateId;
          templateVersion?: string;
          logoAssetHash?: string | null;
          locale?: string;
          includedLines?: Array<{ priceEvidenceId?: string | null; stockObservationId?: string | null }>;
        };
        const approvalPolicy = this.evaluateApprovalRequirement(
          liveTaxSettings,
          snapshot.totals?.grandTotal ?? null,
        );
        const approvalStatus = approvalPolicy.required ? 'pending_approval' : 'not_required';
        const evidenceRefs = (snapshot.includedLines ?? []).flatMap((l) => [
          ...(l.priceEvidenceId ? [{ evidenceId: l.priceEvidenceId, kind: 'price' }] : []),
          ...(l.stockObservationId ? [{ observationId: l.stockObservationId, kind: 'stock' }] : []),
        ]);

        const tplId: QuoteTemplateId = snapshot.templateId ?? '01-executive-letter';
        const tplVer = snapshot.templateVersion ?? '1.0.0';
        const logoHash = snapshot.logoAssetHash ?? null;
        const locale = snapshot.locale ?? 'en-IN';
        const pdfCacheKey = createHash('sha256')
          .update(
            JSON.stringify([
              ws,
              reviewId,
              versionNumber,
              review.effective_audience,
              prepared.snapshotDigest,
              tplId,
              tplVer,
              logoHash,
              locale,
            ]),
          )
          .digest('hex');

        const draft = await one<{ id: string; created_at: string }>(
          tx,
          sql`INSERT INTO quote_draft_versions (
                workspace_id, review_id, version_number, draft_code, confirmation_challenge_id,
                idempotency_key, effective_audience, buyer_name, currency, snapshot_digest,
                snapshot_payload, totals_json, source_versions, evidence_refs, created_by, approval_status,
                template_id, template_version, logo_asset_hash, locale, pdf_status, pdf_cache_key,
                authorization_method, owner_turn_id, case_id
              ) VALUES (
                ${ws}, ${reviewId}, ${versionNumber}, ${draftCode}, ${prepared.challengeId},
                ${input.idempotencyKey}, ${review.effective_audience}, ${review.buyer_name},
                ${review.currency}, ${prepared.snapshotDigest},
                ${JSON.stringify(prepared.snapshot)}::jsonb,
                ${JSON.stringify(snapshot.totals ?? {})}::jsonb,
                '[]'::jsonb, ${JSON.stringify(evidenceRefs)}::jsonb, ${userId}, ${approvalStatus},
                ${tplId}, ${tplVer}, ${logoHash}, ${locale}, 'queued', ${pdfCacheKey},
                ${input.authorizationMethod}, ${input.ownerTurnId}, ${input.caseId ?? null}
              ) RETURNING id, created_at`,
        );

        await tx.execute(sql`
          UPDATE quote_confirmation_challenges
          SET consumed_at = now(), idempotency_key = ${input.idempotencyKey}, draft_version_id = ${draft!.id}
          WHERE workspace_id = ${ws} AND id = ${prepared.challengeId}`);

        await tx.execute(sql`
          UPDATE quote_reviews
          SET status = 'DRAFT_CREATED', updated_by = ${userId}, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${reviewId}`);

        // Commit durable per-turn artifact ownership atomically with the draft version!
        await tx.execute(sql`
          INSERT INTO conversation_turn_artifacts (
            workspace_id, thread_id, owner_turn_id, case_id, review_id,
            draft_version_id, audience, generation_source
          ) VALUES (
            ${ws}, ${input.threadId}, ${input.ownerTurnId}, ${input.caseId ?? null},
            ${reviewId}, ${draft!.id}, ${review.effective_audience}, ${input.authorizationMethod}
          )
          ON CONFLICT (workspace_id, draft_version_id) DO NOTHING`);

        let approvalId: string | null = null;
        if (approvalPolicy.required) {
          const ap = await one<{ id: string }>(
            tx,
            sql`INSERT INTO quote_approvals (
                  workspace_id, draft_version_id, requested_by, status, policy_reason
                ) VALUES (
                  ${ws}, ${draft!.id}, ${userId}, 'pending', ${approvalPolicy.reason}
                ) RETURNING id`,
          );
          approvalId = ap?.id ?? null;
        }

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.draft.direct_authorized',
          targetType: 'quote_draft_version',
          targetId: draft!.id,
          metadata: {
            reviewId,
            draftCode,
            versionNumber,
            templateId: tplId,
            challengeId: prepared.challengeId,
            snapshotDigest: prepared.snapshotDigest,
            authorizationMethod: input.authorizationMethod,
            ownerTurnId: input.ownerTurnId,
            caseId: input.caseId ?? null,
            approvalStatus,
            approvalId,
          },
        });

        return {
          idempotentReplay: false,
          authorizationMethod: input.authorizationMethod,
          draft: {
            id: draft!.id,
            reviewId,
            versionNumber,
            draftCode,
            templateId: tplId,
            templateVersion: tplVer,
            approvalStatus,
            approvalId,
            approvalPolicyReason: approvalPolicy.reason,
            snapshotDigest: prepared.snapshotDigest,
            snapshot: prepared.snapshot,
            totals: normalizeCanonicalTotals(snapshot.totals as Record<string, unknown> | undefined),
            pdfStatus: 'queued' as 'queued' | 'rendering' | 'ready' | 'failed',
            pdfPageCount: null as number | null,
            pdfSizeBytes: null as number | null,
            pdfRenderMs: null as number | null,
            pdfError: null as string | null,
            createdAt: draft!.created_at,
          },
        };
      },
      { userId },
    );

    // Render PDF outside transaction locks so DB connections are never held during Chromium PDF render
    const rendered = await this.renderDraftPdfArtifact(ws, userId, committed.draft.id, effectiveAudience, {
      settleWorkflowReviewId: reviewId,
      authorizationMethod: input.authorizationMethod,
    });
    committed.draft.pdfStatus = rendered.pdfStatus;
    committed.draft.pdfPageCount = rendered.pageCount;
    committed.draft.pdfSizeBytes = rendered.sizeBytes;
    committed.draft.pdfRenderMs = rendered.renderMs;
    committed.draft.pdfError = rendered.error;

    return committed;
  }

  /* ------------------- List Drafts & DRAFT-Watermarked PDF Export -------- */

  async listDrafts(ws: string, effectiveAudience: Projection, limit = 30, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        review_id: string;
        version_number: number;
        draft_code: string;
        effective_audience: string;
        buyer_name: string | null;
        currency: string | null;
        approval_status: string;
        snapshot_digest: string;
        totals_json: Record<string, unknown>;
        created_by: string | null;
        created_by_name: string | null;
        created_by_role: string | null;
        is_own_draft: boolean;
        created_at: string;
      }>(
        tx,
        sql`SELECT d.id, d.review_id, d.version_number, d.draft_code, d.effective_audience, d.buyer_name,
                   d.currency, d.approval_status, d.snapshot_digest, d.totals_json, d.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   COALESCE(m.role, 'member') AS created_by_role,
                   ${actor ? sql`(d.created_by = ${actor.userId})` : sql`true`} AS is_own_draft,
                   d.created_at
            FROM quote_draft_versions d
            LEFT JOIN users u ON u.id = d.created_by
            LEFT JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = d.created_by
            WHERE d.workspace_id = ${ws}
              ${effectiveAudience === 'buyer' ? sql`AND d.effective_audience = 'buyer'` : sql``}
              ${actor && !actor.canViewAll ? sql`AND d.created_by = ${actor.userId}` : sql``}
            ORDER BY d.created_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  /**
   * Enriched, strictly separated Quotation & Review File Manager with precision search:
   *  - Draft Quotations stay strictly separate from RFQs, while supporting cross-search
   *    via linked `rfq_job_id` / RFQ filename ONLY when a quotation was actually generated.
   *  - If a query matches uploaded RFQ(s) that have NO quotation generated yet, surfaces
   *    them honestly in `unmatchedRfqHints` without polluting quotation results.
   */
  async listLibrary(
    ws: string,
    effectiveAudience: Projection,
    input: {
      q?: string;
      threadId?: string;
      rfqJobId?: string;
      approvalStatus?: string;
      linkedToRfq?: 'all' | 'rfq_only' | 'direct_only';
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
    },
    actor?: ConversationActorScope,
  ) {
    const parsedQuery = parseCommercialSearchQuery(input.q ?? '');
    const fetchLimit = parsedQuery.hasCriteria ? 200 : Math.min(150, Math.max(1, input.limit ?? 80));

    return this.database.withTenant(ws, async (tx) => {
      const [draftRows, reviewRows] = await Promise.all([
        q<{
          id: string;
          review_id: string;
          thread_id: string | null;
          thread_title: string | null;
          rfq_job_id: string | null;
          version_number: number;
          draft_code: string;
          effective_audience: string;
          buyer_name: string | null;
          buyer_details_json: Record<string, unknown>;
          currency: string | null;
          approval_status: string;
          snapshot_digest: string;
          snapshot_payload: Record<string, unknown>;
          totals_json: Record<string, unknown>;
          template_id: string;
          pdf_status: string;
          pdf_page_count: number | null;
          pdf_size_bytes: number | null;
          lifecycle_state: string | null;
          issued_at: string | null;
          created_by: string | null;
          created_by_name: string | null;
          created_by_role: string | null;
          is_own_draft: boolean;
          created_at: string;
        }>(
          tx,
          sql`SELECT d.id, d.review_id, qr.thread_id, th.title AS thread_title, qr.rfq_job_id,
                     d.version_number, d.draft_code, d.effective_audience, d.buyer_name,
                     qr.buyer_details_json, d.currency, d.approval_status, d.snapshot_digest,
                     d.snapshot_payload, d.totals_json, d.template_id, d.pdf_status,
                     d.pdf_page_count, d.pdf_size_bytes, d.lifecycle_state, d.issued_at, d.created_by,
                     COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                     COALESCE(m.role, 'member') AS created_by_role,
                     ${actor ? sql`(d.created_by = ${actor.userId})` : sql`true`} AS is_own_draft,
                     d.created_at
              FROM quote_draft_versions d
              JOIN quote_reviews qr ON qr.workspace_id = d.workspace_id AND qr.id = d.review_id
              LEFT JOIN conversation_threads th ON th.workspace_id = qr.workspace_id AND th.id = qr.thread_id
              LEFT JOIN users u ON u.id = d.created_by
              LEFT JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = d.created_by
              WHERE d.workspace_id = ${ws}
                ${effectiveAudience === 'buyer' ? sql`AND d.effective_audience = 'buyer'` : sql``}
                ${actor && !actor.canViewAll ? sql`AND d.created_by = ${actor.userId}` : sql``}
                ${input.threadId ? sql`AND qr.thread_id = ${input.threadId}` : sql``}
                ${input.rfqJobId ? sql`AND qr.rfq_job_id = ${input.rfqJobId}` : sql``}
                ${input.approvalStatus && input.approvalStatus !== 'all' ? sql`AND d.approval_status = ${input.approvalStatus}` : sql``}
                ${input.dateFrom ? sql`AND d.created_at >= ${input.dateFrom}::timestamptz` : sql``}
                ${input.dateTo ? sql`AND d.created_at <= (${input.dateTo}::date + interval '1 day')` : sql``}
              ORDER BY d.created_at DESC
              LIMIT ${fetchLimit}`,
        ),
        q<{
          id: string;
          thread_id: string | null;
          thread_title: string | null;
          rfq_job_id: string | null;
          buyer_name: string | null;
          buyer_scope: string | null;
          buyer_details_json: Record<string, unknown>;
          terms_json: Record<string, unknown>;
          effective_audience: string;
          currency: string | null;
          status: string;
          revision: number;
          template_id: string;
          totals_json: Record<string, unknown>;
          unresolved_decisions: unknown[];
          line_count: number;
          draft_count: number;
          created_by: string | null;
          created_by_name: string | null;
          created_by_role: string | null;
          is_own_review: boolean;
          updated_at: string;
          created_at: string;
        }>(
          tx,
          sql`SELECT r.id, r.thread_id, th.title AS thread_title, r.rfq_job_id,
                     r.buyer_name, r.buyer_scope, r.buyer_details_json, r.terms_json,
                     r.effective_audience, r.currency, r.status, r.revision, r.template_id,
                     r.totals_json, r.unresolved_decisions, r.created_by,
                     COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                     COALESCE(m.role, 'member') AS created_by_role,
                     ${actor ? sql`(r.created_by = ${actor.userId})` : sql`true`} AS is_own_review,
                     (SELECT count(*)::int FROM quote_review_lines l WHERE l.workspace_id = r.workspace_id AND l.review_id = r.id) AS line_count,
                     (SELECT count(*)::int FROM quote_draft_versions d WHERE d.workspace_id = r.workspace_id AND d.review_id = r.id) AS draft_count,
                     r.updated_at, r.created_at
              FROM quote_reviews r
              LEFT JOIN conversation_threads th ON th.workspace_id = r.workspace_id AND th.id = r.thread_id
              LEFT JOIN users u ON u.id = r.created_by
              LEFT JOIN memberships m ON m.workspace_id = r.workspace_id AND m.user_id = r.created_by
              WHERE r.workspace_id = ${ws}
                ${effectiveAudience === 'buyer' ? sql`AND r.effective_audience = 'buyer'` : sql``}
                ${actor && !actor.canViewAll ? sql`AND r.created_by = ${actor.userId}` : sql``}
                ${input.threadId ? sql`AND r.thread_id = ${input.threadId}` : sql``}
                ${input.rfqJobId ? sql`AND r.rfq_job_id = ${input.rfqJobId}` : sql``}
                ${input.dateFrom ? sql`AND r.created_at >= ${input.dateFrom}::timestamptz` : sql``}
                ${input.dateTo ? sql`AND r.created_at <= (${input.dateTo}::date + interval '1 day')` : sql``}
              ORDER BY r.updated_at DESC
              LIMIT ${fetchLimit}`,
        ),
      ]);

      const rfqIds = [
        ...new Set([
          ...draftRows.map((d) => d.rfq_job_id).filter((v): v is string => Boolean(v)),
          ...reviewRows.map((r) => r.rfq_job_id).filter((v): v is string => Boolean(v)),
        ]),
      ];

      const reviewIdsForLines = reviewRows.map((r) => r.id);

      const [linkedRfqRows, linkedRfqAtts, reviewLineSnippets] = await Promise.all([
        rfqIds.length > 0
          ? q<{ id: string; summary_text: string | null; manifest: Record<string, unknown>; status: string; created_at: string }>(
              tx,
              sql`SELECT id, summary_text, manifest, status, created_at
                  FROM rfq_jobs
                  WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(rfqIds)})`,
            )
          : Promise.resolve([]),
        rfqIds.length > 0
          ? q<{ rfq_job_id: string; file_name: string; format: string }>(
              tx,
              sql`SELECT rfq_job_id, file_name, format
                  FROM rfq_job_attachments
                  WHERE workspace_id = ${ws} AND rfq_job_id = ANY(${uuidArray(rfqIds)})
                  ORDER BY ordinal ASC`,
            )
          : Promise.resolve([]),
        reviewIdsForLines.length > 0
          ? q<{ review_id: string; item_code: string | null; item_title: string | null; requirement_text: string }>(
              tx,
              sql`SELECT review_id, item_code, item_title, requirement_text
                  FROM (
                    SELECT review_id, item_code, item_title, requirement_text,
                           row_number() OVER (PARTITION BY review_id ORDER BY ordinal ASC) AS rn
                    FROM quote_review_lines
                    WHERE workspace_id = ${ws} AND review_id = ANY(${uuidArray(reviewIdsForLines)})
                  ) t
                  WHERE t.rn <= 25`,
            )
          : Promise.resolve([]),
      ]);

      const rfqById = new Map(linkedRfqRows.map((r) => [r.id, r]));
      const rfqFileNamesByJob = new Map<string, string[]>();
      for (const a of linkedRfqAtts) {
        rfqFileNamesByJob.set(a.rfq_job_id, [...(rfqFileNamesByJob.get(a.rfq_job_id) ?? []), a.file_name]);
      }

      const linesByReview = new Map<string, typeof reviewLineSnippets>();
      for (const l of reviewLineSnippets) {
        linesByReview.set(l.review_id, [...(linesByReview.get(l.review_id) ?? []), l]);
      }

      const drafts = draftRows
        .filter((d) => {
          if (input.linkedToRfq === 'rfq_only') return Boolean(d.rfq_job_id);
          if (input.linkedToRfq === 'direct_only') return !d.rfq_job_id;
          return true;
        })
        .map((d) => {
          const snap = (d.snapshot_payload ?? {}) as {
            buyer?: Record<string, unknown>;
            includedLines?: Array<Record<string, unknown>>;
            terms?: Record<string, unknown>;
            validUntil?: string | null;
          };
          const snapBuyer = snap.buyer ?? {};
          const bd = d.buyer_details_json ?? {};
          const buyerName =
            (typeof snapBuyer.legalName === 'string' && snapBuyer.legalName.trim()) ||
            d.buyer_name ||
            null;
          const contactName =
            (typeof snapBuyer.contactName === 'string' && snapBuyer.contactName.trim()) ||
            (typeof bd.contactName === 'string' && bd.contactName.trim()) ||
            null;
          const buyerEmail =
            (typeof snapBuyer.email === 'string' && snapBuyer.email.trim()) ||
            (typeof bd.email === 'string' && bd.email.trim()) ||
            null;
          const buyerPhone =
            (typeof snapBuyer.phone === 'string' && snapBuyer.phone.trim()) ||
            (typeof bd.phone === 'string' && bd.phone.trim()) ||
            null;
          const buyerTaxId =
            (typeof snapBuyer.taxId === 'string' && snapBuyer.taxId.trim()) ||
            (typeof bd.taxId === 'string' && bd.taxId.trim()) ||
            null;
          const buyerLocation = [
            typeof snapBuyer.address === 'string' ? snapBuyer.address : bd.address,
            typeof snapBuyer.cityStateZip === 'string' ? snapBuyer.cityStateZip : bd.cityStateZip,
            typeof snapBuyer.country === 'string' ? snapBuyer.country : bd.country,
          ]
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .join(', ');
          const referenceNumber = typeof bd.referenceNumber === 'string' ? bd.referenceNumber.trim() : null;
          const projectTitle = typeof bd.projectTitle === 'string' ? bd.projectTitle.trim() : null;
          const validUntil = typeof snap.validUntil === 'string' ? snap.validUntil : null;

          const snapLines = Array.isArray(snap.includedLines) ? snap.includedLines : [];
          const itemCodes = snapLines
            .map((l) => (typeof l.itemCode === 'string' ? l.itemCode : null))
            .filter((v): v is string => Boolean(v));
          const itemTitles = snapLines
            .map((l) =>
              typeof l.itemTitle === 'string' && l.itemTitle.trim()
                ? l.itemTitle.trim()
                : typeof l.requirementText === 'string'
                  ? l.requirementText.trim()
                  : null,
            )
            .filter((v): v is string => Boolean(v));

          const rfqFiles = d.rfq_job_id ? (rfqFileNamesByJob.get(d.rfq_job_id) ?? []) : [];
          const rfqRow = d.rfq_job_id ? rfqById.get(d.rfq_job_id) : undefined;
          const rfqIntel = rfqRow
            ? coerceRfqDocumentIntelligence(rfqRow.manifest, { fileNames: rfqFiles, summaryText: rfqRow.summary_text })
            : null;

          const summaryParts: string[] = [];
          if (buyerName) summaryParts.push(`For ${buyerName}`);
          if (projectTitle) summaryParts.push(projectTitle);
          if (buyerTaxId) summaryParts.push(`Tax ID: ${buyerTaxId.toUpperCase()}`);
          if (snapLines.length > 0) {
            summaryParts.push(`${snapLines.length} item(s): ${itemTitles.slice(0, 3).join(', ')}`);
          }
          if (rfqFiles.length > 0) summaryParts.push(`From RFQ: ${rfqFiles[0]}`);
          const shortSummary = summaryParts.join(' · ') || `${d.draft_code} quotation`;

          const keywords = [
            ...new Set([
              d.draft_code,
              ...(buyerName ? [buyerName] : []),
              ...(buyerTaxId ? [buyerTaxId.toUpperCase()] : []),
              ...(projectTitle ? [projectTitle] : []),
              ...(referenceNumber ? [referenceNumber] : []),
              ...itemCodes.slice(0, 12),
              ...(rfqIntel?.keywords.slice(0, 12) ?? []),
            ]),
          ];

          const hit = evaluateCommercialSearch(parsedQuery, {
            id: d.id,
            threadId: d.thread_id,
            threadTitle: d.thread_title,
            rfqJobId: d.rfq_job_id,
            draftCodes: [d.draft_code],
            clientNames: [buyerName, contactName].filter((v): v is string => Boolean(v)),
            emails: [buyerEmail, ...(rfqIntel?.emails ?? [])].filter((v): v is string => Boolean(v)),
            phones: [buyerPhone, ...(rfqIntel?.phones ?? [])].filter((v): v is string => Boolean(v)),
            gstins: [buyerTaxId, ...(rfqIntel?.gstins ?? [])].filter((v): v is string => Boolean(v)),
            taxIds: [buyerTaxId, ...(rfqIntel?.taxIds ?? [])].filter((v): v is string => Boolean(v)),
            referenceNumbers: [referenceNumber, ...(rfqIntel?.referenceNumbers ?? [])].filter((v): v is string => Boolean(v)),
            dates: [d.created_at, validUntil, ...(rfqIntel?.documentDates ?? []), ...(rfqIntel?.documentDateLabels ?? [])].filter(
              (v): v is string => Boolean(v),
            ),
            locations: [buyerLocation, ...(rfqIntel?.locations ?? [])].filter((v): v is string => Boolean(v)),
            itemCodes,
            itemTitles,
            keywords,
            creatorName: d.created_by_name,
            creatorRole: d.created_by_role,
            shortSummary,
            rawExcerpt: rfqIntel?.rawExcerpt ?? null,
            linkedRfqNames: rfqFiles,
          });

          return {
            id: d.id,
            reviewId: d.review_id,
            threadId: d.thread_id,
            threadTitle: d.thread_title,
            rfqJobId: d.rfq_job_id,
            linkedRfqFileNames: rfqFiles,
            versionNumber: d.version_number,
            draftCode: d.draft_code,
            lifecycleState: d.lifecycle_state ?? (d.approval_status === 'pending_approval' ? 'pending_approval' : 'draft'),
            issuedAt: d.issued_at ?? null,
            effectiveAudience: d.effective_audience,
            buyerName,
            contactName,
            buyerEmail,
            buyerPhone,
            buyerTaxId,
            buyerLocation: buyerLocation || null,
            referenceNumber,
            projectTitle,
            validUntil,
            currency: d.currency,
            approvalStatus: d.approval_status,
            snapshotDigest: d.snapshot_digest,
            templateId: d.template_id,
            pdfStatus: d.pdf_status,
            pdfPageCount: d.pdf_page_count,
            pdfSizeBytes: d.pdf_size_bytes,
            lineCount: snapLines.length,
            totals: d.totals_json,
            shortSummary,
            keywords,
            createdBy: d.created_by,
            createdByName: d.created_by_name,
            createdByRole: d.created_by_role,
            isOwnDraft: d.is_own_draft,
            createdAt: d.created_at,
            matchScore: hit.score,
            matchReasons: hit.matchReasons,
            _matched: hit.matched,
          };
        })
        .filter((item) => item._matched)
        .sort((a, b) => {
          if (parsedQuery.hasCriteria && b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        })
        .map(({ _matched: _ignore, ...rest }) => rest);

      const reviews = reviewRows
        .filter((r) => {
          if (input.linkedToRfq === 'rfq_only') return Boolean(r.rfq_job_id);
          if (input.linkedToRfq === 'direct_only') return !r.rfq_job_id;
          return true;
        })
        .map((r) => {
          const bd = r.buyer_details_json ?? {};
          const buyerEmail = typeof bd.email === 'string' && bd.email.trim() ? bd.email.trim() : null;
          const buyerTaxId = typeof bd.taxId === 'string' && bd.taxId.trim() ? bd.taxId.trim() : null;
          const contactName = typeof bd.contactName === 'string' && bd.contactName.trim() ? bd.contactName.trim() : null;
          const buyerLocation = [bd.address, bd.cityStateZip, bd.country]
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .join(', ');
          const rfqFiles = r.rfq_job_id ? (rfqFileNamesByJob.get(r.rfq_job_id) ?? []) : [];
          const revLines = linesByReview.get(r.id) ?? [];
          const itemCodes = revLines.map((l) => l.item_code).filter((v): v is string => Boolean(v));
          const itemTitles = revLines.map((l) => l.item_title || l.requirement_text).filter(Boolean);
          const shortSummary =
            `${r.buyer_name || 'Buyer TBD'} · ${r.line_count} line(s)` +
            (rfqFiles.length > 0 ? ` · From RFQ: ${rfqFiles[0]}` : ' · Direct thread quote');

          const hit = evaluateCommercialSearch(parsedQuery, {
            id: r.id,
            threadId: r.thread_id,
            threadTitle: r.thread_title,
            rfqJobId: r.rfq_job_id,
            clientNames: [r.buyer_name, contactName].filter((v): v is string => Boolean(v)),
            emails: buyerEmail ? [buyerEmail] : [],
            gstins: buyerTaxId ? [buyerTaxId] : [],
            taxIds: buyerTaxId ? [buyerTaxId] : [],
            dates: [r.created_at, r.updated_at],
            locations: buyerLocation ? [buyerLocation] : [],
            itemCodes,
            itemTitles,
            keywords: [...itemCodes.slice(0, 8), ...(rfqFiles.slice(0, 2))],
            creatorName: r.created_by_name,
            creatorRole: r.created_by_role,
            shortSummary,
            linkedRfqNames: rfqFiles,
          });

          return {
            id: r.id,
            threadId: r.thread_id,
            threadTitle: r.thread_title,
            rfqJobId: r.rfq_job_id,
            linkedRfqFileNames: rfqFiles,
            buyerName: r.buyer_name,
            contactName,
            buyerEmail,
            buyerTaxId,
            effectiveAudience: r.effective_audience,
            currency: r.currency,
            status: r.status,
            revision: r.revision,
            templateId: r.template_id,
            totals: r.totals_json,
            unresolvedCount: Array.isArray(r.unresolved_decisions) ? r.unresolved_decisions.length : 0,
            lineCount: r.line_count,
            draftCount: r.draft_count,
            shortSummary,
            createdBy: r.created_by,
            createdByName: r.created_by_name,
            createdByRole: r.created_by_role,
            isOwnReview: r.is_own_review,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            matchScore: hit.score,
            matchReasons: hit.matchReasons,
            _matched: hit.matched,
          };
        })
        .filter((item) => item._matched)
        .sort((a, b) => {
          if (parsedQuery.hasCriteria && b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        })
        .map(({ _matched: _ignore, ...rest }) => rest);

      // Strictly honest cross-check: if the user searched inside Draft Quotations and matched
      // authorized RFQs that NEVER produced a quotation draft, surface a clear informational hint!
      let unmatchedRfqHints: Array<{
        rfqJobId: string;
        fileNames: string[];
        threadId: string | null;
        threadTitle: string | null;
        status: string;
        hasActiveReview: boolean;
        reviewId: string | null;
        shortSummary: string;
        createdAt: string;
      }> = [];

      if (parsedQuery.hasCriteria && drafts.length === 0) {
        const candidateRfqs = await q<{
          id: string;
          thread_id: string | null;
          thread_title: string | null;
          status: string;
          summary_text: string | null;
          manifest: Record<string, unknown>;
          created_at: string;
        }>(
          tx,
          sql`SELECT r.id, r.thread_id, th.title AS thread_title, r.status, r.summary_text, r.manifest, r.created_at
              FROM rfq_jobs r
              LEFT JOIN conversation_threads th ON th.workspace_id = r.workspace_id AND th.id = r.thread_id
              WHERE r.workspace_id = ${ws}
                ${effectiveAudience === 'buyer' ? sql`AND r.effective_audience = 'buyer'` : sql``}
                ${actor && !actor.canViewAll ? sql`AND r.created_by = ${actor.userId}` : sql``}
              ORDER BY r.created_at DESC
              LIMIT 100`,
        );

        if (candidateRfqs.length > 0) {
          const cIds = candidateRfqs.map((c) => c.id);
          const [cAtts, cReviews] = await Promise.all([
            q<{ rfq_job_id: string; file_name: string }>(
              tx,
              sql`SELECT rfq_job_id, file_name FROM rfq_job_attachments
                  WHERE workspace_id = ${ws} AND rfq_job_id = ANY(${uuidArray(cIds)})`,
            ),
            q<{ id: string; rfq_job_id: string | null; draft_count: number }>(
              tx,
              sql`SELECT qr.id, qr.rfq_job_id,
                         (SELECT count(*)::int FROM quote_draft_versions qd WHERE qd.workspace_id = qr.workspace_id AND qd.review_id = qr.id) AS draft_count
                  FROM quote_reviews qr
                  WHERE qr.workspace_id = ${ws} AND qr.rfq_job_id = ANY(${uuidArray(cIds)}) AND qr.status <> 'CANCELLED'`,
            ),
          ]);

          const attsMap = new Map<string, string[]>();
          for (const a of cAtts) attsMap.set(a.rfq_job_id, [...(attsMap.get(a.rfq_job_id) ?? []), a.file_name]);

          const revMap = new Map<string, { id: string; hasDraft: boolean }>();
          for (const r of cReviews) {
            if (!r.rfq_job_id) continue;
            const prev = revMap.get(r.rfq_job_id);
            revMap.set(r.rfq_job_id, { id: r.id, hasDraft: (prev?.hasDraft ?? false) || r.draft_count > 0 });
          }

          unmatchedRfqHints = candidateRfqs
            .filter((r) => !revMap.get(r.id)?.hasDraft)
            .map((r) => {
              const files = attsMap.get(r.id) ?? [];
              const intel = coerceRfqDocumentIntelligence(r.manifest, {
                fileNames: files,
                summaryText: r.summary_text,
                threadTitle: r.thread_title,
              });
              const hit = evaluateCommercialSearch(parsedQuery, {
                id: r.id,
                threadId: r.thread_id,
                threadTitle: r.thread_title,
                rfqJobId: r.id,
                fileNames: files,
                clientNames: intel.clientNames,
                emails: intel.emails,
                gstins: intel.gstins,
                taxIds: intel.taxIds,
                referenceNumbers: intel.referenceNumbers,
                dates: [...intel.documentDates, ...intel.documentDateLabels, r.created_at],
                itemCodes: intel.itemCodes,
                keywords: intel.keywords,
                shortSummary: intel.shortSummary,
                rawExcerpt: intel.rawExcerpt,
              });
              return {
                rfqJobId: r.id,
                fileNames: files,
                threadId: r.thread_id,
                threadTitle: r.thread_title,
                status: r.status,
                hasActiveReview: Boolean(revMap.get(r.id)?.id),
                reviewId: revMap.get(r.id)?.id ?? null,
                shortSummary: intel.shortSummary,
                createdAt: r.created_at,
                _matched: hit.matched,
                _score: hit.score,
              };
            })
            .filter((h) => h._matched)
            .sort((a, b) => b._score - a._score)
            .slice(0, 5)
            .map(({ _matched: _m, _score: _s, ...rest }) => rest);
        }
      }

      return {
        drafts,
        reviews,
        totalDrafts: drafts.length,
        totalReviews: reviews.length,
        unmatchedRfqHints,
        stats: {
          totalDrafts: drafts.length,
          readyPdfCount: drafts.filter((d) => d.pdfStatus === 'ready').length,
          pendingApprovalCount: drafts.filter((d) => d.approvalStatus === 'pending_approval').length,
          totalReviews: reviews.length,
        },
      };
    });
  }

  async getDraft(ws: string, draftId: string, effectiveAudience: Projection, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, async (tx) => {
      const draft = await one<{
        id: string;
        review_id: string;
        version_number: number;
        draft_code: string;
        effective_audience: Projection;
        buyer_name: string | null;
        currency: string | null;
        approval_status: string;
        snapshot_digest: string;
        snapshot_payload: Record<string, unknown>;
        totals_json: Record<string, unknown>;
        evidence_refs: unknown[];
        template_id: QuoteTemplateId;
        template_version: string;
        logo_asset_hash: string | null;
        locale: string;
        pdf_object_key: string | null;
        pdf_status: 'queued' | 'rendering' | 'ready' | 'failed';
        pdf_sha256: string | null;
        pdf_size_bytes: number | null;
        pdf_page_count: number | null;
        pdf_render_ms: number | null;
        pdf_error: string | null;
        pdf_attempts: number;
        pdf_rendered_at: string | null;
        pdf_cache_key: string | null;
        lifecycle_state: 'draft' | 'pending_approval' | 'approved' | 'issued' | null;
        issued_at: string | null;
        issued_by: string | null;
        issued_object_key: string | null;
        issued_sha256: string | null;
        issued_size_bytes: number | null;
        issued_page_count: number | null;
        created_by: string | null;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, review_id, version_number, draft_code, effective_audience, buyer_name, currency,
                   approval_status, snapshot_digest, snapshot_payload, totals_json, evidence_refs,
                   template_id, template_version, logo_asset_hash, locale, pdf_object_key,
                   pdf_status, pdf_sha256, pdf_size_bytes, pdf_page_count, pdf_render_ms,
                   pdf_error, pdf_attempts, pdf_rendered_at, pdf_cache_key,
                   lifecycle_state, issued_at, issued_by, issued_object_key, issued_sha256,
                   issued_size_bytes, issued_page_count, created_by, created_at
            FROM quote_draft_versions
            WHERE workspace_id = ${ws} AND id = ${draftId}`,
      );
      if (!draft) throw apiError(HttpStatus.NOT_FOUND, 'quote_draft_not_found', 'Quotation draft version not found.');
      if (actor && !actor.canViewAll && draft.created_by !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'quote_draft_not_found', 'Quotation draft version not found.');
      }
      if (draft.effective_audience === 'internal' && effectiveAudience === 'buyer') {
        throw apiError(HttpStatus.FORBIDDEN, 'internal_draft_denied', 'Internal draft version cannot be accessed in buyer scope.');
      }
      const derivedLifecycle: 'draft' | 'pending_approval' | 'approved' | 'issued' =
        draft.lifecycle_state === 'issued'
          ? 'issued'
          : draft.approval_status === 'pending_approval'
            ? 'pending_approval'
            : draft.lifecycle_state === 'approved' || draft.approval_status === 'approved'
              ? 'approved'
              : 'draft';
      return {
        id: draft.id,
        reviewId: draft.review_id,
        versionNumber: draft.version_number,
        draftCode: draft.draft_code,
        effectiveAudience: draft.effective_audience,
        buyerName: draft.buyer_name,
        currency: draft.currency,
        approvalStatus: draft.approval_status,
        lifecycleState: derivedLifecycle,
        issuedAt: draft.issued_at ?? null,
        issuedBy: draft.issued_by ?? null,
        issuedObjectKey: draft.issued_object_key ?? null,
        issuedSha256: draft.issued_sha256 ?? null,
        issuedSizeBytes: draft.issued_size_bytes ?? null,
        issuedPageCount: draft.issued_page_count ?? null,
        snapshotDigest: draft.snapshot_digest,
        snapshot: draft.snapshot_payload,
        totals: normalizeCanonicalTotals(draft.totals_json),
        evidenceRefs: draft.evidence_refs,
        templateId: draft.template_id ?? '01-executive-letter',
        templateVersion: draft.template_version ?? '1.0.0',
        logoAssetHash: draft.logo_asset_hash,
        locale: draft.locale ?? 'en-IN',
        pdfObjectKey: draft.pdf_object_key,
        pdfStatus: draft.pdf_status ?? 'ready',
        pdfSha256: draft.pdf_sha256,
        pdfSizeBytes: draft.pdf_size_bytes,
        pdfPageCount: draft.pdf_page_count,
        pdfRenderMs: draft.pdf_render_ms,
        pdfError: draft.pdf_error,
        pdfAttempts: draft.pdf_attempts ?? 0,
        pdfRenderedAt: draft.pdf_rendered_at,
        pdfCacheKey: draft.pdf_cache_key,
        createdBy: draft.created_by,
        createdAt: draft.created_at,
      };
    });
  }

  private async buildQuoteDocumentFromDraft(
    ws: string,
    draft: Awaited<ReturnType<QuotationsService['getDraft']>>,
  ): Promise<QuoteDocument> {
    const snap = (draft.snapshot ?? {}) as Record<string, unknown>;
    const snapSeller = snap.seller as QuotePartyBlock | undefined;
    const seller = snapSeller?.legalName ? snapSeller : await this.resolveSellerProfile(ws);
    const buyerDetails = (snap.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const logoAssetId = typeof snap.sellerLogoAssetId === 'string' ? snap.sellerLogoAssetId : null;
    const [logoRes, sigRes] = await Promise.all([
      logoAssetId ? this.brandAssets.resolveSellerLogo(ws, logoAssetId) : Promise.resolve({ status: 'absent' as const }),
      this.brandAssets.resolveSellerSignature
        ? this.brandAssets.resolveSellerSignature(ws)
        : Promise.resolve({ status: 'absent' as const }),
    ]);
    const sellerLogo = logoRes.status === 'present' ? logoRes.logo : null;
    const sellerSignature = sigRes.status === 'present' ? sigRes.logo : null;

    const rawLines = (Array.isArray(snap.includedLines) ? snap.includedLines : []) as Array<Record<string, unknown>>;
    const includedLines = rawLines.map((l, idx) => {
      const unitPrice = typeof l.unitPrice === 'string' ? l.unitPrice : null;
      const quotedQuantity = typeof l.quotedQuantity === 'string' ? l.quotedQuantity : null;
      const discountPct = String(l.discountPct ?? '0');
      const discountAmount = typeof l.discountAmount === 'string' ? l.discountAmount : null;
      const calc = computeCanonicalLineAmounts({ unitPrice, quotedQuantity, discountPct, discountAmount });
      return {
        ordinal: idx + 1,
        itemCode: typeof l.itemCode === 'string' ? l.itemCode : null,
        itemTitle: typeof l.itemTitle === 'string' ? l.itemTitle : String(l.requirementText ?? 'Item'),
        itemKind: typeof l.itemKind === 'string' ? l.itemKind : 'product_variant',
        requirementText: String(l.requirementText ?? ''),
        description: typeof l.description === 'string' ? l.description : null,
        hsnSacCode: typeof l.hsnSacCode === 'string' ? l.hsnSacCode : null,
        requestedQuantity: quotedQuantity,
        quotedQuantity,
        unit: typeof l.unit === 'string' ? l.unit : null,
        billingBasis: typeof l.billingBasis === 'string' ? l.billingBasis : null,
        location: typeof l.location === 'string' ? l.location : 'default',
        siteName: typeof l.siteName === 'string' ? l.siteName : null,
        unitPrice,
        catalogUnitPrice: typeof l.catalogUnitPrice === 'string' ? l.catalogUnitPrice : null,
        priceOverridden: Boolean(l.priceOverridden),
        currency: typeof l.currency === 'string' ? l.currency : draft.currency,
        discountPct,
        discountAmount,
        taxRatePct: l.taxRatePct !== undefined && l.taxRatePct !== null ? String(l.taxRatePct) : null,
        lineGross: calc.lineGross,
        lineDiscount: calc.lineDiscount,
        lineSubtotal: typeof l.lineSubtotal === 'string' ? l.lineSubtotal : calc.lineSubtotal,
        stockStatus: typeof l.stockStatus === 'string' ? l.stockStatus : 'unknown',
        priceEvidenceId: draft.effectiveAudience === 'internal' && typeof l.priceEvidenceId === 'string' ? l.priceEvidenceId : null,
      };
    });

    const excludedLines = (Array.isArray(snap.excludedLines) ? snap.excludedLines : []).map((l, idx) => {
      const obj = l as Record<string, unknown>;
      return {
        ordinal: typeof obj.ordinal === 'number' ? obj.ordinal : idx + 1,
        requirementText: String(obj.requirementText ?? ''),
        reason: String(obj.reason ?? 'Excluded'),
      };
    });

    const totals = normalizeCanonicalTotals(
      { ...((snap.totals as Record<string, unknown>) ?? {}), currency: draft.currency },
      includedLines,
    );

      const termsObj = (snap.terms as QuoteDocument['terms']) ?? {};
      const validUntil =
        termsObj.validityDays && Number.isFinite(termsObj.validityDays)
          ? new Date(new Date(draft.createdAt).getTime() + termsObj.validityDays * 86_400_000).toISOString()
          : null;

      return {
        draftCode: draft.draftCode,
        versionNumber: draft.versionNumber,
        isPreview: false,
        lifecycleState: draft.lifecycleState,
        issuedAt: draft.issuedAt,
        createdAt: draft.createdAt,
        validUntil,
        timezone: 'Asia/Kolkata',
        locale: draft.locale ?? 'en-IN',
        effectiveAudience: draft.effectiveAudience,
        approvalStatus: draft.approvalStatus,
        snapshotDigest: draft.snapshotDigest,
        templateId: draft.templateId ?? '01-executive-letter',
        templateVersion: draft.templateVersion ?? '1.0.0',
        referenceNumber: buyerDetails.referenceNumber ?? null,
        projectTitle: buyerDetails.projectTitle ?? null,
        seller,
        sellerLogo,
        sellerSignature,
        buyer: {
          legalName: draft.buyerName?.trim() || '',
          contactName: buyerDetails.contactName ?? null,
          email: buyerDetails.email ?? null,
          phone: buyerDetails.phone ?? null,
          address: buyerDetails.address ?? null,
          city: buyerDetails.city ?? null,
          state: buyerDetails.state ?? null,
          stateCode: buyerDetails.stateCode ?? null,
          postalCode: buyerDetails.postalCode ?? null,
          cityStateZip: buyerDetails.cityStateZip ?? null,
          country: buyerDetails.country ?? null,
          taxId: buyerDetails.taxId ?? null,
        },
        shipTo:
          buyerDetails.shipToName || buyerDetails.shipToAddress || buyerDetails.shipToCity
            ? {
                legalName: buyerDetails.shipToName || draft.buyerName || 'Ship-To',
                contactName: buyerDetails.shipToContactName ?? null,
                phone: buyerDetails.shipToPhone ?? null,
                taxId: buyerDetails.shipToTaxId ?? null,
                address: buyerDetails.shipToAddress ?? null,
                city: buyerDetails.shipToCity ?? null,
                state: buyerDetails.shipToState ?? null,
                stateCode: buyerDetails.shipToStateCode ?? null,
                postalCode: buyerDetails.shipToPostalCode ?? null,
                country: buyerDetails.shipToCountry ?? null,
              }
            : null,
        includedLines,
        excludedLines,
        totals,
        terms: termsObj,
        bankDetails: ((snap.terms as { bankDetails?: QuoteDocument['bankDetails'] } | null)?.bankDetails ?? null),
        signatory: {
          name: buyerDetails.signatoryName?.trim() || null,
          title: buyerDetails.signatoryTitle?.trim() || null,
        },
        documentConfig:
          ((snap.terms as { documentConfig?: QuoteDocumentConfig | null } | null)?.documentConfig ?? null),
      };
  }

  /**
   * Renders and caches the immutable PDF bytes for a committed draft version.
   * Never mutates commercial totals; on failure retains the draft with `pdf_status = 'failed'`.
   */
  async renderDraftPdfArtifact(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    opts?: {
      settleWorkflowReviewId?: string;
      authorizationMethod?: 'chat_requested_draft' | 'rfq_requested_draft';
    },
  ): Promise<{
    pdfStatus: 'ready' | 'failed';
    pageCount: number | null;
    sizeBytes: number | null;
    renderMs: number | null;
    error: string | null;
  }> {
    // Load draft AND mark pdf_status='rendering' in ONE single transaction (saves 4 network RTTs!)
    const draft = await this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{
          id: string;
          review_id: string;
          version_number: number;
          draft_code: string;
          effective_audience: Projection;
          buyer_name: string | null;
          currency: string | null;
          approval_status: string;
          snapshot_digest: string;
          snapshot_payload: Record<string, unknown>;
          totals_json: Record<string, unknown>;
          evidence_refs: unknown[];
          template_id: QuoteTemplateId;
          template_version: string;
          logo_asset_hash: string | null;
          locale: string;
          pdf_object_key: string | null;
          pdf_status: 'queued' | 'rendering' | 'ready' | 'failed';
          pdf_sha256: string | null;
          pdf_size_bytes: number | null;
          pdf_page_count: number | null;
          pdf_render_ms: number | null;
          pdf_error: string | null;
          pdf_attempts: number;
          pdf_rendered_at: string | null;
          pdf_cache_key: string | null;
          lifecycle_state: 'draft' | 'pending_approval' | 'approved' | 'issued' | null;
          issued_at: string | null;
          issued_by: string | null;
          issued_object_key: string | null;
          issued_sha256: string | null;
          issued_size_bytes: number | null;
          issued_page_count: number | null;
          created_by: string | null;
          created_at: string;
        }>(
          tx,
          sql`UPDATE quote_draft_versions
              SET pdf_status = 'rendering', pdf_attempts = pdf_attempts + 1, pdf_error = NULL
              WHERE workspace_id = ${ws} AND id = ${draftId}
              RETURNING id, review_id, version_number, draft_code, effective_audience, buyer_name, currency,
                        approval_status, snapshot_digest, snapshot_payload, totals_json, evidence_refs,
                        template_id, template_version, logo_asset_hash, locale, pdf_object_key,
                        pdf_status, pdf_sha256, pdf_size_bytes, pdf_page_count, pdf_render_ms,
                        pdf_error, pdf_attempts, pdf_rendered_at, pdf_cache_key,
                        lifecycle_state, issued_at, issued_by, issued_object_key, issued_sha256,
                        issued_size_bytes, issued_page_count, created_by, created_at`,
        );
        if (!row) {
          throw apiError(HttpStatus.NOT_FOUND, 'quote_draft_not_found', 'Quotation draft version not found.');
        }
        if (row.effective_audience === 'internal' && effectiveAudience === 'buyer') {
          throw apiError(HttpStatus.FORBIDDEN, 'internal_draft_denied', 'Internal draft version cannot be accessed in buyer scope.');
        }
        const derivedLifecycle: 'draft' | 'pending_approval' | 'approved' | 'issued' =
          row.lifecycle_state === 'issued'
            ? 'issued'
            : row.approval_status === 'pending_approval'
              ? 'pending_approval'
              : row.lifecycle_state === 'approved' || row.approval_status === 'approved'
                ? 'approved'
                : 'draft';
        return {
          id: row.id,
          reviewId: row.review_id,
          versionNumber: row.version_number,
          draftCode: row.draft_code,
          effectiveAudience: row.effective_audience,
          buyerName: row.buyer_name,
          currency: row.currency,
          approvalStatus: row.approval_status,
          lifecycleState: derivedLifecycle,
          issuedAt: row.issued_at ?? null,
          issuedBy: row.issued_by ?? null,
          issuedObjectKey: row.issued_object_key ?? null,
          issuedSha256: row.issued_sha256 ?? null,
          issuedSizeBytes: row.issued_size_bytes ?? null,
          issuedPageCount: row.issued_page_count ?? null,
          snapshotDigest: row.snapshot_digest,
          snapshot: row.snapshot_payload,
          totals: normalizeCanonicalTotals(row.totals_json),
          evidenceRefs: row.evidence_refs,
          templateId: row.template_id ?? '01-executive-letter',
          templateVersion: row.template_version ?? '1.0.0',
          logoAssetHash: row.logo_asset_hash,
          locale: row.locale ?? 'en-IN',
          pdfObjectKey: row.pdf_object_key,
          pdfStatus: row.pdf_status ?? 'rendering',
          pdfSha256: row.pdf_sha256,
          pdfSizeBytes: row.pdf_size_bytes,
          pdfPageCount: row.pdf_page_count,
          pdfRenderMs: row.pdf_render_ms,
          pdfError: row.pdf_error,
          pdfAttempts: row.pdf_attempts ?? 1,
          pdfRenderedAt: row.pdf_rendered_at,
          pdfCacheKey: row.pdf_cache_key,
          createdBy: row.created_by,
          createdAt: row.created_at,
        };
      },
      { userId },
    );

    try {
      const doc = await this.buildQuoteDocumentFromDraft(ws, draft);
      const snapshotSchema =
        (draft.snapshot as { templateSchema?: WorkspaceQuoteTemplateSchema | null } | null)?.templateSchema ?? null;
      const renderedDoc = await this.renderDocumentHtmlFast(ws, doc, snapshotSchema);
      const hf = buildRunningHeaderFooterTemplates(doc);
      const result = await this.pdf.renderHtmlToPdfDetailed(renderedDoc.html, {
        landscape: renderedDoc.orientation === 'landscape',
        displayHeaderFooter: true,
        headerTemplate: hf.headerTemplate,
        footerTemplate: hf.footerTemplate,
        margin:
          renderedDoc.orientation === 'landscape'
            ? { top: '14mm', right: '10mm', bottom: '15mm', left: '10mm' }
            : { top: '16mm', right: '12mm', bottom: '16mm', left: '12mm' },
      });

      const pdfSha256 = createHash('sha256').update(result.pdf).digest('hex');
      const objectKey = `workspaces/${ws}/quotations/drafts/${draft.id}-${draft.snapshotDigest.slice(0, 12)}-${draft.templateId}.pdf`;
      await this.storage.putObject(objectKey, result.pdf, 'application/pdf');

      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE quote_draft_versions
            SET pdf_status = 'ready',
                pdf_object_key = ${objectKey},
                pdf_sha256 = ${pdfSha256},
                pdf_size_bytes = ${result.pdf.length},
                pdf_page_count = ${result.pageCount},
                pdf_render_ms = ${result.renderMs},
                pdf_error = NULL,
                pdf_rendered_at = now()
            WHERE workspace_id = ${ws} AND id = ${draftId}`);
          if (opts?.settleWorkflowReviewId) {
            await tx.execute(sql`
              UPDATE conversation_workflow_actions
              SET state = 'committed',
                  receipt_json = ${JSON.stringify({
                    summary: `Generated Quotation PDF ${draft.draftCode} (v${draft.versionNumber}).`,
                    draftId: draft.id,
                    draftCode: draft.draftCode,
                    pdfStatus: 'ready',
                    ...(opts.authorizationMethod ? { authorizationMethod: opts.authorizationMethod } : {}),
                  })}::jsonb,
                  actor_user_id = ${userId},
                  settled_at = now(),
                  updated_at = now()
              WHERE workspace_id = ${ws}
                AND review_id = ${opts.settleWorkflowReviewId}
                AND state = 'proposed'`);
          }
          await audit(tx, {
            workspaceId: ws,
            userId,
            action: 'quote.draft.pdf_rendered',
            targetType: 'quote_draft_version',
            targetId: draftId,
            metadata: {
              draftCode: draft.draftCode,
              templateId: draft.templateId,
              pageCount: result.pageCount,
              sizeBytes: result.pdf.length,
              renderMs: result.renderMs,
              pdfSha256,
            },
          });
        },
        { userId },
      );

      return {
        pdfStatus: 'ready',
        pageCount: result.pageCount,
        sizeBytes: result.pdf.length,
        renderMs: result.renderMs,
        error: null,
      };
    } catch (err) {
      const safeErr = err instanceof Error ? err.message.slice(0, 400) : 'PDF rendering failed';
      this.logger.error({ draftId, err: safeErr }, 'Draft PDF render failed; draft retained for retry');
      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE quote_draft_versions
            SET pdf_status = 'failed', pdf_error = ${safeErr}
            WHERE workspace_id = ${ws} AND id = ${draftId}`);
          if (opts?.settleWorkflowReviewId) {
            await tx.execute(sql`
              UPDATE conversation_workflow_actions
              SET state = 'committed',
                  receipt_json = ${JSON.stringify({
                    summary: `Draft ${draft.draftCode} saved. PDF creation failed.`,
                    draftId: draft.id,
                    draftCode: draft.draftCode,
                    pdfStatus: 'failed',
                    ...(opts.authorizationMethod ? { authorizationMethod: opts.authorizationMethod } : {}),
                  })}::jsonb,
                  actor_user_id = ${userId},
                  settled_at = now(),
                  updated_at = now()
              WHERE workspace_id = ${ws}
                AND review_id = ${opts.settleWorkflowReviewId}
                AND state = 'proposed'`);
          }
        },
        { userId },
      );
      return {
        pdfStatus: 'failed',
        pageCount: null,
        sizeBytes: null,
        renderMs: null,
        error: safeErr,
      };
    }
  }

  async getDraftPdfStatus(ws: string, draftId: string, effectiveAudience: Projection, actor?: ConversationActorScope) {
    const draft = await this.getDraft(ws, draftId, effectiveAudience, actor);
    return {
      draftId: draft.id,
      draftCode: draft.draftCode,
      versionNumber: draft.versionNumber,
      templateId: draft.templateId,
      approvalStatus: draft.approvalStatus,
      pdfStatus: draft.pdfStatus,
      pageCount: draft.pdfPageCount,
      sizeBytes: draft.pdfSizeBytes,
      renderMs: draft.pdfRenderMs,
      error: draft.pdfError,
      attempts: draft.pdfAttempts,
      renderedAt: draft.pdfRenderedAt,
      fileName: `${draft.draftCode.toLowerCase()}.pdf`,
    };
  }

  async retryDraftPdf(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    canViewAll = false,
  ) {
    const draft = await this.getDraft(ws, draftId, effectiveAudience, { userId, canViewAll });
    if (draft.createdBy && draft.createdBy !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'quote_read_only',
          'You have read-only visibility into teammate quote drafts.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'quote_draft_not_found', 'Quotation draft version not found.');
    }
    const rendered = await this.renderDraftPdfArtifact(ws, userId, draftId, effectiveAudience);
    const status = await this.getDraftPdfStatus(ws, draftId, effectiveAudience, { userId, canViewAll });
    return { ...status, retried: true, renderOutcome: rendered.pdfStatus };
  }

  async getTemplatesForReview(
    ws: string,
    _effectiveAudience: Projection,
    _reviewId?: string,
    _actor?: ConversationActorScope,
  ) {
    const resolved = await this.resolveWorkspaceTemplateSelection(ws, null);
    return {
      selectedId: resolved.selectedId,
      reason: resolved.reason,
      alternatives: [],
      gallery: [],
    };
  }

  /**
   * Fast HTML preview rendered strictly with the workspace's active template.
   * Carries NO official quotation number until explicit confirmation.
   */
  async renderReviewPreviewHtml(
    ws: string,
    reviewId: string,
    effectiveAudience: Projection,
    templateIdOverride?: QuoteTemplateId,
    actor?: ConversationActorScope,
  ): Promise<{
    templateId: QuoteTemplateId;
    templateName: string;
    orientation: 'portrait' | 'landscape';
    html: string;
    totals: QuoteDocument['totals'];
  }> {
    const review = await this.getReview(ws, reviewId, effectiveAudience, actor);
    const seller = await this.resolveSellerProfile(ws);
    const [logoRes, sigRes] = await Promise.all([
      !review.sellerLogoSkipped
        ? this.brandAssets.resolveSellerLogo(ws)
        : Promise.resolve({ status: 'absent' as const }),
      this.brandAssets.resolveSellerSignature
        ? this.brandAssets.resolveSellerSignature(ws)
        : Promise.resolve({ status: 'absent' as const }),
    ]);
    const buyerDetails = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const [resolvedTpl, baseTaxSettings] = await Promise.all([
      this.resolveWorkspaceTemplateSelection(
        ws,
        templateIdOverride ?? review.templateId ?? null,
        { preferWorkspaceActive: !templateIdOverride },
      ),
      this.pricing.getTaxSettings(ws),
    ]);

    const includedLines = review.lines
      .filter((l) => !l.excluded)
      .map((l, idx) => {
        const lMeta = (l.metadata ?? {}) as Record<string, unknown>;
        const discountAmount = typeof lMeta.discountAmount === 'string' ? lMeta.discountAmount : null;
        const calc = computeCanonicalLineAmounts({
          unitPrice: l.unitPrice,
          quotedQuantity: l.quotedQuantity,
          discountPct: l.discountPct,
          discountAmount,
        });
        return {
          ordinal: idx + 1,
          itemCode: l.itemCode,
          itemTitle: l.itemTitle || l.requirementText,
          itemKind: l.itemKind,
          requirementText: l.requirementText,
          description: typeof lMeta.manualDescription === 'string' ? lMeta.manualDescription : null,
          hsnSacCode: typeof lMeta.hsnSacCode === 'string' ? lMeta.hsnSacCode : null,
          requestedQuantity: l.requestedQuantity,
          quotedQuantity: l.quotedQuantity,
          unit: l.unit,
          billingBasis: l.billingBasis,
          location: l.location,
          siteName: l.siteName,
          unitPrice: l.unitPrice,
          catalogUnitPrice: typeof lMeta.catalogUnitPrice === 'string' ? lMeta.catalogUnitPrice : null,
          priceOverridden: Boolean(lMeta.priceOverridden),
          currency: l.currency ?? review.currency,
          discountPct: l.discountPct,
          discountAmount,
          taxRatePct:
            typeof lMeta.taxRatePct === 'number' || typeof lMeta.taxRatePct === 'string'
              ? String(lMeta.taxRatePct)
              : null,
          lineGross: calc.lineGross,
          lineDiscount: calc.lineDiscount,
          lineSubtotal: l.lineSubtotal ?? calc.lineSubtotal,
          stockStatus: l.stockStatus,
          priceEvidenceId: null,
        };
      });

    const previewTerms = (review.terms as QuoteDocument['terms']) ?? {};
    const previewDocConfig =
      ((review.terms as { documentConfig?: QuoteDocumentConfig | null } | null)?.documentConfig ?? null);
    const previewValidUntil =
      previewTerms.validityDays && Number.isFinite(previewTerms.validityDays)
        ? new Date(new Date(review.updatedAt).getTime() + previewTerms.validityDays * 86_400_000).toISOString()
        : null;

    // Keep live preview totals in sync with active template's taxDefaults even for drafts opened before customization
    const previewEffectiveTax = this.resolveEffectiveTaxSettings(
      baseTaxSettings,
      previewDocConfig,
      resolvedTpl.schema,
    );
    const previewTotals: QuoteDocument['totals'] =
      !previewDocConfig?.taxOverride &&
      resolvedTpl.schema?.taxDefaults?.mode === 'fixed' &&
      includedLines.length > 0 &&
      (!review.totals.taxConfirmed ||
        review.totals.taxLabel !== previewEffectiveTax.taxLabel ||
        Boolean(review.totals.taxInclusive) !== Boolean(previewEffectiveTax.taxInclusive))
        ? normalizeCanonicalTotals(
            computeCommercialTotals(
              includedLines.map((l) => ({
                lineId: String(l.ordinal),
                quantity: l.quotedQuantity,
                unitPrice: l.unitPrice,
                discountPct: String(l.discountPct ?? '0'),
                currency: l.currency,
                excluded: false,
              })),
              {
                configured: previewEffectiveTax.configured,
                defaultRate: previewEffectiveTax.defaultRate,
                taxLabel: previewEffectiveTax.taxLabel,
                taxInclusive: previewEffectiveTax.taxInclusive,
                taxMode: previewEffectiveTax.taxMode,
                supplyType: resolveTaxSupplyType(
                  { gstin: seller?.taxId, address: seller?.address, country: seller?.country },
                  {
                    gstin: buyerDetails.taxId,
                    state: buyerDetails.state,
                    stateCode: buyerDetails.stateCode,
                    address: buyerDetails.address,
                    country: buyerDetails.country,
                  },
                ),
              },
              (review.terms as { freightCharge?: FreightChargeInput } | null)?.freightCharge ?? null,
              (review.terms as { orderDiscount?: OrderDiscountInput } | null)?.orderDiscount ?? null,
              Array.isArray((review.terms as { additionalCharges?: AdditionalChargeInput[] } | null)?.additionalCharges)
                ? (review.terms as { additionalCharges: AdditionalChargeInput[] }).additionalCharges
                : null,
            ) as unknown as Record<string, unknown>,
            includedLines,
          )
        : review.totals;

    const doc: QuoteDocument = {
      draftCode: 'DRAFT-PREVIEW',
      versionNumber: review.revision,
      isPreview: true,
      createdAt: review.updatedAt,
      validUntil: previewValidUntil,
      timezone: 'Asia/Kolkata',
      locale: review.locale ?? 'en-IN',
      effectiveAudience: review.effectiveAudience,
      approvalStatus: 'preview_only',
      snapshotDigest: 'preview',
      templateId: resolvedTpl.selectedId,
      templateVersion: resolvedTpl.version,
      referenceNumber: buyerDetails.referenceNumber ?? null,
      projectTitle: buyerDetails.projectTitle ?? null,
      seller,
      sellerLogo: logoRes.status === 'present' ? logoRes.logo : null,
      sellerSignature: sigRes.status === 'present' ? sigRes.logo : null,
      buyer: {
        legalName: review.buyerName?.trim() || '',
        contactName: buyerDetails.contactName ?? null,
        email: buyerDetails.email ?? null,
        phone: buyerDetails.phone ?? null,
        address: buyerDetails.address ?? null,
        city: buyerDetails.city ?? null,
        state: buyerDetails.state ?? null,
        stateCode: buyerDetails.stateCode ?? null,
        postalCode: buyerDetails.postalCode ?? null,
        cityStateZip: buyerDetails.cityStateZip ?? null,
        country: buyerDetails.country ?? null,
        taxId: buyerDetails.taxId ?? null,
      },
      shipTo:
        buyerDetails.shipToName || buyerDetails.shipToAddress || buyerDetails.shipToCity
          ? {
              legalName: buyerDetails.shipToName || review.buyerName || 'Ship-To',
              contactName: buyerDetails.shipToContactName ?? null,
              phone: buyerDetails.shipToPhone ?? null,
              taxId: buyerDetails.shipToTaxId ?? null,
              address: buyerDetails.shipToAddress ?? null,
              city: buyerDetails.shipToCity ?? null,
              state: buyerDetails.shipToState ?? null,
              stateCode: buyerDetails.shipToStateCode ?? null,
              postalCode: buyerDetails.shipToPostalCode ?? null,
              country: buyerDetails.shipToCountry ?? null,
            }
          : null,
      includedLines,
      excludedLines: [],
      totals: previewTotals,
      terms: previewTerms,
      bankDetails: ((review.terms as { bankDetails?: QuoteDocument['bankDetails'] } | null)?.bankDetails ?? null),
      signatory: {
        name: buyerDetails.signatoryName?.trim() || null,
        title: buyerDetails.signatoryTitle?.trim() || null,
      },
      documentConfig: previewDocConfig,
    };

    const rendered = await this.renderDocumentHtmlFast(ws, doc, resolvedTpl.schema);
    return {
      templateId: resolvedTpl.selectedId,
      templateName: rendered.templateName,
      orientation: rendered.orientation,
      html: rendered.html,
      totals: previewTotals,
    };
  }

  async exportDraftPdf(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ): Promise<{ fileName: string; pdf: Buffer; html: string }> {
    let draft = await this.getDraft(ws, draftId, effectiveAudience, actor);
    const doc = await this.buildQuoteDocumentFromDraft(ws, draft);
    const snapshotSchema =
      (draft.snapshot as { templateSchema?: WorkspaceQuoteTemplateSchema | null } | null)?.templateSchema ?? null;
    const { html } = await this.renderDocumentHtmlFast(ws, doc, snapshotSchema);

    // Serve cached immutable private PDF bytes when already rendered (reauthorized above!).
    // Issued drafts serve their immutable issued artifact; unissued drafts serve their DRAFT-watermarked PDF.
    let pdf: Buffer | null = null;
    const preferredObjectKey =
      draft.lifecycleState === 'issued' && draft.issuedObjectKey ? draft.issuedObjectKey : draft.pdfObjectKey;
    if ((draft.lifecycleState === 'issued' && draft.issuedObjectKey) || (draft.pdfStatus === 'ready' && draft.pdfObjectKey)) {
      try {
        pdf = await this.storage.getObjectBuffer(preferredObjectKey!);
      } catch {
        pdf = null;
      }
    }

    if (!pdf) {
      const rendered = await this.renderDraftPdfArtifact(ws, userId, draft.id, effectiveAudience);
      if (rendered.pdfStatus !== 'ready') {
        throw apiError(
          HttpStatus.INTERNAL_SERVER_ERROR,
          'draft_pdf_render_failed',
          rendered.error || 'Could not render draft PDF.',
        );
      }
      draft = await this.getDraft(ws, draftId, effectiveAudience);
      pdf = await this.storage.getObjectBuffer(draft.pdfObjectKey!);
    }

    await this.database.withTenant(
      ws,
      async (tx) => {
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.draft.pdf_exported',
          targetType: 'quote_draft_version',
          targetId: draft.id,
          metadata: {
            draftCode: draft.draftCode,
            versionNumber: draft.versionNumber,
            templateId: draft.templateId,
            lifecycleState: draft.lifecycleState,
          },
        });
      },
      { userId },
    );

    const fileSuffix =
      draft.approvalStatus === 'pending_approval' || draft.lifecycleState === 'pending_approval'
        ? '-pending-approval'
        : '';

    return {
      fileName: `${draft.draftCode.toLowerCase()}${fileSuffix}.pdf`,
      pdf,
      html,
    };
  }

  /* ------------------- ChatGPT-Style Direct PDF Coordinate Edit Engine --- */

  private async loadOrRenderDraftPdfBytes(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ): Promise<{ draft: Awaited<ReturnType<QuotationsService['getDraft']>>; pdf: Buffer }> {
    let draft = await this.getDraft(ws, draftId, effectiveAudience, actor);
    const preferredKey =
      draft.lifecycleState === 'issued' && draft.issuedObjectKey ? draft.issuedObjectKey : draft.pdfObjectKey;
    let pdf: Buffer | null = null;
    if (preferredKey) {
      try {
        pdf = await this.storage.getObjectBuffer(preferredKey);
      } catch {
        pdf = null;
      }
    }
    if (!pdf) {
      const rendered = await this.renderDraftPdfArtifact(ws, userId, draft.id, effectiveAudience);
      if (rendered.pdfStatus !== 'ready') {
        throw apiError(
          HttpStatus.INTERNAL_SERVER_ERROR,
          'draft_pdf_render_failed',
          rendered.error || 'Could not render draft PDF.',
        );
      }
      draft = await this.getDraft(ws, draftId, effectiveAudience, actor);
      pdf = await this.storage.getObjectBuffer(draft.pdfObjectKey!);
    }
    return { draft, pdf };
  }

  async inspectDraftPdfLayout(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ) {
    if (!this.pdfDirectEditor) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'pdf_direct_editor_unavailable', 'Direct PDF editor is unavailable.');
    }
    const { draft, pdf } = await this.loadOrRenderDraftPdfBytes(ws, userId, draftId, effectiveAudience, actor);
    const layout = await this.pdfDirectEditor.inspectLayout(pdf);
    return {
      draftId: draft.id,
      draftCode: draft.draftCode,
      pageCount: layout.pageCount,
      hasScannedPages: layout.hasScannedPages,
      pages: layout.pages.map((p) => ({
        page: p.page,
        width: p.width,
        height: p.height,
        isScanned: p.isScanned,
        tokenCount: p.tokens.length,
        fieldPairs: p.fieldPairs,
        lines: p.lines.map((l) => ({
          lineIndex: l.lineIndex,
          text: l.text,
          x1: Number(l.x1.toFixed(2)),
          y1: Number(l.y1.toFixed(2)),
          x2: Number(l.x2.toFixed(2)),
          y2: Number(l.y2.toFixed(2)),
          fontSize: Number(l.fontSize.toFixed(2)),
        })),
      })),
    };
  }

  async directEditDraftPdf(
    ws: string,
    userId: string,
    draftId: string,
    effectiveAudience: Projection,
    input: DirectPdfEditInput,
    actor?: ConversationActorScope,
  ) {
    if (!this.pdfDirectEditor) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'pdf_direct_editor_unavailable', 'Direct PDF editor is unavailable.');
    }
    const { draft, pdf } = await this.loadOrRenderDraftPdfBytes(ws, userId, draftId, effectiveAudience, actor);
    if (draft.createdBy && draft.createdBy !== userId) {
      throw apiError(HttpStatus.FORBIDDEN, 'quote_read_only', 'You can only edit your own quotation drafts.');
    }
    if (draft.lifecycleState === 'issued') {
      throw apiError(
        HttpStatus.CONFLICT,
        'issued_pdf_immutable',
        'Issued quotation PDFs are immutable. Create a new revision before editing.',
      );
    }

    const result = await this.pdfDirectEditor.editPdf(pdf, input);
    if (result.editsApplied.length === 0) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'pdf_edit_target_not_found',
        result.verification.warnings[0] ||
          'Could not locate the requested label or text in the generated PDF. Try naming the exact label or existing value.',
        { unresolvedRequests: result.unresolvedRequests },
      );
    }

    const nextSha = createHash('sha256').update(result.pdf).digest('hex');
    const objectKey = `workspaces/${ws}/quotations/drafts/${draft.id}-direct-${nextSha.slice(0, 12)}.pdf`;
    await this.storage.putObject(objectKey, result.pdf, 'application/pdf');

    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE quote_draft_versions
          SET pdf_object_key = ${objectKey},
              pdf_sha256 = ${nextSha},
              pdf_size_bytes = ${result.pdf.length},
              pdf_page_count = ${result.pageCount},
              pdf_status = 'ready',
              pdf_error = NULL,
              pdf_rendered_at = now()
          WHERE workspace_id = ${ws} AND id = ${draft.id}`);

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.draft.direct_pdf_edited',
          targetType: 'quote_draft_version',
          targetId: draft.id,
          metadata: {
            draftCode: draft.draftCode,
            instruction: input.instruction ?? null,
            editsCount: result.editsApplied.length,
            editsApplied: result.editsApplied.map((e) => ({
              page: e.page,
              matchedBy: e.matchedBy,
              anchorLabel: e.anchorLabel,
              originalText: e.originalText,
              replacementText: e.replacementText,
              redactedBox: e.redactedBox,
            })),
            verification: result.verification,
            pdfSha256: nextSha,
            durationMs: result.durationMs,
          },
        });
      },
      { userId },
    );

    return {
      draftId: draft.id,
      draftCode: draft.draftCode,
      pdfStatus: 'ready' as const,
      pdfSha256: nextSha,
      pdfSizeBytes: result.pdf.length,
      pageCount: result.pageCount,
      editsApplied: result.editsApplied,
      unresolvedRequests: result.unresolvedRequests,
      verification: result.verification,
      durationMs: result.durationMs,
    };
  }

  /* ---------------------------------------- Phase 6 Unified Command & Lifecycle -- */

  /**
   * Unified typed quotation edit command used identically by manual workspace UI
   * and quote-scoped chat assistant. Returns a structured before/after diff while
   * enforcing expectedRevision, authorization, and atomic challenge invalidation.
   */
  async applyTypedCommand(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: z.infer<typeof quoteTypedCommandSchema>,
    canViewAll = false,
    opts?: { canManageAdminFields?: boolean },
  ): Promise<{
    review: Awaited<ReturnType<QuotationsService['patchReview']>>;
    diff: {
      revisionFrom: number;
      revisionTo: number;
      changes: Array<{ field: string; before: string | null; after: string | null }>;
    };
  }> {
    const before = await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll });
    if (before.revision !== input.expectedRevision) {
      throw apiError(
        HttpStatus.CONFLICT,
        'quote_review_revision_conflict',
        `Quotation review is now at revision r${before.revision} (expected r${input.expectedRevision}). Reload current values to reconcile your changes.`,
      );
    }

    const cmd = input.command;
    const changes: Array<{ field: string; before: string | null; after: string | null }> = [];
    let patchBody: z.infer<typeof patchQuoteReviewSchema>;

    switch (cmd.kind) {
      case 'update_quantity': {
        const line = cmd.lineId
          ? before.lines.find((l) => l.id === cmd.lineId)
          : cmd.ordinal
            ? before.lines.find((l) => l.ordinal === cmd.ordinal)
            : before.lines.find((l) => !l.excluded);
        if (!line) throw apiError(HttpStatus.NOT_FOUND, 'quote_line_not_found', 'Target quotation line not found.');
        changes.push({
          field: `line[${line.ordinal}].quotedQuantity`,
          before: line.quotedQuantity ?? line.requestedQuantity ?? null,
          after: cmd.quotedQuantity,
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          lineUpdates: [{ lineId: line.id, quotedQuantity: cmd.quotedQuantity, unit: cmd.unit ?? line.unit }],
        };
        break;
      }
      case 'apply_discount': {
        const targetLines = cmd.lineId
          ? before.lines.filter((l) => l.id === cmd.lineId)
          : before.lines.filter((l) => !l.excluded);
        if (targetLines.length === 0) {
          throw apiError(HttpStatus.NOT_FOUND, 'quote_line_not_found', 'No active lines available for discount.');
        }
        for (const l of targetLines) {
          changes.push({
            field: `line[${l.ordinal}].discountPct`,
            before: String(l.discountPct ?? 0),
            after: String(cmd.discountPct),
          });
        }
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          lineUpdates: targetLines.map((l) => ({ lineId: l.id, discountPct: cmd.discountPct })),
        };
        break;
      }
      case 'replace_item': {
        const line = before.lines.find((l) => l.id === cmd.lineId);
        if (!line) throw apiError(HttpStatus.NOT_FOUND, 'quote_line_not_found', 'Target quotation line not found.');
        changes.push({
          field: `line[${line.ordinal}].item`,
          before: line.itemCode ?? line.itemTitle ?? line.requirementText,
          after: cmd.itemCode ?? cmd.itemTitle ?? cmd.entityId,
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          lineUpdates: [
            {
              lineId: line.id,
              entityId: cmd.entityId,
              acceptSubstitution: {
                proposedEntityId: cmd.entityId,
                reason: cmd.reason ?? 'explicit_workspace_replace_command',
              },
            },
          ],
        };
        break;
      }
      case 'update_terms': {
        const beforeTerms = (before.terms ?? {}) as Record<string, unknown>;
        const asStr = (v: unknown): string | null => (typeof v === 'string' ? v : null);
        const nextTerms: Record<string, unknown> = { ...beforeTerms };
        if (cmd.validityDays !== undefined) {
          changes.push({ field: 'terms.validityDays', before: String(beforeTerms.validityDays ?? ''), after: String(cmd.validityDays) });
          nextTerms.validityDays = cmd.validityDays;
        }
        if (cmd.paymentTerms !== undefined) {
          changes.push({ field: 'terms.paymentTerms', before: asStr(beforeTerms.paymentTerms), after: cmd.paymentTerms });
          nextTerms.paymentTerms = cmd.paymentTerms;
        }
        if (cmd.deliveryTerms !== undefined) {
          changes.push({ field: 'terms.deliveryTerms', before: asStr(beforeTerms.deliveryTerms), after: cmd.deliveryTerms });
          nextTerms.deliveryTerms = cmd.deliveryTerms;
        }
        if (cmd.warrantyTerms !== undefined) {
          changes.push({ field: 'terms.warrantyTerms', before: asStr(beforeTerms.warrantyTerms), after: cmd.warrantyTerms });
          nextTerms.warrantyTerms = cmd.warrantyTerms;
        }
        if (cmd.notes !== undefined) {
          changes.push({ field: 'terms.notes', before: asStr(beforeTerms.notes), after: cmd.notes });
          nextTerms.notes = cmd.notes;
        }
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          terms: nextTerms as z.infer<typeof patchQuoteReviewSchema>['terms'],
        };
        break;
      }
      case 'update_freight': {
        const fc = cmd.freightCharge;
        changes.push({
          field: 'freightCharge',
          before: before.totals.freightMode ? `${before.totals.freightMode}:${before.totals.freightAmount ?? '0'}` : null,
          after: fc ? `${fc.mode}:${fc.amount ?? '0'}` : null,
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          freightCharge: fc,
        };
        break;
      }
      case 'update_buyer': {
        if (cmd.buyerName !== undefined) {
          changes.push({ field: 'buyerName', before: before.buyerName, after: cmd.buyerName });
        }
        if (cmd.buyerDetails) {
          changes.push({ field: 'buyerDetails', before: JSON.stringify(before.buyerDetails ?? {}), after: JSON.stringify(cmd.buyerDetails) });
        }
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          customerId: cmd.customerId,
          buyerName: cmd.buyerName,
          buyerDetails: cmd.buyerDetails,
        };
        break;
      }
      case 'update_template': {
        changes.push({ field: 'templateId', before: before.templateId, after: cmd.templateId });
        patchBody = { expectedRevision: input.expectedRevision, audience: effectiveAudience, templateId: cmd.templateId };
        break;
      }
      case 'exclude_line': {
        const line = before.lines.find((l) => l.id === cmd.lineId);
        if (!line) throw apiError(HttpStatus.NOT_FOUND, 'quote_line_not_found', 'Target quotation line not found.');
        changes.push({ field: `line[${line.ordinal}].excluded`, before: String(line.excluded), after: String(cmd.excluded) });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          lineUpdates: [
            {
              lineId: line.id,
              excluded: cmd.excluded,
              excludedAcknowledged: cmd.excluded,
              overrideReason: cmd.reason ?? null,
            },
          ],
        };
        break;
      }
      case 'override_price': {
        const line = before.lines.find((l) => l.id === cmd.lineId);
        if (!line) throw apiError(HttpStatus.NOT_FOUND, 'quote_line_not_found', 'Target quotation line not found.');
        changes.push({ field: `line[${line.ordinal}].unitPrice`, before: line.unitPrice, after: cmd.unitPrice });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          lineUpdates: [
            {
              lineId: line.id,
              unitPriceOverride: cmd.unitPrice,
              overrideReason: cmd.reason ?? 'quotation_price_override',
            },
          ],
        };
        break;
      }
      case 'update_additional_charges': {
        changes.push({
          field: 'additionalCharges',
          before: JSON.stringify((before.terms as { additionalCharges?: unknown } | null)?.additionalCharges ?? []),
          after: JSON.stringify(cmd.additionalCharges),
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          additionalCharges: cmd.additionalCharges,
        };
        break;
      }
      case 'update_order_discount': {
        changes.push({
          field: 'orderDiscount',
          before: JSON.stringify((before.terms as { orderDiscount?: unknown } | null)?.orderDiscount ?? null),
          after: JSON.stringify(cmd.orderDiscount ?? null),
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          orderDiscount: cmd.orderDiscount,
        };
        break;
      }
      case 'add_line': {
        changes.push({
          field: 'lines.added',
          before: String(before.lines.length),
          after: String(before.lines.length + 1),
        });
        patchBody = {
          expectedRevision: input.expectedRevision,
          audience: effectiveAudience,
          addLines: [cmd.line],
        };
        break;
      }
    }

    const updated = await this.patchReview(ws, userId, effectiveAudience, reviewId, patchBody, canViewAll, opts);
    if (before.totals.grandTotal !== updated.totals.grandTotal) {
      changes.push({ field: 'totals.grandTotal', before: before.totals.grandTotal, after: updated.totals.grandTotal });
    }
    return {
      review: updated,
      diff: {
        revisionFrom: before.revision,
        revisionTo: updated.revision,
        changes,
      },
    };
  }

  /**
   * Explicit authorized quotation issuance (Phase 6):
   * - Requires approval to be complete (or explicit combined approveAndIssue when actor has quotes.approve).
   * - Idempotent: duplicate click on an already-issued draft returns the immutable artifact without recreating bytes.
   * - Renders watermark-free final PDF with real `issuedAt`, persists to immutable object key, and marks `issued`
   *   ONLY AFTER the artifact is durably stored.
   */
  async issueDraft(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    draftId: string,
    input: z.infer<typeof issueDraftSchema>,
    opts: { canApproveQuotes: boolean; canViewAll?: boolean },
  ) {
    const actor: ConversationActorScope = { userId, canViewAll: Boolean(opts.canViewAll) };
    const draft = await this.getDraft(ws, draftId, effectiveAudience, actor);

    if (draft.lifecycleState === 'issued' && draft.issuedObjectKey && draft.issuedSha256) {
      return {
        draftId: draft.id,
        draftCode: draft.draftCode,
        lifecycleState: 'issued' as const,
        issuedAt: draft.issuedAt,
        issuedSha256: draft.issuedSha256,
        issuedSizeBytes: draft.issuedSizeBytes,
        issuedPageCount: draft.issuedPageCount,
        idempotentReplay: true,
      };
    }

    if (draft.approvalStatus === 'rejected') {
      throw apiError(HttpStatus.CONFLICT, 'quote_draft_rejected', 'Rejected quotation drafts cannot be issued. Fork a new revision instead.');
    }
    if (draft.approvalStatus === 'pending_approval') {
      if (!input.approveAndIssue || !opts.canApproveQuotes) {
        throw apiError(
          HttpStatus.CONFLICT,
          'quote_approval_required_before_issue',
          'This quotation requires manager approval before issuance. Approve it first or use Approve & Issue with approval permission.',
        );
      }
    }

    const issuedAtIso = new Date().toISOString();
    const doc = await this.buildQuoteDocumentFromDraft(ws, {
      ...draft,
      approvalStatus: draft.approvalStatus === 'pending_approval' ? 'approved' : draft.approvalStatus,
      lifecycleState: 'issued',
      issuedAt: issuedAtIso,
    });
    const renderedDoc = await this.renderDocumentHtmlFast(ws, doc);
    const hf = buildRunningHeaderFooterTemplates(doc);
    const result = await this.pdf.renderHtmlToPdfDetailed(renderedDoc.html, {
      landscape: renderedDoc.orientation === 'landscape',
      displayHeaderFooter: true,
      headerTemplate: hf.headerTemplate,
      footerTemplate: hf.footerTemplate,
      margin:
        renderedDoc.orientation === 'landscape'
          ? { top: '14mm', right: '10mm', bottom: '15mm', left: '10mm' }
          : { top: '16mm', right: '12mm', bottom: '16mm', left: '12mm' },
    });

    const issuedSha256 = createHash('sha256').update(result.pdf).digest('hex');
    const issuedKey = `workspaces/${ws}/quotations/issued/${draft.id}-${issuedSha256.slice(0, 12)}.pdf`;
    await this.storage.putObject(issuedKey, result.pdf, 'application/pdf');

    await this.database.withTenant(
      ws,
      async (tx) => {
        const nextApproval = draft.approvalStatus === 'pending_approval' ? 'approved' : draft.approvalStatus;
        await tx.execute(sql`
          UPDATE quote_draft_versions
          SET lifecycle_state = 'issued',
              approval_status = ${nextApproval},
              issued_at = ${issuedAtIso},
              issued_by = ${userId},
              issued_object_key = ${issuedKey},
              issued_sha256 = ${issuedSha256},
              issued_size_bytes = ${result.pdf.length},
              issued_page_count = ${result.pageCount}
          WHERE workspace_id = ${ws} AND id = ${draft.id}`);
        await tx.execute(sql`
          UPDATE quote_reviews
          SET lifecycle_state = 'issued', updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${draft.reviewId}`);
        await tx.execute(sql`
          INSERT INTO quote_linked_documents (
            workspace_id, review_id, draft_id, document_role, title, file_name, object_key,
            sha256, size_bytes, version_label, audience, source_ref_id, created_by
          ) VALUES (
            ${ws}, ${draft.reviewId}, ${draft.id}, 'quote_issued_pdf',
            ${`Issued Quotation ${draft.draftCode} (v${draft.versionNumber})`},
            ${`${draft.draftCode.toLowerCase()}-issued.pdf`}, ${issuedKey},
            ${issuedSha256}, ${result.pdf.length}, ${`v${draft.versionNumber}`},
            'buyer', ${draft.id}, ${userId}
          )`);
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.draft.issued',
          targetType: 'quote_draft_version',
          targetId: draft.id,
          metadata: {
            draftCode: draft.draftCode,
            versionNumber: draft.versionNumber,
            issuedAt: issuedAtIso,
            issuedSha256,
            sizeBytes: result.pdf.length,
            approveAndIssue: Boolean(input.approveAndIssue),
          },
        });
      },
      { userId },
    );

    return {
      draftId: draft.id,
      draftCode: draft.draftCode,
      lifecycleState: 'issued' as const,
      issuedAt: issuedAtIso,
      issuedSha256,
      issuedSizeBytes: result.pdf.length,
      issuedPageCount: result.pageCount,
      idempotentReplay: false,
    };
  }

  /**
   * Forks a new working quotation review from an existing review while preserving
   * all prior issued PDFs, dates, evidence, approvals, and history untouched!
   */
  async reviseReview(
    ws: string,
    userId: string,
    effectiveAudience: Projection,
    reviewId: string,
    input: z.infer<typeof reviseQuoteSchema>,
    canViewAll = false,
  ) {
    const source = await this.getReview(ws, reviewId, effectiveAudience, { userId, canViewAll });
    const forked = await this.createReview(
      ws,
      userId,
      effectiveAudience,
      {
        threadId: source.threadId,
        rfqJobId: source.rfqJobId,
        buyerName: source.buyerName,
        buyerDetails: source.buyerDetails as Record<string, string | null | undefined>,
        audience: effectiveAudience,
        terms: {
          ...(source.terms as z.infer<typeof createQuoteReviewSchema>['terms']),
          notes: input.reason
            ? [typeof source.terms?.notes === 'string' ? source.terms.notes : null, `Revision note: ${input.reason}`]
                .filter(Boolean)
                .join('\n')
            : typeof source.terms?.notes === 'string'
              ? source.terms.notes
              : undefined,
        },
        lines: source.lines.map((l) => {
          const metaReqCode = typeof l.metadata?.requestedCode === 'string' ? l.metadata.requestedCode : null;
          const metaSub =
            l.metadata?.acceptedSubstitution && typeof l.metadata.acceptedSubstitution === 'object'
              ? (l.metadata.acceptedSubstitution as { proposedEntityId?: string; reason?: string })
              : null;
          return {
            requirementText: l.requirementText,
            requestedCode: metaReqCode ?? l.itemCode,
            entityId: l.entityId,
            itemCode: l.itemCode,
            itemTitle: l.itemTitle,
            itemKind: l.itemKind === 'service_offering' ? 'service_offering' : 'product_variant',
            requestedQuantity: l.requestedQuantity,
            quotedQuantity: l.quotedQuantity,
            unit: l.unit,
            location: l.location,
            discountPct: Number(l.discountPct ?? 0),
            excluded: l.excluded,
            excludedAcknowledged: l.excludedAcknowledged,
            ...(metaSub?.proposedEntityId
              ? { acceptSubstitution: { proposedEntityId: metaSub.proposedEntityId, reason: metaSub.reason } }
              : {}),
          };
        }),
      },
      canViewAll,
    );

    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE quote_reviews SET parent_review_id = ${source.id}, lifecycle_state = 'working', updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${forked.id}`);
        await tx.execute(sql`
          UPDATE quote_reviews SET lifecycle_state = 'revised', updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${source.id} AND lifecycle_state != 'issued'`);
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'quote.review.revised',
          targetType: 'quote_review',
          targetId: forked.id,
          metadata: { parentReviewId: source.id, reason: input.reason ?? null },
        });
      },
      { userId },
    );

    return forked;
  }

  /** Compares two saved versions (or working review vs latest saved version) cleanly. */
  async compareVersions(
    ws: string,
    reviewId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ) {
    const rev = await this.getReview(ws, reviewId, effectiveAudience, actor);
    const sorted = [...rev.drafts].sort((a, b) => b.versionNumber - a.versionNumber);
    if (sorted.length >= 2) {
      const [latest, previous] = sorted;
      return {
        reviewId: rev.id,
        comparisonKind: 'saved_versions' as const,
        current: {
          label: `${latest.draftCode} (v${latest.versionNumber})`,
          draftId: latest.id,
          approvalStatus: latest.approvalStatus,
          templateId: latest.templateId,
          grandTotal: latest.totals.grandTotal,
          currency: latest.totals.currency,
        },
        previous: {
          label: `${previous.draftCode} (v${previous.versionNumber})`,
          draftId: previous.id,
          approvalStatus: previous.approvalStatus,
          templateId: previous.templateId,
          grandTotal: previous.totals.grandTotal,
          currency: previous.totals.currency,
        },
      };
    }
    const latest = sorted[0] ?? null;
    return {
      reviewId: rev.id,
      comparisonKind: 'working_vs_latest' as const,
      current: {
        label: `Working Review (r${rev.revision})`,
        draftId: null,
        approvalStatus: rev.unresolvedDecisions.some((d) => d.code === 'approval_required') ? 'pending_approval' : 'not_required',
        templateId: rev.templateId,
        grandTotal: rev.totals.grandTotal,
        currency: rev.totals.currency,
      },
      previous: latest
        ? {
            label: `${latest.draftCode} (v${latest.versionNumber})`,
            draftId: latest.id,
            approvalStatus: latest.approvalStatus,
            templateId: latest.templateId,
            grandTotal: latest.totals.grandTotal,
            currency: latest.totals.currency,
          }
        : null,
    };
  }

  /** Private manual notes — strictly excluded from buyer-facing projection! */
  async listNotes(
    ws: string,
    reviewId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ) {
    await this.getReview(ws, reviewId, effectiveAudience, actor);
    if (effectiveAudience === 'buyer') {
      return [];
    }
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        review_id: string;
        draft_id: string | null;
        author_user_id: string | null;
        body: string;
        visibility: string;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, review_id, draft_id, author_user_id, body, visibility, created_at
            FROM quote_notes
            WHERE workspace_id = ${ws} AND review_id = ${reviewId}
            ORDER BY created_at DESC`,
      ),
    );
  }

  async addNote(
    ws: string,
    userId: string,
    reviewId: string,
    input: z.infer<typeof createQuoteNoteSchema>,
    canViewAll = false,
  ) {
    await this.getReview(ws, reviewId, 'internal', { userId, canViewAll });
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{
          id: string;
          review_id: string;
          draft_id: string | null;
          author_user_id: string | null;
          body: string;
          visibility: string;
          created_at: string;
        }>(
          tx,
          sql`INSERT INTO quote_notes (workspace_id, review_id, draft_id, author_user_id, body, visibility)
              VALUES (${ws}, ${reviewId}, ${input.draftId ?? null}, ${userId}, ${input.body}, ${input.visibility})
              RETURNING id, review_id, draft_id, author_user_id, body, visibility, created_at`,
        );
        return row!;
      },
      { userId },
    );
  }

  /** Versioned linked document register (RFQs, draft/issued PDFs, POs, proformas, invoices, supporting docs). */
  async listLinkedDocuments(
    ws: string,
    reviewId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ) {
    await this.getReview(ws, reviewId, effectiveAudience, actor);
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        review_id: string;
        draft_id: string | null;
        document_role: string;
        title: string;
        file_name: string | null;
        sha256: string | null;
        size_bytes: number | null;
        version_label: string | null;
        audience: string;
        source_ref_id: string | null;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, review_id, draft_id, document_role, title, file_name, sha256,
                   size_bytes, version_label, audience, source_ref_id, created_at
            FROM quote_linked_documents
            WHERE workspace_id = ${ws} AND review_id = ${reviewId}
              ${effectiveAudience === 'buyer' ? sql`AND audience = 'buyer'` : sql``}
            ORDER BY created_at DESC`,
      ),
    );
  }

  async addLinkedDocument(
    ws: string,
    userId: string,
    reviewId: string,
    input: z.infer<typeof createLinkedDocumentSchema>,
    canViewAll = false,
  ) {
    await this.getReview(ws, reviewId, 'internal', { userId, canViewAll });
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{
          id: string;
          review_id: string;
          document_role: string;
          title: string;
          file_name: string | null;
          version_label: string | null;
          audience: string;
          created_at: string;
        }>(
          tx,
          sql`INSERT INTO quote_linked_documents (
                workspace_id, review_id, document_role, title, file_name,
                version_label, audience, source_ref_id, metadata_json, created_by
              ) VALUES (
                ${ws}, ${reviewId}, ${input.documentRole}, ${input.title}, ${input.fileName ?? null},
                ${input.versionLabel ?? null}, ${input.audience}, ${input.sourceRefId ?? null},
                ${jsonb(input.metadata ?? {})}, ${userId}
              )
              RETURNING id, review_id, document_role, title, file_name, version_label, audience, created_at`,
        );
        return row!;
      },
      { userId },
    );
  }
}
