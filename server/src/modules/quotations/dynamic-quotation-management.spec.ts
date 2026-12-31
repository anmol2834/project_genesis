import { describe, expect, it, vi } from 'vitest';
import { parseCommercialMessage } from '../conversations/domain/commercial-source-parser.js';
import { parseScopedCaseCommand, type ReviewLike } from '../conversations/domain/multi-case-router.js';
import {
  computeCommercialTotals,
  resolveIndianGstState,
  resolveTaxSupplyType,
} from '../pricing/dto/pricing.contracts.js';
import {
  getCatalogPresetById,
  renderWorkspaceQuoteTemplateHtml,
} from './templates/custom-template-schema.js';
import type { QuoteDocument } from './templates/quote-document.model.js';
import { QuotationsService } from './services/quotations.service.js';

describe('Dynamic Quotation Management System — regressions & core guarantees', () => {
  it('reproduces user screenshot double-pasted Markdown table: extracts 15 unique lines (not 28), exact per-line discounts, and full untruncated S.G. Highway billing details', () => {
    const prompt =
      'Create a professional quotation for the following 15 products. Retrieve the exact products from your database using their SKUs, apply the specified quantities and individual discounts, and calculate the totals. ' +
      '**Billing Details** - Customer Name: Apex Commercial Infrastructure Pvt. Ltd. - Contact Person: Rahul Mehta - Billing Address: 402, Westgate Business Bay, S.G. Highway, Ahmedabad, Gujarat, India, 380015 - GSTIN: 24AABCA1234F1Z5 - State: Gujarat - State Code: 24 ' +
      'Use the following product quantities and discounts: | No. | Product SKU | Quantity | Discount | |---|---|---|---| ' +
      '| 1 | DAHD0081 | 8 | 12% | | 2 | DSDR0112 | 20 | 8% | | 3 | DSDR0129 | 12 | 10% | | 4 | DSDR0127 | 15 | 15% | ' +
      '| 5 | DAHD0061 | 10 | 7% | | 6 | DSDR0097 | 25 | 5% | | 7 | DAHD0011 | 30 | 12% | | 8 | DAHD0043 | 3 | 18% | ' +
      '| 9 | DAHD0062 | 20 | 10% | | 10 | DAHD0063 | 15 | 14% | | 11 | DSDR0049 | 30 | 6% | | 12 | DSDR0045 | 40 | 8% | ' +
      '| 13 | DSDR0140 | 25 | 5% | | 1Create a professional quotation for the following 15 products. Retrieve the exact products from your database using their SKUs, apply the specified quantities and individual discounts, and calculate the totals. ' +
      '**Billing Details** - Customer Name: Apex Commercial Infrastructure Pvt. Ltd. - Contact Person: Rahul Mehta - Billing Address: 402, Westgate Business Bay, S.G. Highway, Ahmedabad, Gujarat, India, 380015 - GSTIN: 24AABCA1234F1Z5 - State: Gujarat - State Code: 24 ' +
      'Use the following product quantities and discounts: | No. | Product SKU | Quantity | Discount | | --- | ----------- | -------: | -------: | ' +
      '| 1 | DAHD0081 | 8 | 12% | | 2 | DSDR0112 | 20 | 8% | | 3 | DSDR0129 | 12 | 10% | | 4 | DSDR0127 | 15 | 15% | ' +
      '| 5 | DAHD0061 | 10 | 7% | | 6 | DSDR0097 | 25 | 5% | | 7 | DAHD0011 | 30 | 12% | | 8 | DAHD0043 | 3 | 18% | ' +
      '| 9 | DAHD0062 | 20 | 10% | | 10 | DAHD0063 | 15 | 14% | | 11 | DSDR0049 | 30 | 6% | | 12 | DSDR0045 | 40 | 8% | ' +
      '| 13 | DSDR0140 | 25 | 5% | | 14 | DSDR0147 | 10 | 12% | | 15 | DAHD0047 | 12 | 10% | ' +
      'Make the quotation professionally formatted and ready to share';

    const parsed = parseCommercialMessage(prompt);

    // 1) Exact 15 lines — NEVER 28!
    expect(parsed.lines).toHaveLength(15);
    expect(parsed.lines.map((l) => [l.sku, l.quantity, l.discountPct])).toEqual([
      ['DAHD0081', '8', 12],
      ['DSDR0112', '20', 8],
      ['DSDR0129', '12', 10],
      ['DSDR0127', '15', 15],
      ['DAHD0061', '10', 7],
      ['DSDR0097', '25', 5],
      ['DAHD0011', '30', 12],
      ['DAHD0043', '3', 18],
      ['DAHD0062', '20', 10],
      ['DAHD0063', '15', 14],
      ['DSDR0049', '30', 6],
      ['DSDR0045', '40', 8],
      ['DSDR0140', '25', 5],
      ['DSDR0147', '10', 12],
      ['DAHD0047', '12', 10],
    ]);

    // 2) No spurious global discount overriding per-line table discounts
    expect(parsed.facts.discountPct).toBeUndefined();

    // 3) Full, untruncated Billing Details (company name intact, contact clean, S.G. Highway intact!)
    expect(parsed.facts.buyerName).toBe('Apex Commercial Infrastructure Pvt. Ltd.');
    expect(parsed.facts.buyerContactName).toBe('Rahul Mehta');
    expect(parsed.facts.buyerAddress).toBe(
      '402, Westgate Business Bay, S.G. Highway, Ahmedabad, Gujarat, India, 380015',
    );
    expect(parsed.facts.buyerTaxId).toBe('24AABCA1234F1Z5');
    expect(parsed.facts.buyerState).toBe('Gujarat');
    expect(parsed.facts.buyerStateCode).toBe('24');
  });

  it('extracts independent Billing & Shipping sections and additional charges (packaging, installation)', () => {
    const prompt =
      'Create a quotation. **Billing Details** - Company Name: Horizon Infra Ltd. - Contact Person: Meera Patel - Phone: +91 9825011223 - Billing Address: 120 Corporate Park, Surat - City: Surat - State: Gujarat - State Code: 24 - Postal Code: 395007 - Country: India - GSTIN: 24AABCH1234F1Z1 ' +
      '**Shipping Details** - Company Name: Horizon Site Warehouse - Contact Person: Vikram Rao - Phone: +91 9820099887 - Shipping Address: Plot 44, MIDC Andheri, Mumbai - City: Mumbai - State: Maharashtra - State Code: 27 - Postal Code: 400093 - Country: India ' +
      '| SKU | Qty | Rate | Discount | Tax | HSN |\n' +
      '|---|---|---|---|---|---|\n' +
      '| DAHD0081 | 5 | 12000 | 10% | 18% | 85163300 |\n' +
      'Add packaging charges 2500 and installation charges 4000.';

    const parsed = parseCommercialMessage(prompt);
    expect(parsed.facts.buyerName).toBe('Horizon Infra Ltd.');
    expect(parsed.facts.buyerContactName).toBe('Meera Patel');
    expect(parsed.facts.buyerCity).toBe('Surat');
    expect(parsed.facts.buyerState).toBe('Gujarat');
    expect(parsed.facts.buyerStateCode).toBe('24');
    expect(parsed.facts.buyerPostalCode).toBe('395007');
    expect(parsed.facts.buyerShipToName).toBe('Horizon Site Warehouse');
    expect(parsed.facts.buyerShipToContactName).toBe('Vikram Rao');
    expect(parsed.facts.buyerShipToCity).toBe('Mumbai');
    expect(parsed.facts.buyerShipToState).toBe('Maharashtra');
    expect(parsed.facts.buyerShipToStateCode).toBe('27');
    expect(parsed.facts.additionalCharges).toHaveLength(2);
    expect(parsed.facts.additionalCharges?.[0]).toMatchObject({ category: 'packaging', amount: '2500' });
    expect(parsed.facts.additionalCharges?.[1]).toMatchObject({ category: 'installation', amount: '4000' });
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]).toMatchObject({
      sku: 'DAHD0081',
      quantity: '5',
      unitPriceOverride: '12000',
      discountPct: 10,
      taxRatePct: 18,
      hsnSacCode: '85163300',
    });
  });

  it('determines Indian GST CGST+SGST (intra-state), CGST+UTGST (UT), IGST (inter-state), and international export automatically', () => {
    expect(resolveIndianGstState({ gstin: '24AABCA1234F1Z5' })?.name).toBe('Gujarat');
    expect(
      resolveTaxSupplyType({ gstin: '24AABCD1111A1Z1' }, { gstin: '24AABCA1234F1Z5' }),
    ).toBe('intrastate');
    expect(
      resolveTaxSupplyType({ gstin: '24AABCD1111A1Z1' }, { gstin: '27AABCM1234F1Z5' }),
    ).toBe('interstate');
    expect(
      resolveTaxSupplyType({ state: 'Chandigarh' }, { stateCode: '04' }),
    ).toBe('ut');
    expect(
      resolveTaxSupplyType({ gstin: '24AABCD1111A1Z1', country: 'India' }, { country: 'United States' }),
    ).toBe('export');
  });

  it('computes per-line % + fixed discounts, order discount, additional charges with independent tax rates, and CGST/SGST vs IGST deterministically', () => {
    const intra = computeCommercialTotals(
      [
        { lineId: '1', quantity: '10', unitPrice: '1000', currency: 'INR', discountPct: '10' }, // gross 10000, disc 1000 -> net 9000
        { lineId: '2', quantity: '5', unitPrice: '2000', currency: 'INR', discountPct: '0', discountAmount: '500' }, // gross 10000, disc 500 -> net 9500
      ],
      {
        configured: true,
        taxLabel: 'GST (18%)',
        defaultRate: '0.18',
        taxInclusive: false,
        taxMode: 'gst',
        supplyType: 'intrastate',
      },
      null,
      { mode: 'fixed', value: '500' }, // order discount 500 -> net subtotal 18000
      [
        { id: 'c1', category: 'packaging', label: 'Packaging', amount: '1000', taxable: true, taxRatePct: 18 }, // tax 180
        { id: 'c2', category: 'handling', label: 'Handling', amount: '500', taxable: false }, // tax 0
      ],
    );

    expect(intra.grossSubtotal).toBe('20000.00');
    expect(intra.discountTotal).toBe('2000.00');
    expect(intra.subtotal).toBe('18000.00');
    expect(intra.additionalChargesTotal).toBe('1500.00');
    expect(intra.additionalChargesTaxTotal).toBe('180.00');
    // Product tax = 18000 * 18% = 3240; charge tax = 180; total tax = 3420
    expect(intra.taxAmount).toBe('3420.00');
    expect(intra.grandTotal).toBe('22920.00');
    expect(intra.taxComponents?.map((c) => [c.code, c.amount])).toEqual([
      ['CGST', '1710.00'],
      ['SGST', '1710.00'],
    ]);

    const inter = computeCommercialTotals(
      [{ lineId: '1', quantity: '10', unitPrice: '1000', currency: 'INR', discountPct: '0' }],
      {
        configured: true,
        taxLabel: 'GST (18%)',
        defaultRate: '0.18',
        taxInclusive: false,
        taxMode: 'gst',
        supplyType: 'interstate',
      },
    );
    expect(inter.taxComponents?.map((c) => [c.code, c.amount])).toEqual([['IGST', '1800.00']]);
    expect(inter.grandTotal).toBe('11800.00');
  });

  it('renders PDF HTML with break-inside: avoid on totals card, CGST/SGST breakdown, additional charges, bank details, and full address', () => {
    const preset = getCatalogPresetById('prod-001');
    expect(preset).toBeTruthy();
    const doc: QuoteDocument = {
      draftCode: 'QT/26-27/11/00367',
      versionNumber: 1,
      isPreview: false,
      createdAt: '2026-12-31T10:00:00.000Z',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      effectiveAudience: 'buyer',
      approvalStatus: 'not_required',
      snapshotDigest: 'abc123',
      templateId: 'prod-001',
      templateVersion: '1.0.0',
      seller: {
        legalName: 'Dolphy India Private Limited',
        address: 'Ahmedabad, Gujarat',
        taxId: '24AABCD1111A1Z1',
      },
      buyer: {
        legalName: 'Apex Commercial Infrastructure Pvt. Ltd.',
        contactName: 'Rahul Mehta',
        address: '402, Westgate Business Bay, S.G. Highway, Ahmedabad, Gujarat, India, 380015',
        state: 'Gujarat',
        stateCode: '24',
        taxId: '24AABCA1234F1Z5',
      },
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'DAHD0081',
          itemTitle: 'High Speed Hand Dryer',
          itemKind: 'product_variant',
          requirementText: 'DAHD0081',
          hsnSacCode: '85163300',
          requestedQuantity: '8',
          quotedQuantity: '8',
          unit: 'units',
          billingBasis: 'per_unit',
          unitPrice: '10000.00',
          currency: 'INR',
          discountPct: '12',
          lineGross: '80000.00',
          lineDiscount: '9600.00',
          lineSubtotal: '70400.00',
          stockStatus: 'verified_sufficient',
        },
      ],
      excludedLines: [],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '80000.00',
        discountTotal: '9600.00',
        subtotal: '70400.00',
        additionalCharges: [
          {
            id: 'c1',
            category: 'packaging',
            label: 'Packaging Charges',
            amount: '1000.00',
            taxable: true,
            taxRatePct: '18',
            taxAmount: '180.00',
            totalAmount: '1180.00',
          },
        ],
        additionalChargesTotal: '1000.00',
        additionalChargesTaxTotal: '180.00',
        taxConfirmed: true,
        taxInclusive: false,
        taxLabel: 'GST (18%)',
        taxRate: '0.18',
        taxAmount: '12852.00',
        taxBreakdown: [
          { code: 'CGST', label: 'CGST (9%)', ratePct: '9', amount: '6426.00' },
          { code: 'SGST', label: 'SGST (9%)', ratePct: '9', amount: '6426.00' },
        ],
        grandTotal: '84252.00',
        unconfirmedReasons: [],
      },
      terms: {
        paymentTerms: '100% advance',
        validityDays: 15,
      },
      bankDetails: {
        bankName: 'HDFC Bank',
        accountNumber: '50200012345678',
        ifscCode: 'HDFC0000123',
      },
    };

    const rendered = renderWorkspaceQuoteTemplateHtml(doc, {
      ...preset!.schema,
      sections: [
        ...preset!.schema.sections,
        { id: 'sec_bank_test', type: 'bank_details', title: 'Bank Details', visible: true },
      ],
    });

    expect(rendered.html).toContain('break-inside: avoid');
    expect(rendered.html).toContain('Apex Commercial Infrastructure Pvt. Ltd.');
    expect(rendered.html).toContain('S.G. Highway');
    expect(rendered.html).toContain('CGST (9%)');
    expect(rendered.html).toContain('SGST (9%)');
    expect(rendered.html).toContain('Packaging Charges');
    expect(rendered.html).toContain('85163300');
    expect(rendered.html).toContain('HDFC Bank');
    expect(rendered.html).toContain('HDFC0000123');
  });

  it('strictly blocks non-Admin modification of Admin-only quotation policy/company fields in patchReview', async () => {
    const svc = new QuotationsService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, undefined as never);
    vi.spyOn(svc, 'getReview').mockResolvedValue({
      id: '00000000-0000-0000-0000-000000000010',
      threadId: null,
      rfqJobId: null,
      buyerName: 'Apex',
      buyerScope: null,
      buyerDetails: {},
      sellerProfile: { legalName: 'Dolphy' },
      effectiveAudience: 'buyer',
      currency: 'INR',
      locale: 'en-IN',
      templateId: 'prod-001',
      templateVersion: '1.0.0',
      templateSelectionReason: null,
      templateSelectionMode: 'user_selected',
      sellerLogoAssetId: null,
      sellerLogoSkipped: false,
      status: 'READY_FOR_REVIEW',
      revision: 1,
      taxSettingsSnapshot: {},
      terms: { paymentTerms: '100% advance', validityDays: 15 },
      unresolvedDecisions: [],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '1000.00',
        discountTotal: '0.00',
        subtotal: '1000.00',
        taxConfirmed: false,
        taxInclusive: false,
        taxLabel: 'Tax unconfirmed',
        taxRate: null,
        taxAmount: null,
        grandTotal: null,
        unconfirmedReasons: [],
      },
      dependencyVersions: {},
      createdBy: '00000000-0000-0000-0000-000000000001',
      updatedBy: '00000000-0000-0000-0000-000000000001',
      cancelledAt: null,
      createdAt: '2026-12-31T10:00:00.000Z',
      updatedAt: '2026-12-31T10:00:00.000Z',
      lines: [],
      drafts: [],
    });

    await expect(
      svc.patchReview(
        '00000000-0000-0000-0000-000000000099',
        '00000000-0000-0000-0000-000000000001',
        'buyer',
        '00000000-0000-0000-0000-000000000010',
        {
          expectedRevision: 1,
          audience: 'buyer',
          terms: { paymentTerms: 'Net 90 days', validityDays: 90 },
        },
        false,
        { canManageAdminFields: false },
      ),
    ).rejects.toThrow(/Only Workspace Admins can modify company\/policy fields/);
  });

  it('parses Turn 2 multi-operation numbered edits (qty change, rate override "for this quote only", removal, 18% GST) without phantom "to" custom line', () => {
    const review: ReviewLike = {
      id: 'rev-1',
      revision: 1,
      buyerName: 'Apex Commercial Infrastructure Pvt. Ltd.',
      lines: [
        {
          id: 'l1',
          ordinal: 1,
          requirementText: 'DAHD0081',
          itemCode: 'DAHD0081',
          itemTitle: 'Stainless Steel Air blade Hand Dryer',
          quotedQuantity: '8',
          unit: 'units',
          unitPrice: '31800.00',
          currency: 'INR',
          discountPct: '12',
          excluded: false,
        },
        {
          id: 'l8',
          ordinal: 8,
          requirementText: 'DAHD0043',
          itemCode: 'DAHD0043',
          itemTitle: 'Industrial 304 Stainless Steel Jet Hand Dryer',
          quotedQuantity: '3',
          unit: 'units',
          unitPrice: '67290.00',
          currency: 'INR',
          discountPct: '18',
          excluded: false,
        },
        {
          id: 'l13',
          ordinal: 13,
          requirementText: 'DSDR0140',
          itemCode: 'DSDR0140',
          itemTitle: 'Black ABS Soap Dispenser 800ML',
          quotedQuantity: '25',
          unit: 'units',
          unitPrice: '2240.00',
          currency: 'INR',
          discountPct: '5',
          excluded: false,
        },
      ],
    };

    const prompt = [
      'Update this quotation:',
      '1. Change quantity of DAHD0081 from 8 to 12.',
      '2. Override unit price of DAHD0043 to ₹15,500 for this quote only.',
      '3. Remove DSDR0140 from the quotation.',
      '4. Apply 18% GST.',
      '5. Add handling charges of ₹2,000.',
    ].join('\n');

    const plan = parseScopedCaseCommand(prompt, review);
    expect(plan.kind).toBe('scoped_edit');
    expect(plan.quoteOnlyCustomLine).toBeNull();
    expect(plan.quantityEdits).toEqual([
      expect.objectContaining({ lineId: 'l1', mode: 'set', value: '12' }),
    ]);
    expect(plan.priceEdits).toEqual([
      expect.objectContaining({ lineId: 'l8', unitPrice: '15500' }),
    ]);
    expect(plan.removals).toEqual([
      expect.objectContaining({ lineId: 'l13' }),
    ]);
    expect(plan.taxOverride).toMatchObject({ enabled: true, ratePct: 18 });

    // Also verify real quote-only custom items still work cleanly!
    const customPlan = parseScopedCaseCommand('12 mounting kits, ₹450 each, sirf is quote mein', review);
    expect(customPlan.kind).toBe('scoped_edit');
    expect(customPlan.quoteOnlyCustomLine).toMatchObject({
      quantity: '12',
      title: 'mounting kits',
      unitPrice: '450',
      currency: 'INR',
    });
  });
});
