import { describe, expect, it, vi } from 'vitest';
import { HttpStatus } from '@nestjs/common';
import { ConversationsController } from './controllers/conversations.controller.js';
import { parseCommercialMessage } from './domain/commercial-source-parser.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import {
  ConversationWorkflowService,
  deriveQuoteGapModel,
} from './services/conversation-workflow.service.js';
import { inferOfferingRole } from '../knowledge/services/knowledge-capability.service.js';
import {
  analyzeRequestedDemand,
  resolveVariantForDemand,
  verifyCandidateRelevance,
} from '../knowledge/domain/relevance-verifier.js';
import { RfqParserService } from '../rfq/services/rfq-parser.service.js';
import { RequestParserService } from './services/request-parser.service.js';
import {
  parseMissingQuantityReply,
  parseScopedCaseCommand,
  resolveTargetCase,
  simulateLineQuantityChange,
  type ReviewLike,
} from './domain/multi-case-router.js';
import { buildRow, type ColumnDecision } from '../knowledge/domain/records.js';
import { targetFieldsFor } from '../knowledge/domain/field-schema.js';
import { computeWorkingFactExpiry, pruneExpiredMemoryState } from './services/working-context.service.js';
import type { ThreadCasePointer } from './dto/conversation.contracts.js';

describe('Conversational zero-picker quotation & strict verification regressions', () => {
  it('separates billing and delivery addresses for both Royal and Sunrise inputs', () => {
    const royalText =
      'Please prepare a quotation for Royal Infrastructure & Interiors Pvt. Ltd. They are based in Pune. Billing address is 302, Business Square, FC Road, Shivajinagar, Pune, Maharashtra 411005. Delivery address is Warehouse 7, MIDC Industrial Area, Bhosari, Pune, Maharashtra 411026. They need 10 hand dryers, 15 automatic soap dispensers, 12 sensor faucets, 20 SS waste bins, 8 wall hung wash basins, 15 basin faucets, 10 paper towel dispensers, 12 hand dryer mounting kits, 6 stainless steel soap dispensers and 5 commercial hand dryers. Please apply a 17% discount on all products';

    const royal = parseCommercialMessage(royalText);
    expect(royal.facts.buyerName).toBe('Royal Infrastructure & Interiors Pvt. Ltd.');
    expect(royal.facts.buyerAddress).toContain('411005');
    expect(royal.facts.buyerShipToAddress).toContain('411026');
    expect(royal.facts.discountPct).toBe(17);

    const sunriseText =
      'Hi, I need a quotation for Sunrise Hospitality in Bengaluru. They need 10 hand dryers, 15 automatic soap dispensers and 8 sensor faucets. Their billing address is 24 MG Road, Bengaluru, Karnataka 560001 and delivery will be at Plot 18, Whitefield Main Road, Bengaluru, Karnataka 560066. Please give 10% discount.';

    const sunrise = parseCommercialMessage(sunriseText);
    expect(sunrise.facts.buyerName).toBe('Sunrise Hospitality');
    expect(sunrise.facts.buyerAddress).toContain('560001');
    expect(sunrise.facts.buyerShipToAddress).toContain('560066');
    expect(sunrise.facts.discountPct).toBe(10);
  });

  it('parses Royal (10 lines = 113 units), Sunrise (3 lines = 33 units), 5-of-10 partial, and mixed SKU+named union accurately', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);

    const royalParsed = await parser.parseTurn(
      'Please prepare a quotation for Royal Infrastructure & Interiors Pvt. Ltd. They are based in Pune. Billing address is 302, Business Square, FC Road, Shivajinagar, Pune, Maharashtra 411005. Delivery address is Warehouse 7, MIDC Industrial Area, Bhosari, Pune, Maharashtra 411026. They need 10 hand dryers, 15 automatic soap dispensers, 12 sensor faucets, 20 SS waste bins, 8 wall hung wash basins, 15 basin faucets, 10 paper towel dispensers, 12 hand dryer mounting kits, 6 stainless steel soap dispensers and 5 commercial hand dryers. Please apply a 17% discount on all products',
      [],
      {},
    );
    expect(royalParsed.task).toBe('start_or_resume_quote');
    expect(royalParsed.requirements).toHaveLength(10);
    expect(royalParsed.requirements.map((r) => r.quantity)).toEqual([
      '10', '15', '12', '20', '8', '15', '10', '12', '6', '5',
    ]);
    expect(royalParsed.requirements.reduce((sum, r) => sum + Number(r.quantity ?? 0), 0)).toBe(113);
    expect(royalParsed.requirements[9]?.normalizedQuery?.toLowerCase()).toBe('commercial hand dryers');
    expect(royalParsed.requirements[0]?.commercialFacts?.discountPct).toBe(17);

    const sunriseParsed = await parser.parseTurn(
      'Hi, I need a quotation for Sunrise Hospitality in Bengaluru. They need 10 hand dryers, 15 automatic soap dispensers and 8 sensor faucets. Their billing address is 24 MG Road, Bengaluru, Karnataka 560001 and delivery will be at Plot 18, Whitefield Main Road, Bengaluru, Karnataka 560066. Please give 10% discount.',
      [],
      {},
    );
    expect(sunriseParsed.task).toBe('start_or_resume_quote');
    expect(sunriseParsed.requirements.every((r) => r.intent === 'quote_workflow')).toBe(true);
    expect(sunriseParsed.requirements).toHaveLength(3);
    expect(sunriseParsed.requirements.map((r) => r.quantity)).toEqual(['10', '15', '8']);
    expect(sunriseParsed.requirements.map((r) => r.normalizedQuery?.toLowerCase())).toEqual([
      'hand dryers',
      'automatic soap dispensers',
      'sensor faucets',
    ]);

    const partialParsed = await parser.parseTurn(
      'Please prepare a quotation for Royal Infrastructure & Interiors Pvt. Ltd. They need 10 hand dryers, 15 automatic soap dispensers, 12 sensor faucets, 20 SS waste bins, 8 wall hung wash basins, basin faucets, paper towel dispensers, hand dryer mounting kits, stainless steel soap dispensers and commercial hand dryers.',
      [],
      {},
    );
    expect(partialParsed.requirements).toHaveLength(10);
    expect(partialParsed.requirements.map((r) => r.quantity)).toEqual([
      '10', '15', '12', '20', '8', null, null, null, null, null,
    ]);

    const mixedParsed = await parser.parseTurn(
      'Create a quotation for DAHD0067 10 qty and 15 automatic soap dispensers for Sunrise Hospitality',
      [],
      {},
    );
    expect(mixedParsed.requirements).toHaveLength(2);
    expect(mixedParsed.requirements[0]?.entityRefs[0]?.raw).toBe('DAHD0067');
    expect(mixedParsed.requirements[0]?.quantity).toBe('10');
    expect(mixedParsed.requirements[1]?.normalizedQuery?.toLowerCase()).toContain('automatic soap dispensers');
    expect(mixedParsed.requirements[1]?.quantity).toBe('15');
  });

  it('never marks a zero-reference price_lookup as verified', async () => {
    const verifier = new ClaimVerifierService({} as never, {} as never);
    const result = await verifier.executeRequirement(
      {
        workspaceId: 'ws-1',
        actorId: 'u-1',
        effectiveAudience: 'buyer',
        capabilities: ['knowledge.read'],
        currentTime: new Date().toISOString(),
        channel: 'workspace_chat',
      },
      {
        id: 'r1',
        originalSpans: [{ start: 0, end: 12, text: 'price please' }],
        intent: 'price_lookup',
        queryMode: 'exact',
        rawText: 'price please',
        normalizedQuery: 'price',
        entityRefs: [],
        requestedFields: ['price'],
        hardPredicates: [],
        preferences: [],
        alternatives: [],
        exclusions: [],
        dependencies: [],
        quantity: null,
        unit: null,
        ambiguousReference: null,
      },
      async () => undefined,
    );
    expect(result.status).toBe('unverified');
    expect(result.gaps.length).toBeGreaterThan(0);
    expect(result.clarification).toBeTruthy();
  });

  it('detects plural Spare Parts and Raw Material roles accurately', () => {
    expect(inferOfferingRole('product_variant', 'Spare Parts - White Body For DEHS0003')).toBe('spare_part');
    expect(inferOfferingRole('product_variant', 'Raw Material - BINDING WIRE WHITE')).toBe('component');
    expect(inferOfferingRole('product_variant', 'Automatic Hand Dryer 1200W')).toBe('complete_equipment');
  });

  it('allows private draft generation without phone number', () => {
    const gap = deriveQuoteGapModel({
      revision: 1,
      buyerName: 'Sunrise Hospitality',
      buyerDetails: { address: '24 MG Road, Bengaluru 560001' },
      lines: [
        {
          id: 'l1',
          ordinal: 1,
          entityId: '00000000-0000-4000-8000-000000000001',
          itemCode: 'DAHD0067',
          itemTitle: 'Hand Dryer White 1200W',
          quotedQuantity: '10',
          unit: 'pcs',
          excluded: false,
        },
      ],
      unresolvedDecisions: [],
    });
    expect(gap.missingBuyerFields).toEqual([]);
    expect(gap.canGenerate).toBe(true);
  });

  it('rejects retired manual picker & quantity mutations with HTTP 410 and zero DB writes', async () => {
    const mockDb = { withTenant: vi.fn() };
    const wf = new ConversationWorkflowService(
      mockDb as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      wf.startQuoteFromSelection(
        'ws-1',
        { userId: 'u-1', capabilities: ['quotes.review'] },
        '00000000-0000-4000-8000-000000000010',
        {
          idempotencyKey: 'idem-retired-1',
          audience: 'buyer',
          items: [{ entityId: '00000000-0000-4000-8000-000000000001' }],
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.GONE });

    await expect(
      wf.commitAction(
        'ws-1',
        { userId: 'u-1', capabilities: ['quotes.review'] },
        '00000000-0000-4000-8000-000000000010',
        '00000000-0000-4000-8000-000000000020',
        {
          idempotencyKey: 'idem-retired-2',
          expectedRevision: 1,
          audience: 'buyer',
          decision: 'submit_quantities',
          lineQuantities: [],
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.GONE });

    await expect(
      wf.commitAction(
        'ws-1',
        { userId: 'u-1', capabilities: ['quotes.review'] },
        '00000000-0000-4000-8000-000000000010',
        '00000000-0000-4000-8000-000000000020',
        {
          idempotencyKey: 'idem-retired-3',
          expectedRevision: 1,
          audience: 'buyer',
          decision: 'restore_legacy_selection',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.GONE });

    expect(mockDb.withTenant).not.toHaveBeenCalled();

    // Verify controller route handler directly throws HTTP 410 workflow_retired
    const controller = new ConversationsController({} as never, wf);
    try {
      controller.startQuoteFromSelection();
      throw new Error('Expected startQuoteFromSelection to throw 410');
    } catch (err: unknown) {
      const httpErr = err as { getStatus?: () => number; getResponse?: () => { error?: { code?: string }; code?: string } };
      expect(httpErr.getStatus?.()).toBe(HttpStatus.GONE);
      const body = httpErr.getResponse?.();
      expect(body?.error?.code ?? body?.code).toBe('workflow_retired');
    }
  });

  it('rejects unrelated items, spare parts, raw materials, 3-in-1 panels, closets, concealed bodies, and unverified mounting clips', () => {
    const handDryerDemand = analyzeRequestedDemand('hand dryers');
    const autoSoapDemand = analyzeRequestedDemand('automatic soap dispensers');
    const sensorFaucetDemand = analyzeRequestedDemand('sensor faucets');
    const washBasinDemand = analyzeRequestedDemand('wall hung wash basins');
    const paperTowelDemand = analyzeRequestedDemand('paper towel dispensers');
    const mountingKitDemand = analyzeRequestedDemand('hand dryer mounting kits');
    const commercialDryerDemand = analyzeRequestedDemand('commercial hand dryers');

    const distractors = [
      { entityId: 'e1', entityKind: 'product_variant', code: 'DLTY0047', title: 'Meal Delivery Cart', facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }] },
      { entityId: 'e2', entityKind: 'product_variant', code: 'DLTY0074', title: 'Service Cart Black', facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }] },
      { entityId: 'e3', entityKind: 'product_variant', code: 'DMBR0004Y2500143', title: 'DMBR0004Y2500143', facts: [{ fieldKey: 'item_type', valueText: 'Spare Parts' }] },
      { entityId: 'e4', entityKind: 'product_variant', code: 'DCGP0024', title: 'Wireless Earbuds White', facts: [{ fieldKey: 'item_type', valueText: 'Spare Parts' }] },
      { entityId: 'e5', entityKind: 'product_variant', code: 'DEHS3-BODY', title: 'White Body For DEHS0003', facts: [{ fieldKey: 'item_type', valueText: 'Spare Parts' }] },
      { entityId: 'e6', entityKind: 'product_variant', code: 'WIRE-BND-WHITE', title: 'BINDING WIRE WHITE', facts: [{ fieldKey: 'item_type', valueText: 'Raw Material' }] },
      { entityId: 'e7', entityKind: 'product_variant', code: 'DWCB0012', title: 'Recessed Washroom Panel 3 in 1 (High Speed Hand Dryer + Paper Dispenser + Waste Bin)', facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }] },
      { entityId: 'e8', entityKind: 'product_variant', code: 'MIG-001', title: 'Discount', facts: [] },
    ];

    for (const d of distractors) {
      expect(verifyCandidateRelevance(handDryerDemand, d).accepted).toBe(false);
      expect(verifyCandidateRelevance(autoSoapDemand, d).accepted).toBe(false);
      expect(verifyCandidateRelevance(sensorFaucetDemand, d).accepted).toBe(false);
    }

    // Manual soap dispenser must NOT match "automatic soap dispensers"
    expect(
      verifyCandidateRelevance(autoSoapDemand, {
        entityId: 'e9',
        entityKind: 'product_variant',
        code: 'DSDR0159',
        title: 'Hotel Wall Mount Soap Dispenser 360ML (White)',
        facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      }).accepted,
    ).toBe(false);

    // Real verified items pass cleanly
    const validDryer = {
      entityId: 'v1',
      entityKind: 'product_variant',
      code: 'DAHD0067',
      title: 'Hand Dryer White 1200W',
      facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      observations: [{ kind: 'price', amount: '3700', valueState: 'value' }],
    };
    const validAutoSoap = {
      entityId: 'v2',
      entityKind: 'product_variant',
      code: 'DSDR0054',
      title: 'New Automatic Soap Dispenser 1000ML',
      facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      observations: [{ kind: 'price', amount: '4990', valueState: 'value' }],
    };
    const validSensorFaucet = {
      entityId: 'v3',
      entityKind: 'product_variant',
      code: 'DAST0015',
      title: 'Automatic Sensor Faucet Chrome',
      facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      observations: [{ kind: 'price', amount: '12790', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(handDryerDemand, validDryer).accepted).toBe(true);
    expect(verifyCandidateRelevance(autoSoapDemand, validAutoSoap).accepted).toBe(true);
    expect(verifyCandidateRelevance(sensorFaucetDemand, validSensorFaucet).accepted).toBe(true);

    // Concealed body rejected for faucets; water closet rejected for wash basins; toilet paper rejected for paper towel
    expect(
      verifyCandidateRelevance(sensorFaucetDemand, {
        entityId: 'e10',
        entityKind: 'product_variant',
        code: 'DAST-CB01',
        title: 'Concealed Body For Sensor Faucet',
      }).accepted,
    ).toBe(false);
    expect(
      verifyCandidateRelevance(washBasinDemand, {
        entityId: 'e11',
        entityKind: 'product_variant',
        code: 'DWC001',
        title: 'Wall Hung Water Closet White',
      }).accepted,
    ).toBe(false);
    expect(
      verifyCandidateRelevance(paperTowelDemand, {
        entityId: 'e12',
        entityKind: 'product_variant',
        code: 'DTP001',
        title: 'SS Toilet Paper Roll Dispenser',
      }).accepted,
    ).toBe(false);

    // Model-specific mounting clip triggers compatibility clarification rather than silent match
    const clipVerdict = verifyCandidateRelevance(mountingKitDemand, {
      entityId: 'e13',
      entityKind: 'product_variant',
      code: 'DAHD62-DWCB-CLIP',
      title: 'Mounting Clip for DWCB Series',
    });
    expect(clipVerdict.accepted).toBe(false);
    if (!clipVerdict.accepted) expect(clipVerdict.needsCompatibilityClarification).toBe(true);

    // Non-commercial dryer rejected for "commercial hand dryers"
    expect(verifyCandidateRelevance(commercialDryerDemand, validDryer).accepted).toBe(false);
    expect(
      verifyCandidateRelevance(commercialDryerDemand, {
        entityId: 'v4',
        entityKind: 'product_variant',
        code: 'DAHD0034',
        title: 'Automatic Industrial Jet Hand Dryer Silver 1800W',
        facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      }).accepted,
    ).toBe(true);

    // Variant resolution resolves deterministically without pickers
    const resolved = resolveVariantForDemand({
      demand: handDryerDemand,
      verifiedCandidates: [validDryer],
    });
    expect(resolved.status).toBe('resolved');
  });

  it('flags coordinated shared quantities in RFQ parser without multiplying qty onto both lines', async () => {
    const rfqParser = new RfqParserService();
    const csv = Buffer.from(
      'Item,Description,Qty\n1,"hand dryers and sensor faucets",12\n2,"12 hand dryers and sensor faucets",12\n',
      'utf8',
    );
    const parsed = await rfqParser.parseAttachment('shared.csv', 'csv', csv);
    expect(parsed.lines).toHaveLength(4);
    expect(parsed.lines[0].extractedDescription.toLowerCase()).toBe('hand dryers');
    expect(parsed.lines[1].extractedDescription.toLowerCase()).toBe('sensor faucets');
    expect(parsed.lines[0].quantity).toBeNull();
    expect(parsed.lines[1].quantity).toBeNull();
    expect(parsed.lines[0].conditions.needsAllocation).toBe(true);
    expect(parsed.lines[0].conditions.sharedRowQuantity).toBe('12');
    expect(parsed.lines[2].conditions.needsAllocation).toBe(true);
    expect(parsed.lines[3].conditions.needsAllocation).toBe(true);
  });

  it('executes Sunrise exact math (₹2,14,170 / ₹21,417 / ₹1,92,753), scoped edit (+₹46,044), and read-only hypothetical simulation', () => {
    const sunriseReview: ReviewLike = {
      id: 'rev-sunrise',
      revision: 1,
      buyerName: 'Sunrise Hospitality',
      buyerDetails: {
        address: '24 MG Road, Bengaluru, Karnataka 560001',
        shipToAddress: 'Plot 18, Whitefield Main Road, Bengaluru, Karnataka 560066',
      },
      lines: [
        {
          id: 'l-hd',
          ordinal: 1,
          requirementText: 'hand dryers',
          itemCode: 'DAHD0067',
          itemTitle: 'Hand Dryer White 1200W',
          quotedQuantity: '10',
          unit: 'pcs',
          unitPrice: '3700',
          currency: 'INR',
          discountPct: 10,
          excluded: false,
        },
        {
          id: 'l-soap',
          ordinal: 2,
          requirementText: 'automatic soap dispensers',
          itemCode: 'DSDR0054',
          itemTitle: 'New Automatic Soap Dispenser 1000ML',
          quotedQuantity: '15',
          unit: 'pcs',
          unitPrice: '4990',
          currency: 'INR',
          discountPct: 10,
          excluded: false,
        },
        {
          id: 'l-faucet',
          ordinal: 3,
          requirementText: 'sensor faucets',
          itemCode: 'DAST0015',
          itemTitle: 'Automatic Sensor Faucet Chrome',
          quotedQuantity: '8',
          unit: 'pcs',
          unitPrice: '12790',
          currency: 'INR',
          discountPct: 10,
          excluded: false,
        },
      ],
      totals: {
        currency: 'INR',
        subtotal: '214170.00',
        discountTotal: '21417.00',
        grandTotal: '192753.00',
        taxConfirmed: false,
      },
    };

    // Initial baseline math check via pure simulator with unchanged qty 8
    const baseSim = simulateLineQuantityChange(sunriseReview, 'l-faucet', '8')!;
    expect(baseSim.currentSubtotal).toBe('214170.00');
    expect(baseSim.currentDiscount).toBe('21417.00');
    expect(baseSim.currentNet).toBe('192753.00');

    // Scoped NL edit: "Sirf sensor faucets 12 kar do, baaki same."
    const editPlan = parseScopedCaseCommand('Sirf sensor faucets 12 kar do, baaki same.', sunriseReview);
    expect(editPlan.kind).toBe('scoped_edit');
    expect(editPlan.quantityEdits).toHaveLength(1);
    expect(editPlan.quantityEdits[0]).toMatchObject({
      lineId: 'l-faucet',
      ordinal: 3,
      mode: 'set',
      value: '12',
    });

    // Exact new totals after setting sensor faucets to 12 -> +₹46,044.00 net delta
    const editedSim = simulateLineQuantityChange(sunriseReview, 'l-faucet', '12')!;
    expect(editedSim.simulatedSubtotal).toBe('265330.00');
    expect(editedSim.simulatedDiscount).toBe('26533.00');
    expect(editedSim.simulatedNet).toBe('238797.00');
    expect(editedSim.netDelta).toBe('46044.00');

    // Hypothetical read-only query after edit ("Agar 15 karun toh?") -> targets lastEditedLineId without mutating draft
    const reviewAt12: ReviewLike = {
      ...sunriseReview,
      revision: 2,
      lines: sunriseReview.lines.map((l) => (l.id === 'l-faucet' ? { ...l, quotedQuantity: '12' } : l)),
    };
    const hypoPlan = parseScopedCaseCommand('Agar 15 karun toh?', reviewAt12, 'l-faucet');
    expect(hypoPlan.kind).toBe('hypothetical_simulate');
    expect(hypoPlan.hypotheticalLineId).toBe('l-faucet');
    expect(hypoPlan.hypotheticalQty).toBe('15');
    const hypoCalc = simulateLineQuantityChange(reviewAt12, 'l-faucet', '15')!;
    expect(hypoCalc.simulatedSubtotal).toBe('303700.00');
    expect(hypoCalc.simulatedDiscount).toBe('30370.00');
    expect(hypoCalc.simulatedNet).toBe('273330.00');
    expect(reviewAt12.lines[2].quotedQuantity).toBe('12'); // unchanged!
  });

  it('handles 5-of-10 missing quantities (ordered list, named partial + baaki N each) and multi-case interrupt/resume/undo/24h expiry', () => {
    const t0 = new Date('2026-12-20T10:00:00.000Z');
    const tPlus10m = new Date('2026-12-20T10:10:00.000Z');
    const tBefore24h = new Date('2026-12-21T09:59:59.000Z');
    const tExact24h = new Date('2026-12-21T10:00:00.000Z');

    const royalMissingLines = [
      { id: 'r6', ordinal: 6, requirementText: 'basin faucets', itemCode: 'DF06', itemTitle: 'Basin Faucet', quotedQuantity: null, unit: 'pcs', unitPrice: '2200', currency: 'INR', discountPct: 17, excluded: false },
      { id: 'r7', ordinal: 7, requirementText: 'paper towel dispensers', itemCode: 'DP07', itemTitle: 'Paper Towel Dispenser', quotedQuantity: null, unit: 'pcs', unitPrice: '3100', currency: 'INR', discountPct: 17, excluded: false },
      { id: 'r8', ordinal: 8, requirementText: 'hand dryer mounting kits', itemCode: 'DK08', itemTitle: 'Hand Dryer Mounting Kit', quotedQuantity: null, unit: 'pcs', unitPrice: '450', currency: 'INR', discountPct: 17, excluded: false },
      { id: 'r9', ordinal: 9, requirementText: 'stainless steel soap dispensers', itemCode: 'DS09', itemTitle: 'Stainless Steel Soap Dispenser', quotedQuantity: null, unit: 'pcs', unitPrice: '2800', currency: 'INR', discountPct: 17, excluded: false },
      { id: 'r10', ordinal: 10, requirementText: 'commercial hand dryers', itemCode: 'DC10', itemTitle: 'Commercial Jet Hand Dryer', quotedQuantity: null, unit: 'pcs', unitPrice: '18500', currency: 'INR', discountPct: 17, excluded: false },
    ];

    // Path A: ordered bare numeric list "15, 10, 12, 6, 5"
    const ordered = parseMissingQuantityReply('15, 10, 12, 6, 5', royalMissingLines);
    expect(ordered.kind).toBe('ordered_list');
    expect(ordered.updates.map((u) => [u.lineId, u.quantity])).toEqual([
      ['r6', '15'],
      ['r7', '10'],
      ['r8', '12'],
      ['r9', '6'],
      ['r10', '5'],
    ]);

    // Path B: named partial reply + resume preamble ("Royal wali continue karo. Kits 12 aur paper towel dispensers 10.")
    const partial = parseMissingQuantityReply(
      'Royal wali continue karo. Kits 12 aur paper towel dispensers 10.',
      royalMissingLines,
    );
    expect(partial.kind).toBe('named_partial');
    expect(partial.updates.map((u) => [u.lineId, u.quantity])).toEqual([
      ['r8', '12'],
      ['r7', '10'],
    ]);

    // Remaining 3 lines filled via "baaki 5 each" (never overwrites already-known lines!)
    const remaining3 = royalMissingLines.filter((l) => l.id !== 'r8' && l.id !== 'r7');
    const restBulk = parseMissingQuantityReply('baaki 5 each', remaining3);
    expect(restBulk.kind).toBe('remaining_bulk');
    expect(restBulk.updates.map((u) => [u.lineId, u.quantity])).toEqual([
      ['r6', '5'],
      ['r9', '5'],
      ['r10', '5'],
    ]);

    // Multi-case routing across Royal (Pune) and Sunrise (Bengaluru)
    const cases: ThreadCasePointer[] = [
      {
        caseId: 'case-royal',
        workflowId: 'wf-royal',
        reviewId: 'rev-royal',
        buyerName: 'Royal Infrastructure & Interiors Pvt. Ltd.',
        buyerCity: 'Pune',
        billingAddress: '302, Business Square, Pune 411005',
        deliveryAddress: 'Warehouse 7, Bhosari, Pune 411026',
        label: 'Royal Infrastructure & Interiors Pvt. Ltd. (Pune)',
        status: 'awaiting_input',
        openedAt: t0.toISOString(),
        expiresAt: computeWorkingFactExpiry(t0).toISOString(),
      },
      {
        caseId: 'case-sunrise',
        workflowId: 'wf-sunrise',
        reviewId: 'rev-sunrise',
        buyerName: 'Sunrise Hospitality',
        buyerCity: 'Bengaluru',
        billingAddress: '24 MG Road, Bengaluru 560001',
        deliveryAddress: 'Plot 18, Whitefield, Bengaluru 560066',
        label: 'Sunrise Hospitality (Bengaluru)',
        status: 'draft_created',
        openedAt: tPlus10m.toISOString(),
        expiresAt: computeWorkingFactExpiry(tPlus10m).toISOString(),
      },
    ];

    expect(resolveTargetCase('Royal mein kya baaki hai?', cases, 'case-sunrise', tBefore24h)).toMatchObject({
      matchKind: 'explicit_live',
      casePointer: expect.objectContaining({ caseId: 'case-royal' }),
    });
    expect(resolveTargetCase('Pune wali continue karo', cases, 'case-sunrise', tBefore24h)).toMatchObject({
      matchKind: 'explicit_live',
      casePointer: expect.objectContaining({ caseId: 'case-royal' }),
    });
    expect(resolveTargetCase('Sunrise ka net kitna tha?', cases, 'case-royal', tBefore24h)).toMatchObject({
      matchKind: 'explicit_live',
      casePointer: expect.objectContaining({ caseId: 'case-sunrise' }),
    });

    // Compound Royal edit: remove waste bins AND patch ONLY delivery address to Warehouse 9
    const royalFullReview: ReviewLike = {
      id: 'rev-royal',
      revision: 3,
      buyerName: 'Royal Infrastructure & Interiors Pvt. Ltd.',
      lines: [
        { id: 'r4', ordinal: 4, requirementText: 'SS waste bins', itemCode: 'DWB04', itemTitle: 'SS Waste Bin 20L', quotedQuantity: '20', unit: 'pcs', unitPrice: '1900', currency: 'INR', discountPct: 17, excluded: false },
        ...royalMissingLines.map((l) => ({ ...l, quotedQuantity: '10' })),
      ],
    };
    const compound = parseScopedCaseCommand(
      'Royal se waste bins hatao aur delivery address Warehouse 9 kar do',
      royalFullReview,
    );
    expect(compound.kind).toBe('scoped_edit');
    expect(compound.removals.map((r) => r.lineId)).toEqual(['r4']);
    expect(compound.deliveryAddress).toBe('Warehouse 9');
    expect(compound.billingAddress).toBeNull();

    // Undo command & quote-only custom item command
    expect(parseScopedCaseCommand('Royal ka last change undo karo', royalFullReview).kind).toBe('undo_last_change');
    const quoteOnly = parseScopedCaseCommand(
      '12 mounting kits, ₹450 each, for model X, sirf is quote mein',
      royalFullReview,
    );
    expect(quoteOnly.kind).toBe('scoped_edit');
    expect(quoteOnly.quoteOnlyCustomLine).toMatchObject({
      title: 'mounting kits',
      quantity: '12',
      unitPrice: '450',
      currency: 'INR',
      note: 'for model X',
    });

    // Exact 24:00:00 UTC boundary: Royal expires at 10:00:00Z while Sunrise (opened 10:10Z) stays LIVE!
    const { pruned } = pruneExpiredMemoryState({ cases, focusedCaseId: 'case-royal' }, tExact24h);
    expect(pruned.cases?.find((c) => c.caseId === 'case-royal')?.status).toBe('expired');
    expect(pruned.cases?.find((c) => c.caseId === 'case-sunrise')?.status).toBe('draft_created');
    expect(pruned.focusedCaseId).toBeNull();
    expect(resolveTargetCase('Royal wali continue karo', pruned.cases ?? [], null, tExact24h).matchKind).toBe('expired');
    expect(resolveTargetCase('Sunrise ka net kitna tha?', pruned.cases ?? [], null, tExact24h).matchKind).toBe('explicit_live');
  });

  it('preserves raw inventory role strings, detects Finish Goods/Spare conflicts, and flags accounting rows as non_sellable', () => {
    const fields = targetFieldsFor('products-services', 'hybrid');
    const columns: ColumnDecision[] = [
      { id: 'c1', ordinal: 1, letter: 'A', headerPath: ['SKU'], outcome: 'mapped', targetField: 'catalog.code', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
      { id: 'c2', ordinal: 2, letter: 'B', headerPath: ['Name'], outcome: 'mapped', targetField: 'catalog.name', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
      { id: 'c3', ordinal: 3, letter: 'C', headerPath: ['Item Type'], outcome: 'mapped', targetField: 'catalog.item_type', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
      { id: 'c4', ordinal: 4, letter: 'D', headerPath: ['Price'], outcome: 'mapped', targetField: 'catalog.price_or_rate', attributeKey: null, attributeType: null, unit: null, currency: 'INR', basis: 'per_unit', transform: null },
    ];
    const ctx = {
      categorySlug: 'products-services' as const,
      businessType: 'hybrid' as const,
      inferredSheetKind: 'product' as const,
      fields,
      columns,
      importCurrency: 'INR' as const,
      currencyConfirmed: true,
    };

    const spareRow = buildRow(
      {
        id: 'u1',
        regionKey: 's1',
        sheetName: 'Sheet1',
        sourceRow: 2,
        hidden: false,
        cells: [
          { c: 1, a: 'A2', h: 'SKU', raw: 'DEHS3-BODY', display: 'DEHS3-BODY', t: 'string' },
          { c: 2, a: 'B2', h: 'Name', raw: 'White Body For DEHS0003', display: 'White Body For DEHS0003', t: 'string' },
          { c: 3, a: 'C2', h: 'Item Type', raw: 'Spare Parts', display: 'Spare Parts', t: 'string' },
          { c: 4, a: 'D2', h: 'Price', raw: '2740', display: '2740', t: 'number' },
        ],
      },
      ctx,
    );
    expect(spareRow.entity?.attributes.inventoryClassification).toBe('spare_parts');
    expect(spareRow.entity?.attributes.inventoryRoleRaw).toBe('Spare Parts');
    expect(spareRow.entity?.facts.some((f) => f.fieldKey === 'item_type' && f.value.text === 'Spare Parts')).toBe(true);

    const conflictRow = buildRow(
      {
        id: 'u2',
        regionKey: 's1',
        sheetName: 'Sheet1',
        sourceRow: 3,
        hidden: false,
        cells: [
          { c: 1, a: 'A3', h: 'SKU', raw: 'WIRE-BND-WHITE', display: 'WIRE-BND-WHITE', t: 'string' },
          { c: 2, a: 'B3', h: 'Name', raw: 'BINDING WIRE WHITE', display: 'BINDING WIRE WHITE', t: 'string' },
          { c: 3, a: 'C3', h: 'Item Type', raw: 'Finish Goods', display: 'Finish Goods', t: 'string' },
          { c: 4, a: 'D3', h: 'Price', raw: '270', display: '270', t: 'number' },
        ],
      },
      ctx,
    );
    expect(conflictRow.entity?.attributes.inventoryClassification).toBe('finished_goods');
    expect(conflictRow.entity?.attributes.inventoryRoleRaw).toBe('Finish Goods');
    expect(conflictRow.issues.some((i) => i.code === 'inventory_role_conflict')).toBe(true);

    const accountingRow = buildRow(
      {
        id: 'u3',
        regionKey: 's1',
        sheetName: 'Sheet1',
        sourceRow: 4,
        hidden: false,
        cells: [
          { c: 1, a: 'A4', h: 'SKU', raw: 'MIG-001', display: 'MIG-001', t: 'string' },
          { c: 2, a: 'B4', h: 'Name', raw: 'Discount', display: 'Discount', t: 'string' },
          { c: 3, a: 'C4', h: 'Item Type', raw: 'Finish Goods', display: 'Finish Goods', t: 'string' },
          { c: 4, a: 'D4', h: 'Price', raw: '', display: '', t: 'blank' },
        ],
      },
      ctx,
    );
    expect(accountingRow.entity?.attributes.inventoryClassification).toBe('non_sellable');
    expect(accountingRow.issues.some((i) => i.code === 'non_sellable_accounting_row')).toBe(true);
  });
});
