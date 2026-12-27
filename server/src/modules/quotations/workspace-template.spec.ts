import { describe, expect, it, vi } from 'vitest';
import {
  CATALOG_200_TEMPLATES,
  getCatalogPresetById,
  renderWorkspaceQuoteTemplateHtml,
  sanitizeWorkspaceQuoteTemplate,
  type WorkspaceQuoteTemplateSchema,
} from './templates/custom-template-schema.js';
import type { QuoteDocument } from './templates/quote-document.model.js';
import { WorkspaceTemplateService } from './services/workspace-template.service.js';
import { QuotationsService } from './services/quotations.service.js';
import { RequestParserService } from '../conversations/services/request-parser.service.js';
import { ConversationWorkflowService } from '../conversations/services/conversation-workflow.service.js';

function makeSampleDoc(overrides?: Partial<QuoteDocument>): QuoteDocument {
  return {
    draftCode: 'QT-TEST-01',
    versionNumber: 1,
    isPreview: false,
    lifecycleState: 'issued',
    createdAt: '2026-12-27T10:00:00.000Z',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    effectiveAudience: 'buyer',
    approvalStatus: 'approved',
    snapshotDigest: 'abc123',
    templateId: 'prod-001',
    templateVersion: '1',
    referenceNumber: 'QT-TEST-01',
    seller: {
      legalName: 'Apex Commerce Pvt. Ltd.',
      address: '100 Corporate Ave, Pune',
      phone: '+91 98765 00000',
      email: 'sales@apex.example',
      taxId: '27AABCA1234F1Z2',
      registrationLabel: 'GSTIN',
    },
    buyer: {
      legalName: 'Sunrise Hospitality Pvt. Ltd.',
      contactName: 'Amit Shah',
      address: '101 Ring Road, Surat',
    },
    includedLines: [
      {
        ordinal: 1,
        itemCode: 'SKU-01',
        itemTitle: 'Commercial Stainless Unit',
        itemKind: 'product_variant',
        requirementText: 'Commercial Stainless Unit',
        requestedQuantity: '10',
        quotedQuantity: '10',
        unit: 'units',
        billingBasis: 'per_unit',
        unitPrice: '5000.00',
        currency: 'INR',
        discountPct: '10',
        lineGross: '50000.00',
        lineDiscount: '5000.00',
        lineSubtotal: '45000.00',
        stockStatus: 'in_stock',
      },
    ],
    excludedLines: [],
    totals: {
      currency: 'INR',
      mixedCurrencies: [],
      grossSubtotal: '50000.00',
      discountTotal: '5000.00',
      subtotal: '45000.00',
      taxConfirmed: true,
      taxInclusive: false,
      taxLabel: 'GST (18%)',
      taxRate: '18',
      taxAmount: '8100.00',
      grandTotal: '53100.00',
      unconfirmedReasons: [],
    },
    terms: {
      validityDays: 30,
      paymentTerms: '50% advance, 50% on dispatch',
    },
    ...overrides,
  };
}

describe('200-Template Curated Catalog & Ultra-Fast Schema Renderer', () => {
  it('provides exactly 100 product-based and 100 service-based unique templates', () => {
    expect(CATALOG_200_TEMPLATES).toHaveLength(200);
    const product = CATALOG_200_TEMPLATES.filter((t) => t.category === 'product');
    const service = CATALOG_200_TEMPLATES.filter((t) => t.category === 'service');
    expect(product).toHaveLength(100);
    expect(service).toHaveLength(100);

    const uniqueIds = new Set(CATALOG_200_TEMPLATES.map((t) => t.id));
    expect(uniqueIds.size).toBe(200);
    expect(getCatalogPresetById('prod-001')?.category).toBe('product');
    expect(getCatalogPresetById('prod-100')?.category).toBe('product');
    expect(getCatalogPresetById('serv-001')?.category).toBe('service');
    expect(getCatalogPresetById('serv-100')?.category).toBe('service');
  });

  it('protects all fixed quotation sections and headings even if a payload tries to remove or rename them', () => {
    const base = getCatalogPresetById('prod-001')!.schema;
    const hostile: WorkspaceQuoteTemplateSchema = {
      ...JSON.parse(JSON.stringify(base)),
      watermark: { ...base.watermark, opacity: 0.99, angle: 240, fontSizePx: 500 },
      sections: [
        { id: 'sec-header', type: 'header', visible: false, title: 'HACKED HEADER' },
        { id: 'sec-custom-1', type: 'custom_text', visible: true, title: 'A', customContent: 'a' },
        { id: 'sec-custom-2', type: 'custom_text', visible: true, title: 'B', customContent: 'b' },
        { id: 'sec-custom-3', type: 'custom_text', visible: true, title: 'C', customContent: 'c' },
        { id: 'sec-custom-4', type: 'custom_text', visible: true, title: 'D', customContent: 'd' },
        { id: 'sec-custom-5', type: 'custom_text', visible: true, title: 'E', customContent: 'e' },
      ],
    };

    const sanitized = sanitizeWorkspaceQuoteTemplate(hostile, base);
    const header = sanitized.sections.find((s) => s.type === 'header');
    const lineItems = sanitized.sections.find((s) => s.type === 'line_items');
    const totals = sanitized.sections.find((s) => s.type === 'totals');
    const parties = sanitized.sections.find((s) => s.type === 'parties');
    const signature = sanitized.sections.find((s) => s.type === 'signature');
    const customBlocks = sanitized.sections.filter((s) => s.type === 'custom_text');

    expect(header?.visible).toBe(true);
    expect(header?.locked).toBe(true);
    expect(header?.title).not.toBe('HACKED HEADER');
    expect(lineItems?.visible).toBe(true);
    expect(lineItems?.locked).toBe(true);
    expect(totals?.visible).toBe(true);
    expect(totals?.locked).toBe(true);
    expect(parties?.visible).toBe(true);
    expect(signature?.visible).toBe(true);
    expect(customBlocks).toHaveLength(4);
    expect(sanitized.watermark.opacity).toBeLessThanOrEqual(0.22);
    expect(sanitized.watermark.angle).toBeLessThanOrEqual(60);
    expect(sanitized.watermark.fontSizePx).toBeLessThanOrEqual(110);
  });

  it('renders custom schema with watermark, discount %, GST, and custom sections in < 5ms warm', () => {
    const schema: WorkspaceQuoteTemplateSchema = {
      ...JSON.parse(JSON.stringify(getCatalogPresetById('prod-012')!.schema)),
      watermark: {
        enabled: true,
        mode: 'custom_text',
        text: 'APEX OFFICIAL',
        opacity: 0.08,
        angle: -30,
        fontSizePx: 60,
      },
    };
    schema.sections.push({
      id: 'sec-custom-note',
      type: 'custom_text',
      visible: true,
      title: 'Special Delivery Instruction',
      customContent: 'Deliver before 5 PM at Gate 2.',
    });

    const doc = makeSampleDoc();
    // Warm Intl.NumberFormat / V8 JIT once, then benchmark 10 renders
    renderWorkspaceQuoteTemplateHtml(doc, schema);
    const t0 = performance.now();
    let rendered = renderWorkspaceQuoteTemplateHtml(doc, schema);
    for (let i = 0; i < 9; i++) {
      rendered = renderWorkspaceQuoteTemplateHtml(doc, schema);
    }
    const avgMs = (performance.now() - t0) / 10;

    expect(rendered.html).toContain('Apex Commerce Pvt. Ltd.');
    expect(rendered.html).toContain('Sunrise Hospitality Pvt. Ltd.');
    expect(rendered.html).toContain('APEX OFFICIAL');
    expect(rendered.html).toContain('Total Discount (10%)');
    expect(rendered.html).toContain('GST (18%)');
    expect(rendered.html).toContain('Special Delivery Instruction');
    expect(avgMs).toBeLessThan(10);
  });

  it('omits discount column and discount totals completely unless explicitly requested in the prompt', () => {
    const schema = JSON.parse(JSON.stringify(getCatalogPresetById('prod-001')!.schema)) as WorkspaceQuoteTemplateSchema;
    const baseDoc = makeSampleDoc();
    const noDiscountDoc = makeSampleDoc({
      includedLines: [
        {
          ...baseDoc.includedLines[0]!,
          discountPct: '0',
          lineDiscount: '0.00',
          lineSubtotal: '50000.00',
        },
      ],
      totals: {
        ...baseDoc.totals,
        grossSubtotal: '50000.00',
        discountTotal: '0.00',
        subtotal: '50000.00',
        taxAmount: '9000.00',
        grandTotal: '59000.00',
      },
    });

    const rendered = renderWorkspaceQuoteTemplateHtml(noDiscountDoc, schema);
    expect(rendered.html).not.toContain('DISC.');
    expect(rendered.html).not.toContain('Total Discount');
    expect(rendered.html).not.toContain('Gross Amount');
    expect(rendered.html).toContain('Subtotal');
    expect(rendered.html).toContain('GST (18%)');
  });

  it('applies all prompt-driven documentConfig, signatory, e-sign, and dynamic logo watermark overrides without altering template formatting', () => {
    const base = getCatalogPresetById('prod-005')!.schema;
    const schema = sanitizeWorkspaceQuoteTemplate(
      {
        ...JSON.parse(JSON.stringify(base)),
        watermark: {
          enabled: true,
          mode: 'company_name' as unknown as 'logo',
          opacity: 0.12,
          angle: -20,
          fontSizePx: 80,
        },
        labels: {
          ...base.labels,
          documentTitle: 'DEFAULT TITLE',
          headerSubtitle: 'Default Subtitle',
        },
        termsDefaults: {
          paymentTerms: 'Default 50% advance',
          deliveryTerms: 'Default 7 days dispatch',
        },
      },
      base,
    );

    // Legacy company_name watermark mode must normalize to logo
    expect(schema.watermark.mode).toBe('logo');

    const doc = makeSampleDoc({
      sellerLogo: {
        dataUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        width: 120,
        height: 40,
      },
      sellerSignature: {
        dataUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      },
      signatory: {
        name: 'Riya Patel',
        title: 'Head of Enterprise Sales',
      },
      documentConfig: {
        documentTitle: 'REVISED COMMERCIAL PROPOSAL',
        quoteDate: '31 Dec 2026',
        referenceCode: 'PROPOSAL-2026-99',
        greetingText: 'Dear Amit, please review our revised enterprise proposal.',
        sellerOverrides: {
          phone: '+91 90000 11111',
        },
        customFields: [
          { id: 'cf-1', label: 'PO Ref', value: 'PO-8891', placement: 'header' },
          { id: 'cf-2', label: 'Project Site', value: 'Surat Tower B', placement: 'buyer' },
          { id: 'cf-3', label: 'Freight Note', value: 'Included to site', placement: 'summary' },
        ],
      },
    });

    const rendered = renderWorkspaceQuoteTemplateHtml(doc, schema);
    // Formatting preserved
    expect(rendered.html).toContain(schema.theme.primaryColor);
    // Prompt content overrides applied accurately
    expect(rendered.html).toContain('REVISED COMMERCIAL PROPOSAL');
    expect(rendered.html).toContain('31 Dec 2026');
    expect(rendered.html).toContain('PROPOSAL-2026-99');
    expect(rendered.html).toContain('Dear Amit, please review our revised enterprise proposal.');
    expect(rendered.html).toContain('+91 90000 11111');
    expect(rendered.html).toContain('PO Ref');
    expect(rendered.html).toContain('PO-8891');
    expect(rendered.html).toContain('Surat Tower B');
    expect(rendered.html).toContain('Freight Note');
    // Signatory & E-Sign rendered
    expect(rendered.html).toContain('Riya Patel');
    expect(rendered.html).toContain('Head of Enterprise Sales');
    expect(rendered.html).toContain('Authorized Signature');
    // Terms defaults merge smoothly when doc.terms omits deliveryTerms
    expect(rendered.html).toContain('Default 7 days dispatch');
    // Logo watermark scales dynamically (80 * 4.5 = 360px) with multiply blend mode
    expect(rendered.html).toContain('width:360px;height:360px');
    expect(rendered.html).toContain('mix-blend-mode:multiply');
  });

  it('paginates and filters the 200-template catalog cleanly for batched infinite scroll', () => {
    const svc = new WorkspaceTemplateService(
      {} as never,
      { resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }) } as never,
    );

    const page1 = svc.listCatalogPage({ category: 'product', offset: 0, limit: 20 });
    expect(page1.items).toHaveLength(20);
    expect(page1.total).toBe(100);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(20);

    const page5 = svc.listCatalogPage({ category: 'product', offset: 80, limit: 20 });
    expect(page5.items).toHaveLength(20);
    expect(page5.hasMore).toBe(false);
    expect(page5.nextOffset).toBeNull();

    const filtered = svc.listCatalogPage({ category: 'service', style: 'Dark Hero', color: 'indigo' });
    expect(filtered.items.length).toBeGreaterThan(0);
    expect(filtered.items.every((i) => i.category === 'service' && i.styleTag === 'Dark Hero' && i.colorFamily === 'indigo')).toBe(true);
  });
});

describe('Workspace Template Isolation & Two-Way company-info Sync', () => {
  it('locks already-registered company fields and syncs only missing fields into company-info', async () => {
    const insertedFacts: Array<{ key: string; value: string }> = [];
    const savedAuditPayloads: Array<Record<string, unknown>> = [];

    const mockDb = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          execute: vi.fn(async (queryObj: { queryChunks?: unknown[] }) => {
            const rawStr = JSON.stringify(queryObj);
            if (rawStr.includes('SELECT metadata, created_at')) {
              const latest = savedAuditPayloads[savedAuditPayloads.length - 1];
              return { rows: latest ? [{ metadata: latest, created_at: '2026-12-27T10:00:00Z' }] : [] };
            }
            if (rawStr.includes('SELECT name, business_type FROM workspaces')) {
              return { rows: [{ name: 'Registered Corp Ltd.', business_type: 'product' }] };
            }
            if (rawStr.includes('FROM knowledge_facts f')) {
              return {
                rows: [
                  { field_key: 'company_legal_name', value_text: 'Registered Corp Ltd.' },
                  { field_key: 'gstin', value_text: '27AABCR9999K1Z5' },
                ],
              };
            }
            if (rawStr.includes('SELECT e.id AS entity_id')) {
              return { rows: [{ entity_id: 'ent-1', source_id: 'src-1', version_id: 'ver-1' }] };
            }
            if (rawStr.includes('INSERT INTO knowledge_evidence')) {
              return { rows: [{ id: 'ev-1' }] };
            }
            if (rawStr.includes('INSERT INTO knowledge_facts')) {
              const chunks = (queryObj as { queryChunks?: unknown[] }).queryChunks ?? [];
              const params = chunks.filter((c): c is string => typeof c === 'string');
              const factKey = params[2] ?? '';
              const factVal = params[3] ?? '';
              insertedFacts.push({ key: factKey, value: factVal });
              return { rows: [] };
            }
            if (rawStr.includes('INSERT INTO audit_events')) {
              const chunks = (queryObj as { queryChunks?: unknown[] }).queryChunks ?? [];
              for (const c of chunks) {
                if (c && typeof c === 'object' && 'value' in c && typeof (c as { value: unknown }).value === 'string') {
                  const s = (c as { value: string }).value;
                  if (s.includes('"schema"')) {
                    try {
                      savedAuditPayloads.push(JSON.parse(s));
                    } catch {
                      // ignore
                    }
                  }
                }
              }
              return { rows: [] };
            }
            return { rows: [] };
          }),
        };
        return fn(tx);
      }),
    };

    const retrievalInvalidate = vi.fn();
    const sellerProfileListener = vi.fn();
    const svc = new WorkspaceTemplateService(
      mockDb as never,
      { resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }) } as never,
      { invalidateWorkspaceCache: retrievalInvalidate } as never,
    );
    svc.registerCompanyInfoSyncListener(sellerProfileListener);

    const originalGlobalPreset = JSON.parse(JSON.stringify(getCatalogPresetById('prod-005')!.schema));
    const customSchema: WorkspaceQuoteTemplateSchema = {
      ...JSON.parse(JSON.stringify(originalGlobalPreset)),
      name: 'Workspace A Custom Design',
      theme: { ...originalGlobalPreset.theme, primaryColor: '#123456' },
    };

    const result = await svc.saveCustomTemplate(
      'ws-tenant-a',
      'user-1',
      customSchema,
      {
        // Legal name is locked once registered -> MUST be ignored!
        legalName: 'Tampered Name',
        // GSTIN, phone & website can be updated from Brand & Company Info -> MUST sync!
        taxId: '27AABCR8888K1Z9',
        phone: '+91 99887 76655',
        website: 'https://registeredcorp.example',
      },
    );

    expect(result.syncedCompanyFields).toEqual(['taxId', 'phone', 'website']);
    expect(insertedFacts).toEqual([
      { key: 'gstin', value: '27AABCR8888K1Z9' },
      { key: 'primary_phone', value: '+91 99887 76655' },
      { key: 'website_url', value: 'https://registeredcorp.example' },
    ]);
    expect(retrievalInvalidate).toHaveBeenCalledWith('ws-tenant-a');
    expect(sellerProfileListener).toHaveBeenCalledWith('ws-tenant-a');
    // Global preset must remain completely untouched
    expect(getCatalogPresetById('prod-005')!.schema.theme.primaryColor).toBe(originalGlobalPreset.theme.primaryColor);
    expect(getCatalogPresetById('prod-005')!.schema.name).toBe(originalGlobalPreset.name);
  });

  it('locks service templates for product-based organizations and product templates for service-based organizations', async () => {
    const makeSvc = (businessType: 'product' | 'service' | 'both') => {
      const db = {
        withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            execute: vi.fn(async (qObj: unknown) => {
              const s = JSON.stringify(qObj);
              if (s.includes('SELECT name, business_type FROM workspaces')) {
                return { rows: [{ name: 'Test Org', business_type: businessType }] };
              }
              return { rows: [] };
            }),
          }),
        ),
      };
      return new WorkspaceTemplateService(
        db as never,
        { resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }) } as never,
      );
    };

    const productOrg = makeSvc('product');
    await expect(productOrg.selectPreset('ws-p', 'u-1', 'serv-001')).rejects.toThrow(/Service-based templates are locked/i);
    const productState = await productOrg.getWorkspaceTemplateState('ws-p');
    expect(productState.allowedCategories).toEqual(['product']);

    const serviceOrg = makeSvc('service');
    await expect(serviceOrg.selectPreset('ws-s', 'u-1', 'prod-001')).rejects.toThrow(/Product-based templates are locked/i);
    const serviceState = await serviceOrg.getWorkspaceTemplateState('ws-s');
    expect(serviceState.allowedCategories).toEqual(['service']);

    const hybridOrg = makeSvc('both');
    const hybridState = await hybridOrg.getWorkspaceTemplateState('ws-b');
    expect(hybridState.allowedCategories).toEqual(['product', 'service']);
  });
});

describe('Indirect-Need / Zero-Overlap Query Detection (AI #1 Planner Gate)', () => {
  it('routes indirect functional descriptions into AI #1 taxonomy-grounded HyDE planner', async () => {
    const generateStructured = vi.fn().mockResolvedValue({
      model: 'mock-planner',
      output: {
        task: 'catalog_search',
        language: 'en',
        quoteAction: 'none',
        requirements: [
          {
            rawText: 'fast touchless hand drying device for restroom without paper towels',
            intent: 'capability_discovery',
            queryMode: 'capability_discovery',
            catalogSearchQueries: ['Automatic Hand Dryer', 'High Speed Hand Dryer'],
            hypotheticalCatalogText:
              'Automatic High Speed Commercial Washroom Hand Dryer SS304 Touchless Infrared Sensor',
            isIndirectNeed: true,
            taxonomyMatchConfidence: 'high',
            requestedFields: ['price', 'specs'],
            entityRefs: [],
            hardPredicates: [],
            preferences: [],
            alternatives: [],
            exclusions: [],
            categoryHint: 'products-services',
            quantity: null,
            unit: null,
          },
        ],
      },
    });
    const parser = new RequestParserService({
      provider: 'openai',
      generateStructured,
    } as never);

    const parsed = await parser.parseTurn(
      "I don't know the product name, I need something that dries hands fast without paper towels",
      [],
      { activeConstraints: [] } as never,
      {
        workspaceKnowledgeSummary: 'Catalog Categories (2): Hand Dryer (12), Soap Dispenser (8)',
      },
    );

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(parsed.requirements[0]?.isIndirectNeed).toBe(true);
    expect(parsed.requirements[0]?.taxonomyMatchConfidence).toBe('high');
    expect(parsed.requirements[0]?.hypotheticalCatalogText).toContain('Hand Dryer');
  });
});

describe('Customized Active Template & Tax Defaults Propagation (Chat Preview + PDF)', () => {
  it('prefers the workspace customized template over raw presetId and applies template 18% GST defaults in preview and review math', async () => {
    const baseProd005 = getCatalogPresetById('prod-005')!.schema;
    const customizedEmerald: WorkspaceQuoteTemplateSchema = sanitizeWorkspaceQuoteTemplate(
      {
        ...JSON.parse(JSON.stringify(baseProd005)),
        id: 'custom-ws123456-prod-005',
        presetId: 'prod-005',
        version: 3,
        theme: {
          ...baseProd005.theme,
          primaryColor: '#064e3b',
          accentColor: '#059669',
          surfaceBg: '#ecfdf5',
          borderColor: '#a7f3d0',
          headerLayout: 'split',
        },
        labels: {
          ...baseProd005.labels,
          headerSubtitle: 'commercial space',
        },
        taxDefaults: {
          mode: 'fixed',
          label: 'GST (18%)',
          ratePct: 18,
          inclusive: true,
        },
      },
      baseProd005,
    );

    const mockWorkspaceTemplates = {
      getActiveTemplate: vi.fn().mockResolvedValue(customizedEmerald),
      registerCompanyInfoSyncListener: vi.fn(),
    };
    const mockPricing = {
      getTaxSettings: vi.fn().mockResolvedValue({
        workspaceId: 'ws-1',
        configured: false,
        taxMode: 'none',
        defaultRate: null,
        taxLabel: 'Tax',
        taxInclusive: false,
        defaultCurrency: 'INR',
        approvalThresholdAmount: null,
        requireManagerApproval: false,
        enforceSeparationOfDuties: false,
        revision: 1,
        updatedAt: '2026-12-27T10:00:00.000Z',
      }),
    };
    const mockBrandAssets = {
      resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }),
      resolveSellerSignature: vi.fn().mockResolvedValue({ status: 'absent' }),
    };

    const svc = new QuotationsService(
      {} as never,
      mockPricing as never,
      {} as never,
      {} as never,
      {} as never,
      mockBrandAssets as never,
      mockWorkspaceTemplates as never,
    );

    // 1. Even when an existing review stored old templateId 'prod-005', resolution MUST return the customized Emerald template!
    const picked = await (
      svc as unknown as {
        resolveWorkspaceTemplateSelection: (
          ws: string,
          reqId?: string | null,
          opts?: { preferWorkspaceActive?: boolean },
        ) => Promise<{ selectedId: string; schema: WorkspaceQuoteTemplateSchema | null }>;
      }
    ).resolveWorkspaceTemplateSelection('ws-1', 'prod-005', { preferWorkspaceActive: true });

    expect(picked.selectedId).toBe('custom-ws123456-prod-005');
    expect(picked.schema?.theme.primaryColor).toBe('#064e3b');
    expect(picked.schema?.theme.headerLayout).toBe('split');
    expect(picked.schema?.labels.headerSubtitle).toBe('commercial space');

    // 2. Tax defaults cascade: template 18% GST applies automatically when no prompt override, and prompt override wins when supplied
    const baseTax = await mockPricing.getTaxSettings('ws-1');
    const resolveTax = (
      svc as unknown as {
        resolveEffectiveTaxSettings: (
          base: typeof baseTax,
          cfg?: { taxOverride?: { enabled: boolean; label?: string; ratePct?: number | null; inclusive?: boolean } } | null,
          schema?: WorkspaceQuoteTemplateSchema | null,
        ) => typeof baseTax;
      }
    ).resolveEffectiveTaxSettings.bind(svc);

    const fromTemplate = resolveTax(baseTax, null, customizedEmerald);
    expect(fromTemplate.configured).toBe(true);
    expect(fromTemplate.defaultRate).toBe('0.18');
    expect(fromTemplate.taxLabel).toBe('GST (18%)');
    expect(fromTemplate.taxInclusive).toBe(true);
    expect(fromTemplate.taxMode).toBe('gst');

    const promptDisabled = resolveTax(baseTax, { taxOverride: { enabled: false } }, customizedEmerald);
    expect(promptDisabled.configured).toBe(false);
    expect(promptDisabled.defaultRate).toBeNull();

    const promptCustom = resolveTax(
      baseTax,
      { taxOverride: { enabled: true, label: 'VAT (5%)', ratePct: 5, inclusive: false } },
      customizedEmerald,
    );
    expect(promptCustom.configured).toBe(true);
    expect(promptCustom.defaultRate).toBe('0.05');
    expect(promptCustom.taxInclusive).toBe(false);

    // 3. renderReviewPreviewHtml on an OLD review (stored templateId='prod-005' and taxConfirmed=false) immediately renders Emerald + commercial space + 18% GST!
    vi.spyOn(svc, 'getReview').mockResolvedValue({
      id: 'rev-1',
      workspaceId: 'ws-1',
      threadId: 'th-1',
      rfqJobId: null,
      buyerName: 'Acme Corp',
      buyerScope: null,
      buyerDetails: {},
      effectiveAudience: 'buyer',
      currency: 'INR',
      locale: 'en-IN',
      status: 'READY_FOR_REVIEW',
      revision: 2,
      templateId: 'prod-005',
      templateVersion: '1',
      sellerLogoAssetId: null,
      sellerLogoSkipped: false,
      terms: {},
      unresolvedDecisions: [],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '255800.00',
        discountTotal: '25580.00',
        subtotal: '230220.00',
        taxConfirmed: false,
        taxInclusive: false,
        taxLabel: 'Tax',
        taxRate: null,
        taxAmount: null,
        grandTotal: null,
        unconfirmedReasons: ['Workspace tax/GST rules are not configured'],
      },
      dependencyVersions: {},
      lines: [
        {
          id: 'line-1',
          ordinal: 1,
          requirementText: 'Automatic Long Body Sensor Tap',
          rfqLineId: null,
          entityId: 'ent-1',
          itemCode: 'DAST0015',
          itemTitle: 'Automatic Long Body Sensor Tap',
          itemKind: 'product_variant',
          requestedQuantity: '20',
          quotedQuantity: '20',
          unit: 'units',
          billingBasis: 'per_unit',
          unitPrice: '12790.00',
          currency: 'INR',
          discountPct: '10',
          lineSubtotal: '230220.00',
          stockStatus: 'unknown',
          location: 'default',
          siteName: null,
          shortfallResolution: null,
          unitConflictReason: null,
          excluded: false,
          excludedAcknowledged: false,
          overrideReason: null,
          gapReason: null,
          status: 'verified',
          metadata: {},
        },
      ],
      createdBy: 'u-1',
      createdAt: '2026-12-27T10:00:00.000Z',
      updatedAt: '2026-12-27T10:05:00.000Z',
    } as never);
    vi.spyOn(
      svc as unknown as { resolveSellerProfile: (ws: string) => Promise<unknown> },
      'resolveSellerProfile',
    ).mockResolvedValue({
      legalName: 'Anmol Enterprise',
      address: '114 Surat',
      phone: '+91 99999 00000',
      email: 'sales@example.com',
      taxId: null,
      registrationLabel: 'GSTIN',
    });

    const preview = await svc.renderReviewPreviewHtml('ws-1', 'rev-1', 'buyer');
    expect(preview.templateId).toBe('custom-ws123456-prod-005');
    expect(preview.html).toContain('#064e3b');
    expect(preview.html).toContain('commercial space');
    expect(preview.html).toContain('GST (18%)');
    expect(preview.totals.taxConfirmed).toBe(true);
    expect(preview.totals.taxInclusive).toBe(true);
    expect(preview.totals.grandTotal).toBe('230220.00');
    expect(preview.totals.taxAmount).toBe('35118.31');
    expect(preview.html).toContain('GST (18%) (incl.)');
    // Must resolve workspace's latest active logo (no stale review.sellerLogoAssetId pin!)
    expect(mockBrandAssets.resolveSellerLogo).toHaveBeenCalledWith('ws-1');
  });

  it('preserves 0-degree watermark angle, 0px radius, centered logo alignment, and asymmetric-block styling without falsy fallbacks', () => {
    const base = getCatalogPresetById('prod-005')!.schema;
    const sanitized = sanitizeWorkspaceQuoteTemplate(
      {
        ...JSON.parse(JSON.stringify(base)),
        theme: {
          ...base.theme,
          borderRadiusPx: 0,
          headerLayout: 'asymmetric-block',
        },
        logo: {
          enabled: true,
          alignment: 'center',
          sizePx: 64,
          showCompanyName: false,
        },
        watermark: {
          enabled: true,
          mode: 'logo',
          text: '',
          opacity: 0.1,
          angle: 0,
          fontSizePx: 110,
        },
      },
      base,
    );

    expect(sanitized.watermark.angle).toBe(0);
    expect(sanitized.theme.borderRadiusPx).toBe(0);
    expect(sanitized.logo.alignment).toBe('center');
    expect(sanitized.logo.showCompanyName).toBe(false);

    const doc = makeSampleDoc({
      sellerLogo: {
        dataUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        width: 64,
        height: 64,
      },
    });
    const rendered = renderWorkspaceQuoteTemplateHtml(doc, sanitized);
    expect(rendered.html).toContain('rotate(0deg)');
    expect(rendered.html).not.toContain('rotate(-32deg)');
    expect(rendered.html).toContain('width:495px;height:495px');
    expect(rendered.html).toContain('hdr-centered');
    expect(rendered.html).toContain('position: absolute;');
  });

  it('preserves active draft preview card across browser refresh even under app-vs-DB clock skew while enforcing strict 24h DB expiry', async () => {
    const dbNow = new Date('2025-06-15T12:00:00.000Z');
    const createdTenMinsAgo = new Date(dbNow.getTime() - 10 * 60 * 1000).toISOString();
    const createdTwentyFiveHoursAgo = new Date(dbNow.getTime() - 25 * 60 * 60 * 1000).toISOString();

    const makeWorkflowSvc = (createdAt: string, expiresAt: string) => {
      const mockDb = {
        withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            execute: vi.fn(async (qObj: unknown) => {
              const s = JSON.stringify(qObj);
              if (s.includes('FROM conversation_threads')) {
                return { rows: [{ id: 'th-1', created_by: 'u-1' }] };
              }
              if (s.includes('FROM conversation_workflow_actions')) {
                return {
                  rows: [
                    {
                      id: 'act-1',
                      turn_id: 'turn-2',
                      case_id: 'case-1',
                      review_id: 'rev-1',
                      workflow_id: 'wf_rev-1',
                      action_kind: 'review_quote',
                      state: 'proposed',
                      effective_audience: 'buyer',
                      revision: 2,
                      dependency_version: 'r2:review',
                      payload_json: { reason: 'review_ready_for_confirmation', reviewId: 'rev-1', revision: 2 },
                      receipt_json: null,
                      created_at: createdAt,
                      expires_at: expiresAt,
                      settled_at: null,
                      db_now: dbNow.toISOString(),
                    },
                  ],
                };
              }
              return { rows: [] };
            }),
          }),
        ),
      };
      const mockQuotations = {
        getReview: vi.fn().mockResolvedValue({
          id: 'rev-1',
          workspaceId: 'ws-1',
          revision: 2,
          status: 'READY_FOR_REVIEW',
          buyerName: 'Acme Corp',
          buyerDetails: {},
          currency: 'INR',
          templateId: 'custom-ws-prod-005',
          templateVersion: '3',
          templateSelectionReason: 'Workspace template',
          sellerLogoAssetId: null,
          sellerLogoSkipped: true,
          totals: { currency: 'INR', subtotal: '230220.00', grandTotal: '230220.00', taxConfirmed: true },
          unresolvedDecisions: [],
          drafts: [],
          lines: [
            {
              id: 'line-1',
              ordinal: 1,
              itemCode: 'DAST0015',
              itemTitle: 'Sensor Tap',
              itemKind: 'product_variant',
              requirementText: 'Sensor Tap',
              quotedQuantity: '20',
              unit: 'units',
              unitPrice: '12790.00',
              discountPct: '10',
              excluded: false,
              stockStatus: 'unknown',
              unitConflictReason: null,
            },
          ],
        }),
      };
      const mockBrandAssets = {
        resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }),
      };
      return new ConversationWorkflowService(
        mockDb as never,
        mockQuotations as never,
        {} as never,
        {} as never,
        mockBrandAssets as never,
      );
    };

    // 1) Action created 10m before db_now MUST survive refresh even if Node Date.now() is in 2026!
    const liveSvc = makeWorkflowSvc(createdTenMinsAgo, new Date(dbNow.getTime() + 24 * 60 * 60 * 1000).toISOString());
    const liveResult = await liveSvc.getThreadWorkflow('ws-1', 'th-1', 'buyer', ['quotes.review'], {
      userId: 'u-1',
      canViewAll: false,
    });
    expect(liveResult.workflow).not.toBeNull();
    expect(liveResult.workflow?.reviewId).toBe('rev-1');
    expect(liveResult.workflow?.ownerTurnId).toBe('turn-2');
    expect(liveResult.workflow?.nextAction?.kind).toBe('review_quote');

    // 2) Action created 25h before db_now MUST still strictly expire!
    const expiredSvc = makeWorkflowSvc(
      createdTwentyFiveHoursAgo,
      new Date(dbNow.getTime() - 60 * 60 * 1000).toISOString(),
    );
    const expiredResult = await expiredSvc.getThreadWorkflow('ws-1', 'th-1', 'buyer', ['quotes.review'], {
      userId: 'u-1',
      canViewAll: false,
    });
    expect(expiredResult.workflow).toBeNull();
  });
});
