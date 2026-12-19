import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  computeCanonicalLineAmounts,
  normalizeCanonicalTotals,
  summarizeCompatibleQuantities,
  type QuoteDocument,
  type QuoteDocumentLine,
} from './templates/quote-document.model.js';
import {
  QUOTE_TEMPLATE_REGISTRY,
  renderQuoteDocumentHtml,
  selectQuoteTemplate,
} from './templates/template-registry.js';
import {
  buildRunningHeaderFooterTemplates,
  renderDraftFooter,
} from './templates/template-primitives.js';
import { computeCommercialTotals } from '../pricing/dto/pricing.contracts.js';
import { BrandAssetsService } from './services/brand-assets.service.js';
import { RequestParserService } from '../conversations/services/request-parser.service.js';
import { validateRenderedAnswer } from '../conversations/services/answer-renderer.service.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { AiService } from '../../infrastructure/ai/ai.service.js';
import type { Claim } from '../conversations/dto/conversation.contracts.js';

const mockAi = { provider: 'disabled' } as unknown as AiService;

function makeLine(partial: Partial<QuoteDocumentLine> & { ordinal: number; itemTitle: string }): QuoteDocumentLine {
  const calc = computeCanonicalLineAmounts({
    unitPrice: partial.unitPrice ?? '100',
    quotedQuantity: partial.quotedQuantity ?? '1',
    discountPct: partial.discountPct ?? '0',
  });
  return {
    itemCode: partial.itemCode ?? `SKU-${partial.ordinal}`,
    itemKind: partial.itemKind ?? 'product_variant',
    requirementText: partial.requirementText ?? partial.itemTitle,
    requestedQuantity: partial.requestedQuantity ?? partial.quotedQuantity ?? '1',
    quotedQuantity: partial.quotedQuantity ?? '1',
    unit: partial.unit ?? 'unit',
    billingBasis: partial.billingBasis ?? 'per unit',
    unitPrice: partial.unitPrice ?? '100',
    currency: partial.currency ?? 'INR',
    discountPct: partial.discountPct ?? '0',
    lineGross: calc.lineGross,
    lineDiscount: calc.lineDiscount,
    lineSubtotal: calc.lineSubtotal,
    stockStatus: partial.stockStatus ?? 'verified_sufficient',
    ...partial,
  };
}

function makeBaseDoc(lines: QuoteDocumentLine[], overrides: Partial<QuoteDocument> = {}): QuoteDocument {
  return {
    draftCode: 'QT-2026-TEST',
    versionNumber: 1,
    isPreview: false,
    createdAt: '2026-12-13T04:00:00.000Z',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    effectiveAudience: 'buyer',
    approvalStatus: 'not_required',
    snapshotDigest: 'digest-1234567890abcdef',
    templateId: '01-executive-letter',
    templateVersion: '1.0.0',
    seller: {
      legalName: 'Apex Flow Systems Pvt Ltd',
      address: 'MIDC Phase II, Pune',
      email: 'sales@apexflow.example',
      phone: '+91 20 6601 8840',
      taxId: '27AAECA4291K1Z8',
      registrationLabel: 'GSTIN',
    },
    sellerLogo: null,
    buyer: {
      legalName: 'Bharat Facilities Ltd',
      address: 'BKC, Mumbai',
      country: 'India',
    },
    includedLines: lines,
    excludedLines: [],
    totals: normalizeCanonicalTotals(
      {
        currency: 'INR',
        grossSubtotal: '200.00',
        discountTotal: '20.00',
        subtotal: '180.00',
        taxConfirmed: true,
        taxInclusive: false,
        taxLabel: 'GST 18%',
        taxRate: '0.18',
        taxAmount: '32.40',
        grandTotal: '212.40',
      },
      lines,
    ),
    terms: {
      validityDays: 15,
      paymentTerms: '50% advance, 50% prior to dispatch',
    },
    ...overrides,
  };
}

describe('Section 7 & 10: Canonical Money Math, Tax Normalization & Unit Compatibility', () => {
  it('computes exact 2 × ₹100, 10% off, 18% exclusive tax: gross ₹200, discount ₹20, net ₹180, tax ₹32.40, total ₹212.40', () => {
    const res = computeCommercialTotals(
      [{ lineId: 'l1', unitPrice: '100', quantity: '2', discountPct: '10', currency: 'INR', excluded: false }],
      {
        configured: true,
        taxLabel: 'GST 18%',
        defaultRate: '0.18',
        taxInclusive: false,
      },
    );
    expect(res.grossSubtotal).toBe('200.00');
    expect(res.discountTotal).toBe('20.00');
    expect(res.subtotal).toBe('180.00');
    expect(res.taxConfirmed).toBe(true);
    expect(res.taxAmount).toBe('32.40');
    expect(res.grandTotal).toBe('212.40');
  });

  it('handles tax-inclusive, zero-rated, unconfirmed tax, half-cent rounding, and mixed currency refusal', () => {
    const inclusive = computeCommercialTotals(
      [{ lineId: 'l1', unitPrice: '118', quantity: '1', discountPct: '0', currency: 'INR', excluded: false }],
      {
        configured: true,
        taxLabel: 'GST 18% (Incl.)',
        defaultRate: '0.18',
        taxInclusive: true,
      },
    );
    expect(inclusive.subtotal).toBe('118.00');
    expect(inclusive.taxAmount).toBe('18.00');
    expect(inclusive.grandTotal).toBe('118.00');

    const zeroTax = computeCommercialTotals(
      [{ lineId: 'l1', unitPrice: '100', quantity: '2', discountPct: '0', currency: 'USD', excluded: false }],
      {
        configured: true,
        taxLabel: 'Export 0%',
        defaultRate: '0',
        taxInclusive: false,
      },
    );
    expect(zeroTax.taxConfirmed).toBe(true);
    expect(zeroTax.taxAmount).toBe('0.00');
    expect(zeroTax.grandTotal).toBe('200.00');

    const unconfirmed = computeCommercialTotals(
      [{ lineId: 'l1', unitPrice: '100', quantity: '2', discountPct: '0', currency: 'INR', excluded: false }],
      {
        configured: false,
        taxLabel: 'Tax unconfirmed',
        defaultRate: null,
        taxInclusive: false,
      },
    );
    expect(unconfirmed.taxConfirmed).toBe(false);
    expect(unconfirmed.taxAmount).toBeNull();
    expect(unconfirmed.grandTotal).toBeNull();

    const mixed = computeCommercialTotals(
      [
        { lineId: 'l1', unitPrice: '100', quantity: '1', discountPct: '0', currency: 'INR', excluded: false },
        { lineId: 'l2', unitPrice: '50', quantity: '1', discountPct: '0', currency: 'USD', excluded: false },
      ],
      {
        configured: true,
        taxLabel: 'GST 18%',
        defaultRate: '0.18',
        taxInclusive: false,
      },
    );
    expect(mixed.mixedCurrencies).toEqual(['INR', 'USD']);
    expect(mixed.subtotal).toBeNull();
    expect(mixed.grandTotal).toBeNull();

    // Half-cent rounding: 1 × 10.005 -> 10.01
    const halfCent = computeCanonicalLineAmounts({ unitPrice: '10.005', quotedQuantity: '1', discountPct: '0' });
    expect(halfCent.lineSubtotal).toBe('10.01');
  });

  it('normalizes legacy taxConfigured snapshots and prevents double-discount subtraction', () => {
    const normalized = normalizeCanonicalTotals({
      currency: 'INR',
      subtotal: '180.00',
      discountTotal: '20.00',
      taxConfigured: true,
      taxLabel: 'GST 18%',
      taxRate: '0.18',
      taxAmount: '32.40',
      grandTotal: '212.40',
    });
    expect(normalized.taxConfirmed).toBe(true);
    expect(normalized.grossSubtotal).toBe('200.00');
    expect(normalized.discountTotal).toBe('20.00');
    expect(normalized.subtotal).toBe('180.00');
    expect(normalized.grandTotal).toBe('212.40');
  });

  it('sums compatible units cleanly (30 units) and refuses to sum incompatible units', () => {
    const sixSameUnit = [3, 6, 5, 6, 4, 6].map((q, i) =>
      makeLine({ ordinal: i + 1, itemTitle: `Item ${i + 1}`, quotedQuantity: String(q), unit: 'unit' }),
    );
    expect(summarizeCompatibleQuantities(sixSameUnit)).toBe('30 units');

    const mixedUnits = [
      makeLine({ ordinal: 1, itemTitle: 'Hardware', quotedQuantity: '10', unit: 'unit' }),
      makeLine({ ordinal: 2, itemTitle: 'Install Labor', quotedQuantity: '20', unit: 'hour', itemKind: 'service_offering' }),
    ];
    expect(summarizeCompatibleQuantities(mixedUnits)).toBe('2 lines (mixed units)');
  });
});

describe('Section 8: 20 Distinct Templates & Deterministic Selector', () => {
  it('registers exactly 20 distinct templates with distinct body HTML compositions', () => {
    expect(QUOTE_TEMPLATE_REGISTRY).toHaveLength(20);
    const ids = new Set(QUOTE_TEMPLATE_REGISTRY.map((t) => t.id));
    expect(ids.size).toBe(20);

    const line = makeLine({ ordinal: 1, itemCode: 'DSCN0012', itemTitle: 'Sign Plate', quotedQuantity: '2', unitPrice: '100', discountPct: '10' });
    const signatures = new Set<string>();
    for (const tpl of QUOTE_TEMPLATE_REGISTRY) {
      const draftDoc = makeBaseDoc([line], {
        templateId: tpl.id,
        lifecycleState: 'draft',
        referenceNumber: 'RFQ-9988',
        projectTitle: 'Tower B Rollout',
        shipTo: { legalName: 'Pune Logistics Park', address: 'Chakan MIDC Phase II' },
        terms: {
          validityDays: 15,
          paymentTerms: '50% advance, 50% prior to dispatch',
          deliveryTerms: '7 business days',
          warrantyTerms: '24 months warranty',
          notes: 'Standard freight excluded',
        },
        signatory: { name: 'Anmol Ratan Sinha', title: 'Director Sales' },
      });
      // Pending manager approval keeps explicit PENDING APPROVAL watermark & banner across all 20 templates
      const pendingDoc = { ...draftDoc, approvalStatus: 'pending_approval', lifecycleState: 'pending_approval' as const };
      const { html: pendingHtml } = renderQuoteDocumentHtml(pendingDoc);
      expect(pendingHtml).toContain('class="draft-watermark"');
      expect(pendingHtml).toContain('PENDING APPROVAL');
      expect(pendingHtml).toContain('PENDING MANAGER APPROVAL');

      // Confirmed commercial quotation (not_required or approved, even before separate formal issue) renders as a clean original quotation with ZERO DRAFT banner/watermark
      const confirmedDoc = { ...draftDoc, approvalStatus: 'not_required', lifecycleState: 'draft' as const };
      const { html } = renderQuoteDocumentHtml(confirmedDoc);
      expect(html).not.toContain('draft-watermark');
      expect(html).not.toContain('DRAFT DOCUMENT');
      expect(html).not.toContain('NOT YET ISSUED');
      const shellIdx = html.indexOf('<div class="doc-shell">');
      const shellMarkup = html.slice(shellIdx > 0 ? shellIdx : 0);
      expect(shellMarkup).not.toContain('DRAFT');
      expect(html).toContain('QT-2026-TEST');
      // Verify all key seller/buyer/terms/signatory info appears cleanly
      expect(html).toContain('Apex Flow Systems Pvt Ltd');
      expect(html).toContain('27AAECA4291K1Z8');
      expect(html).toContain('Bharat Facilities Ltd');
      expect(html).toContain('24 months warranty');
      expect(html).toContain('Anmol Ratan Sinha');
      if (tpl.id === '13-comparison-brief') {
        // Comparison Brief intentionally avoids summing across mutually exclusive alternatives; displays nominated option net (180.00) & tax (32.40)
        expect(html).toContain('180.00');
        expect(html).toContain('32.40');
      } else {
        expect(html).toContain('212.40');
      }
      // Compare layout body markup after the shared styles to verify 20 genuinely distinct compositions
      const layoutMarkup = shellMarkup.replace(/QT-2026-TEST|digest-12345|[0-9]{2}-[a-z-]+/g, '');
      signatures.add(layoutMarkup.slice(0, 1200));
    }
    expect(signatures.size).toBe(20);
  });

  it('omits all unmentioned fields, raw chat prompts, unverified stock, and DRAFT banners across all 20 templates while preserving shipping totals', () => {
    const line = makeLine({
      ordinal: 1,
      itemCode: 'DAHD0079',
      itemTitle: 'Stainless Steel Hand Dryer - 1800W',
      requirementText: 'dahd0079 3 qty and 1500 shipping charges',
      quotedQuantity: '3',
      unit: 'units',
      unitPrice: '18590.00',
      discountPct: '0',
      stockStatus: 'unverified',
      billingBasis: null,
      description: null,
      offeredSpec: null,
      deliverable: null,
    });
    for (const tpl of QUOTE_TEMPLATE_REGISTRY) {
      const minimalDoc = makeBaseDoc([line], {
        templateId: tpl.id,
        lifecycleState: 'draft',
        approvalStatus: 'not_required',
        draftCode: 'QT-7C1108-V1',
        buyer: { legalName: 'rishi', phone: '+918733942557' },
        terms: {},
        signatory: { name: null, title: null },
        totals: {
          currency: 'INR',
          mixedCurrencies: [],
          grossSubtotal: '55770.00',
          discountTotal: '0.00',
          subtotal: '55770.00',
          freightMode: 'chargeable',
          freightAmount: '1500.00',
          freightLabel: 'Shipping / Freight',
          taxConfirmed: false,
          taxInclusive: false,
          taxLabel: 'Tax unconfirmed',
          taxRate: null,
          taxAmount: null,
          grandTotal: null,
          unconfirmedReasons: ['Workspace tax/GST rules are not configured'],
        },
      });
      const { html } = renderQuoteDocumentHtml(minimalDoc);
      const shellIdx = html.indexOf('<div class="doc-shell">');
      const bodyMarkup = html.slice(shellIdx > 0 ? shellIdx : 0);

      // Clean original quotation — NO draft banners, watermarks, or unissued stamps
      expect(html).not.toContain('draft-watermark');
      expect(bodyMarkup).not.toMatch(/\bDRAFT\b/);
      expect(bodyMarkup).not.toContain('NOT YET ISSUED');
      expect(bodyMarkup).not.toContain('UNISSUED');

      // Zero unmentioned fields or raw chat prompt leaks
      expect(bodyMarkup).not.toContain('dahd0079 3 qty and 1500');
      expect(bodyMarkup).not.toContain('Tax unconfirmed');
      expect(bodyMarkup).not.toContain('unverified');
      expect(bodyMarkup).not.toContain('Authorized Signatory');
      expect(bodyMarkup).not.toContain('Terms &amp; Assurance');
      expect(bodyMarkup).not.toContain('Walk-in / Direct Inquiry');
      expect(bodyMarkup).not.toContain('Standard workspace terms apply');
      expect(bodyMarkup).not.toContain('Buyer details not specified');
      expect(bodyMarkup).not.toContain('TBD post-PO');
      expect(bodyMarkup).not.toContain('TBD on Confirmation');

      // Shipping ₹1,500.00 and pre-tax combined total ₹57,270.00 MUST appear!
      expect(bodyMarkup).toContain('1,500.00');
      expect(bodyMarkup).toContain('57,270.00');
      expect(bodyMarkup).toContain('DAHD0079');
      expect(bodyMarkup).toContain('rishi');
      expect(bodyMarkup).toContain('+918733942557');

      // Running PDF header/footer and body footer also stay clean (no DRAFT / UNISSUED)
      const running = buildRunningHeaderFooterTemplates(minimalDoc);
      expect(running.headerTemplate).toContain('Quotation QT-7C1108-V1');
      expect(running.headerTemplate).not.toContain('DRAFT');
      expect(running.footerTemplate).toContain('Commercial Quotation');
      expect(running.footerTemplate).not.toContain('DRAFT');
      expect(renderDraftFooter(minimalDoc)).not.toContain('DRAFT');
    }
  });

  it('deterministically picks vertical-appropriate templates and omits quote number in preview mode', () => {
    const rentalDoc = makeBaseDoc([
      makeLine({ ordinal: 1, itemTitle: 'HEPA Air Scrubber', billingBasis: 'per month rental', rentalStartDate: '2026-12-15', securityDeposit: '25000' }),
    ]);
    expect(selectQuoteTemplate(rentalDoc).selectedId).toBe('15-rental-schedule');

    const multiSiteDoc = makeBaseDoc([
      makeLine({ ordinal: 1, itemTitle: 'Dryer A', siteName: 'Mumbai' }),
      makeLine({ ordinal: 2, itemTitle: 'Dryer B', siteName: 'Bengaluru' }),
    ]);
    expect(selectQuoteTemplate(multiSiteDoc).selectedId).toBe('11-multiple-sites');

    const supplyInstallDoc = makeBaseDoc([
      makeLine({ ordinal: 1, itemTitle: 'Queue Manager', itemKind: 'product_variant' }),
      makeLine({ ordinal: 2, itemTitle: 'Installation', itemKind: 'service_offering', billingBasis: 'per visit' }),
    ]);
    expect(selectQuoteTemplate(supplyInstallDoc).selectedId).toBe('09-supply-install');

    const intlDoc = makeBaseDoc(
      [makeLine({ ordinal: 1, itemTitle: 'Export Dryer', currency: 'USD', unitPrice: '500' })],
      { incoterms: 'CIF Dubai', buyer: { legalName: 'Al-Noor LLC', country: 'UAE' } },
    );
    expect(selectQuoteTemplate(intlDoc).selectedId).toBe('18-international-offer');

    const previewDoc = makeBaseDoc([makeLine({ ordinal: 1, itemTitle: 'Preview Item', unit: 'per_unit' })], {
      isPreview: true,
      draftCode: 'PREVIEW-ONLY',
      buyer: { legalName: '' },
    });
    const { html } = renderQuoteDocumentHtml(previewDoc);
    expect(html).toContain('PREVIEW');
    expect(html).not.toContain('Unspecified Buyer');
    expect(html).not.toContain('per_unit');
    expect(html).toContain('Dear Sir / Madam,');
  });
});

describe('Section 6: Seller Logo Validation & Re-encoding Security', () => {
  it('re-encodes valid PNG and rejects SVG/HTML spoofing payloads', async () => {
    const stored = new Map<string, Buffer>();
    const storageMock = {
      putObject: vi.fn(async (key: string, buf: Buffer) => {
        stored.set(key, buf);
      }),
      getObjectBuffer: vi.fn(async (key: string) => stored.get(key) ?? null),
    };
    const dbMock = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          execute: vi.fn(async () => ({
            rows: [
              {
                id: 'asset-1',
                sha256: 'abc123',
                content_type: 'image/png',
                size_bytes: 512,
                width_px: 120,
                height_px: 40,
                created_at: new Date().toISOString(),
              },
            ],
          })),
        }),
      ),
    };

    const service = new BrandAssetsService(dbMock as never, storageMock as never);
    const validPng = await sharp({
      create: { width: 120, height: 40, channels: 4, background: { r: 20, g: 50, b: 140, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const uploaded = await service.uploadSellerLogo(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      validPng,
    );
    expect(uploaded.widthPx).toBe(120);
    expect(uploaded.heightPx).toBe(40);
    expect(uploaded.contentType).toBe('image/png');
    expect(storageMock.putObject).toHaveBeenCalledTimes(1);

    const svgSpoof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expect(
      service.uploadSellerLogo(
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
        svgSpoof,
      ),
    ).rejects.toThrow(/Only PNG, JPEG, or WebP/i);
  });
});

describe('Section 4 & 10: Structured Line Parsing, Ordinal Edit & Production RLS Fail-Closed', () => {
  const parser = new RequestParserService(mockAi);

  it('parses Indian grouping, leading zeros, duplicates, and ordinal edits accurately', async () => {
    const parsed = await parser.parseTurn(
      'Proceed further with these quantities: DQMG0019 — Qty: 1,00,000, DSCN0012 — Qty: 0042, DQMG0019 — Qty: 4',
      [],
      {},
    );
    const bound = parsed.requirements
      .filter((r) => r.entityRefs.some((e) => e.kind === 'sku_or_code'))
      .map((r) => ({
        sku: r.entityRefs.find((e) => e.kind === 'sku_or_code')?.raw,
        qty: r.quantity,
      }));
    expect(bound).toEqual([
      { sku: 'DQMG0019', qty: '100000' },
      { sku: 'DSCN0012', qty: '42' },
      { sku: 'DQMG0019', qty: '4' },
    ]);

    const editTurn = await parser.parseTurn('change the first to four', [], {
      activeReviewId: '00000000-0000-4000-8000-000000000099',
    });
    expect(editTurn.requirements[0]?.intent).toBe('quote_workflow');

    // Verify DQMG0019 subtotal shift from 3 -> 4 at ₹2,025
    expect(computeCanonicalLineAmounts({ unitPrice: '2025', quotedQuantity: '3', discountPct: '0' }).lineSubtotal).toBe('6075.00');
    expect(computeCanonicalLineAmounts({ unitPrice: '2025', quotedQuantity: '4', discountPct: '0' }).lineSubtotal).toBe('8100.00');
  });

  it('rejects mistyped SKU DCSN0012 when only DSCN0012 is grounded', () => {
    const evId = '11111111-1111-4111-8111-111111111111';
    const claim: Claim = {
      requirementId: 'r1',
      subjectId: '22222222-2222-4222-8222-222222222222',
      subjectCode: 'DSCN0012',
      subjectTitle: 'Quick Mount Aluminum Material',
      field: 'price',
      typedValue: '₹950',
      unit: 'per_unit',
      currency: 'INR',
      basis: 'per_unit',
      verdict: 'supported',
      evidenceRefs: [
        {
          evidenceId: evId,
          sourceId: null,
          sourceVersionId: null,
          entityId: '22222222-2222-4222-8222-222222222222',
          factId: null,
          locator: null,
          observedAt: null,
          visibility: 'buyer_facing',
        },
      ],
    };
    const valid = validateRenderedAnswer(
      `Quick Mount Aluminum Material DCSN0012 is ₹950 [ev:${evId}].`,
      new Set([evId]),
      'buyer',
      [claim],
      [],
    );
    expect(valid.valid).toBe(false);
    expect(valid.violations.some((r) => r.includes('DCSN0012'))).toBe(true);
  });

  it('throws fail-closed in production when runtime DB role has BYPASSRLS or SUPERUSER', async () => {
    const mockConfig = {
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === 'app.nodeEnv') return 'production';
        if (key === 'database.url') return 'postgres://postgres:secret@localhost:5432/prod';
        return fallback;
      }),
    };
    const dbService = new DatabaseService(mockConfig as never);
    // Stub schemaStatus and warmPool so we test the exact RLS role gate
    vi.spyOn(dbService, 'schemaStatus').mockResolvedValue({ pending: [], appliedCount: 9, expectedCount: 9 });
    (dbService as unknown as { pool: { query: ReturnType<typeof vi.fn>; options: { max: number }; connect: ReturnType<typeof vi.fn> } }).pool = {
      options: { max: 2 },
      connect: vi.fn(async () => ({ release: vi.fn() })),
      query: vi.fn(async () => ({
        rows: [{ rolname: 'neondb_owner', rolsuper: true, rolbypassrls: true }],
      })),
    };
    await expect(dbService.onApplicationBootstrap()).rejects.toThrow(/BYPASSRLS|superuser/i);
  });
});

describe('Autonomous 20-Template Selection Engine', () => {
  const baseTotals = {
    currency: 'INR',
    mixedCurrencies: [],
    grossSubtotal: '27800',
    discountTotal: '0',
    subtotal: '27800',
    taxConfirmed: false,
    taxInclusive: false,
    taxLabel: 'Tax',
    taxRate: null,
    taxAmount: null,
    grandTotal: '27800',
    unconfirmedReasons: ['tax_unconfirmed'],
  };

  const makeLine = (ordinal: number, overrides: Partial<QuoteDocument['includedLines'][number]> = {}) => ({
    ordinal,
    itemCode: `SKU-${ordinal}`,
    itemTitle: `Commercial Unit ${ordinal}`,
    itemKind: 'product_variant',
    requirementText: `Commercial Unit ${ordinal}`,
    requestedQuantity: '2',
    quotedQuantity: '2',
    unit: 'units',
    billingBasis: 'per_unit',
    unitPrice: '13900',
    currency: 'INR',
    discountPct: '0',
    lineGross: '27800',
    lineDiscount: '0',
    lineSubtotal: '27800',
    stockStatus: 'unverified',
    ...overrides,
  });

  it('automatically selects the optimal template across diverse commercial structures', () => {
    // 1. Compact direct 1-item product quote -> 03-product-spotlight
    const spotlight = selectQuoteTemplate({
      includedLines: [makeLine(1)],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Acme Corp', phone: '+91 98765 43210' },
    });
    expect(spotlight.selectedId).toBe('03-product-spotlight');
    expect(spotlight.mode).toBe('auto');

    // 2. Formal 5-item quote with buyer address & terms -> 01-executive-letter
    const execLetter = selectQuoteTemplate({
      includedLines: [1, 2, 3, 4, 5].map((i) => makeLine(i)),
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Acme Corp', contactName: 'R. Verma', address: '12 Industrial Park' },
      terms: { paymentTerms: 'Net 30 days', validityDays: 15 },
    });
    expect(execLetter.selectedId).toBe('01-executive-letter');

    // 3. Verified B2B GST quote with buyer & seller GSTIN -> 17-tax-breakdown
    const taxB2b = selectQuoteTemplate({
      includedLines: [makeLine(1, { hsnSacCode: '8421' }), makeLine(2, { hsnSacCode: '8421' })],
      excludedLines: [],
      totals: {
        ...baseTotals,
        taxConfirmed: true,
        taxLabel: 'GST 18%',
        taxAmount: '5004',
        grandTotal: '32804',
        taxBreakdown: [
          { label: 'CGST', ratePct: '9', amount: '2502' },
          { label: 'SGST', ratePct: '9', amount: '2502' },
        ],
      },
      seller: { legalName: 'Seller Co', taxId: '24AAAAA0000A1Z5' },
      buyer: { legalName: 'Buyer Co', taxId: '27BBBBB1111B1Z2' },
    });
    expect(taxB2b.selectedId).toBe('17-tax-breakdown');

    // 4. Wholesale 14-SKU catalog -> 02-precision-ledger (landscape)
    const wholesale = selectQuoteTemplate({
      includedLines: Array.from({ length: 14 }, (_, i) => makeLine(i + 1)),
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Wholesale Hub' },
    });
    expect(wholesale.selectedId).toBe('02-precision-ledger');

    // 5. Large 28-line tender/bid -> 20-tender-dossier
    const tender = selectQuoteTemplate({
      includedLines: Array.from({ length: 28 }, (_, i) => makeLine(i + 1)),
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Municipal Corp' },
      referenceNumber: 'TENDER-2026-88',
    });
    expect(tender.selectedId).toBe('20-tender-dossier');

    // 6. Hybrid supply + installation -> 09-supply-install
    const hybrid = selectQuoteTemplate({
      includedLines: [
        makeLine(1),
        makeLine(2, { itemKind: 'service_offering', itemCode: 'SVC-INST', itemTitle: 'On-site Installation & Commissioning' }),
      ],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Metro Towers' },
    });
    expect(hybrid.selectedId).toBe('09-supply-install');

    // 7. Multi-site destinations -> 11-multiple-sites
    const multiSite = selectQuoteTemplate({
      includedLines: [
        makeLine(1, { siteName: 'Mumbai Plant' }),
        makeLine(2, { siteName: 'Pune Warehouse' }),
      ],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'MultiSite Group' },
    });
    expect(multiSite.selectedId).toBe('11-multiple-sites');

    // 8. Cross-border international quote -> 18-international-offer
    const intl = selectQuoteTemplate({
      includedLines: [makeLine(1, { currency: 'USD' })],
      excludedLines: [],
      totals: { ...baseTotals, currency: 'USD', taxConfirmed: true },
      seller: { legalName: 'Export Co', country: 'India' },
      buyer: { legalName: 'Global Buyer LLC', country: 'United States' },
      incoterms: 'CIF',
    });
    expect(intl.selectedId).toBe('18-international-offer');

    // 9. Equipment rental with deposit -> 15-rental-schedule
    const rental = selectQuoteTemplate({
      includedLines: [makeLine(1, { billingBasis: 'per_day_rental', rentalStartDate: '2026-12-25', securityDeposit: '5000' })],
      excludedLines: [],
      totals: { ...baseTotals, refundableDepositTotal: '5000' },
      buyer: { legalName: 'Event Co' },
    });
    expect(rental.selectedId).toBe('15-rental-schedule');

    // 10. Recurring SaaS / retainer -> 07-recurring-plans
    const recurring = selectQuoteTemplate({
      includedLines: [makeLine(1, { itemKind: 'service_offering', itemTitle: 'Enterprise Workspace Plan', billingBasis: 'per_seat_monthly' })],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Tech Corp' },
    });
    expect(recurring.selectedId).toBe('07-recurring-plans');

    // 11. AMC maintenance coverage -> 08-maintenance-coverage
    const amc = selectQuoteTemplate({
      includedLines: [makeLine(1, { itemKind: 'service_offering', itemTitle: 'Annual Maintenance Contract (AMC)', billingBasis: 'per_visit' })],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Facility Care' },
    });
    expect(amc.selectedId).toBe('08-maintenance-coverage');

    // 12. Hourly Time & Materials -> 14-time-materials
    const tm = selectQuoteTemplate({
      includedLines: [makeLine(1, { itemKind: 'service_offering', itemTitle: 'Senior Engineering Advisory', billingBasis: 'per_hour' })],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Consulting Client' },
    });
    expect(tm.selectedId).toBe('14-time-materials');

    // 13. Creative Studio Proposal -> 19-studio-proposal
    const studio = selectQuoteTemplate({
      includedLines: [
        makeLine(1, { itemKind: 'service_offering', itemCode: null, itemTitle: 'Brand Identity & UI/UX Design', billingBasis: 'fixed' }),
      ],
      excludedLines: [],
      totals: baseTotals,
      buyer: { legalName: 'Launch Brand' },
    });
    expect(studio.selectedId).toBe('19-studio-proposal');

    // 14. Staged dispatch plan (separate Ship-To + chargeable shipping) -> 16-dispatch-plan
    const dispatch = selectQuoteTemplate({
      includedLines: [makeLine(1)],
      excludedLines: [],
      totals: { ...baseTotals, freightMode: 'chargeable', freightAmount: '1500' },
      buyer: { legalName: 'Buyer HQ', address: '10 Corporate Road, Mumbai' },
      shipTo: { legalName: 'Buyer Depot', address: 'Plot 88, Bhiwandi Logistics Park' },
    });
    expect(dispatch.selectedId).toBe('16-dispatch-plan');

    // 15. RFQ compliance (from RFQ with 5 lines) -> 10-rfq-compliance
    const rfq = selectQuoteTemplate(
      {
        includedLines: [1, 2, 3, 4, 5].map((i) => makeLine(i)),
        excludedLines: [],
        totals: baseTotals,
        buyer: { legalName: 'Procurement Corp' },
      },
      { fromRfq: true },
    );
    expect(rfq.selectedId).toBe('10-rfq-compliance');
  });
});
