/**
 * Regression & verification suite for:
 *  1) Buyer-vs-item span isolation on double-preposition / lowercase quotation prompts
 *     ("Make a quotation for sunrise Traders for 10 Rose Gold Infrared Sensor Faucets
 *      and 5 Stainless Steel Manual Soap Dispensers.")
 *  2) Relevance verification & variant resolution (manual-operation qualifier,
 *     finish SKU suffix matching like -RG / -B / -G, standalone vs 2-in-1 combo priority,
 *     and core-noun lexical phrase extraction)
 *  3) Isolated Workspace Knowledge Profile formatting & knowledge-aware LLM planner
 *     (exercised with a mocked AiService double — zero external API calls).
 */
import { describe, expect, it, vi } from 'vitest';
import { toJSONSchema } from 'zod';
import { normalizeOpenAiStrictSchema } from '../../infrastructure/ai/ai.service.js';
import {
  analyzeRequestedDemand,
  expandQuerySynonymsForSearch,
  extractCoreLexicalPhrases,
  resolveVariantForDemand,
  verifyCandidateRelevance,
} from '../knowledge/domain/relevance-verifier.js';
import { inferOfferingRole } from '../knowledge/services/knowledge-capability.service.js';
import {
  formatWorkspaceKnowledgeProfileForPrompt,
  type WorkspaceKnowledgeProfile,
} from '../knowledge/services/knowledge-retrieval.service.js';
import { parseConversationalCatalogIntake } from './domain/catalog-intake-parser.js';
import { isNonOfferingConversationalClause, parseCommercialMessage } from './domain/commercial-source-parser.js';
import { parseScopedCaseCommand } from './domain/multi-case-router.js';
import { computeCommercialTotals } from '../pricing/dto/pricing.contracts.js';
import { renderDraftQuoteHtml } from '../quotations/renderers/draft-quote-pdf.renderer.js';
import { renderQuoteDocumentHtml, selectQuoteTemplate } from '../quotations/templates/template-registry.js';
import type { QuoteDocument } from '../quotations/templates/quote-document.model.js';
import {
  activeQuoteOrchestrationSchema,
  extractMeasurePredicates,
  extractQuoteEditCommand,
  plannerOutputSchema,
  RequestParserService,
} from './services/request-parser.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import type { ThreadMemoryState } from './dto/conversation.contracts.js';

const EMPTY_MEMORY: ThreadMemoryState = {
  recentTurns: [],
  activeEntities: [],
  activeFilters: [],
  lastResultSet: null,
  lastDisplayedEntityIds: [],
  lastResultSessionId: null,
  activeWorkflowId: null,
  pendingActionIds: [],
  lastPendingActionId: null,
  pendingQuoteContext: null,
  activeSelection: null,
  activeQuoteContext: null,
  cases: [],
  focusedCaseId: null,
  undoSnapshots: {},
  scheduleFocus: null,
};

function makeMockParser(overrides?: { provider?: 'mock' | 'openai'; generateStructured?: ReturnType<typeof vi.fn> }) {
  const ai = {
    provider: overrides?.provider ?? 'mock',
    generateStructured: overrides?.generateStructured ?? vi.fn(),
  };
  return { parser: new RequestParserService(ai as never), ai };
}

describe('Buyer-vs-item span isolation on natural quotation prompts', () => {
  it('separates lowercase buyer "sunrise Traders" from both product items and quantities', async () => {
    const prompt =
      'Make a quotation for sunrise Traders for 10 Rose Gold Infrared Sensor Faucets and 5 Stainless Steel Manual Soap Dispensers.';
    const parsed = parseCommercialMessage(prompt);
    expect(parsed.facts.buyerName).toBe('sunrise Traders');
    expect(parsed.eligibleItemText.toLowerCase()).not.toContain('sunrise traders');
    expect(parsed.eligibleItemText).toContain('10 Rose Gold Infrared Sensor Faucets');
    expect(parsed.eligibleItemText).toContain('5 Stainless Steel Manual Soap Dispensers');

    const { parser } = makeMockParser();
    const turn = await parser.parseTurn(prompt, [], EMPTY_MEMORY);
    expect(turn.requirements).toHaveLength(2);
    expect(turn.requirements[0].buyerName).toBe('sunrise Traders');
    expect(turn.requirements[0].commercialFacts?.buyerName).toBe('sunrise Traders');
    expect(turn.requirements[0].intent).toBe('quote_workflow');
    expect(turn.requirements[0].quantity).toBe('10');
    const q0 = (turn.requirements[0].normalizedQuery ?? turn.requirements[0].rawText).toLowerCase();
    expect(q0).not.toContain('sunrise');
    expect(q0).toContain('rose gold infrared sensor faucet');
    expect(turn.requirements[1].intent).toBe('quote_workflow');
    expect(turn.requirements[1].quantity).toBe('5');
    const q1 = (turn.requirements[1].normalizedQuery ?? turn.requirements[1].rawText).toLowerCase();
    expect(q1).toContain('stainless steel manual soap dispenser');
  });

  it('handles double-preposition buyer variants across phrasing styles', () => {
    const cases: Array<[string, string]> = [
      ['Quotation for Acme Corp of 5 hand dryers and 2 sensor taps', 'Acme Corp'],
      ['Prepare quote to Mehta Builders for 10 sensor taps', 'Mehta Builders'],
      ['Make a quotation for rishi for 3 dustbins', 'rishi'],
      ['Create a quote for apex solutions: 4 automatic soap dispensers', 'apex solutions'],
    ];
    for (const [msg, expectedBuyer] of cases) {
      const parsed = parseCommercialMessage(msg);
      expect(parsed.facts.buyerName?.toLowerCase()).toBe(expectedBuyer.toLowerCase());
      expect(parsed.eligibleItemText.toLowerCase()).not.toContain(expectedBuyer.toLowerCase());
    }
  });
});

describe('Relevance verification, manual qualifier, finish suffixes & core lexical phrases', () => {
  it('treats "manual" as an operational qualifier rather than a mandatory literal title token', () => {
    const demand = analyzeRequestedDemand('Stainless Steel Manual Soap Dispensers');
    expect(demand.qualifiers.manualOperation).toBe(true);
    expect(demand.qualifiers.stainlessSteel).toBe(true);

    const ssManualImplicit = verifyCandidateRelevance(demand, {
      entityKind: 'product_variant',
      code: 'DSDR0124',
      title: '304 Stainless Steel Soap Dispenser 400ML',
      contentSnippets: ['304 Stainless Steel Soap Dispenser 400ML Finish Goods'],
    });
    expect(ssManualImplicit.accepted).toBe(true);

    const ssAutomatic = verifyCandidateRelevance(demand, {
      entityKind: 'product_variant',
      code: 'DSDR0158-S',
      title: 'Stainless Steel Automatic Soap Dispenser 1100ML',
      contentSnippets: ['Automatic infrared sensor soap dispenser stainless steel'],
    });
    expect(ssAutomatic.accepted).toBe(false);

    const absManual = verifyCandidateRelevance(demand, {
      entityKind: 'product_variant',
      code: 'DSDR0045',
      title: 'Manual ABS Soap Dispenser 500ML',
      contentSnippets: ['ABS plastic manual push soap dispenser'],
    });
    expect(absManual.accepted).toBe(false);
  });

  it('resolves "Rose Gold Infrared Sensor Faucets" to a standalone -RG sensor tap over combos and non-RG finishes', () => {
    const demand = analyzeRequestedDemand('Rose Gold Infrared Sensor Faucets');
    const candidates = [
      {
        entityId: 'e-chrome',
        entityKind: 'product_variant',
        code: 'DAST0006',
        title: 'Automatic Square Sensor Tap',
        contentSnippets: ['Automatic Square Sensor Tap Chrome Finish'],
        observations: [{ kind: 'price_list', amount: '8500', valueState: 'value' }],
        score: 0.92,
      },
      {
        entityId: 'e-combo-rg',
        entityKind: 'product_variant',
        code: 'DAST0022-RG',
        title: 'Sensor Tap Cum Auto Soap Dispenser (2 In 1)',
        contentSnippets: ['Sensor Tap Cum Auto Soap Dispenser 2 In 1 Rose Gold'],
        observations: [{ kind: 'price_list', amount: '30450', valueState: 'value' }],
        score: 0.9,
      },
      {
        entityId: 'e-rg-square',
        entityKind: 'product_variant',
        code: 'DAST0006-RG',
        title: 'Automatic Square Sensor Tap',
        contentSnippets: ['Automatic Square Sensor Tap'],
        observations: [{ kind: 'price_list', amount: '11090', valueState: 'value' }],
        score: 0.85,
      },
      {
        entityId: 'e-rg-long',
        entityKind: 'product_variant',
        code: 'DAST0015-RG',
        title: 'Automatic Long Body Sensor Tap',
        contentSnippets: ['Automatic Long Body Sensor Tap'],
        observations: [{ kind: 'price_list', amount: '12490', valueState: 'value' }],
        score: 0.84,
      },
    ];

    const resolved = resolveVariantForDemand({ demand, verifiedCandidates: candidates });
    expect(resolved.status).toBe('resolved');
    expect(resolved.chosen?.code).toBe('DAST0006-RG');
  });

  it('extracts core-noun lexical phrases with synonyms so multi-adjective queries never suffer zero FTS recall', () => {
    const tapPhrases = extractCoreLexicalPhrases('Rose Gold Infrared Sensor Faucets');
    expect(tapPhrases.some((p) => /sensor\s+tap/i.test(p))).toBe(true);

    const soapPhrases = extractCoreLexicalPhrases('Stainless Steel Manual Soap Dispensers');
    expect(soapPhrases.some((p) => /soap\s+dispenser/i.test(p))).toBe(true);
  });
});

describe('Workspace Knowledge Profile & knowledge-aware LLM planner', () => {
  const sampleProfile: WorkspaceKnowledgeProfile = {
    workspaceId: 'ws-test-1',
    projection: 'buyer',
    categories: [
      { categorySlug: 'products-services', sourceCount: 1, entityCount: 5262, chunkCount: 5099 },
      { categorySlug: 'company-info', sourceCount: 1, entityCount: 1, chunkCount: 1 },
      { categorySlug: 'policies-sop', sourceCount: 1, entityCount: 4, chunkCount: 4 },
    ],
    catalogCategories: [
      { name: 'Sensor Tap', count: 58 },
      { name: 'Soap Dispenser', count: 142 },
      { name: 'Hand Dryer', count: 84 },
    ],
    brands: ['Acme Washroom'],
    entityKinds: [
      { kind: 'product_variant', count: 5262 },
      { kind: 'company_profile', count: 1 },
      { kind: 'policy_clause', count: 4 },
    ],
    nonCatalogTitles: [
      { categorySlug: 'company-info', kind: 'company_profile', title: 'Acme Washroom Company Profile' },
      { categorySlug: 'policies-sop', kind: 'policy_clause', title: '12-Month Warranty & Return Policy' },
    ],
  };

  it('formats isolated workspace knowledge summary cleanly for planner prompts', () => {
    const summary = formatWorkspaceKnowledgeProfileForPrompt(sampleProfile);
    expect(summary).toBeTruthy();
    expect(summary).toContain('products-services (5262 items, 5099 indexed chunks)');
    expect(summary).toContain('Sensor Tap (58)');
    expect(summary).toContain('Soap Dispenser (142)');
    expect(summary).toContain('[policies-sop] 12-Month Warranty & Return Policy');
  });

  it('injects workspaceKnowledgeSummary into schema planner and merges buyer + catalogSearchQueries cleanly', async () => {
    const generateStructured = vi.fn().mockResolvedValue({
      model: 'gpt-4o-mini',
      output: {
        task: 'start_or_resume_quote',
        quoteAction: 'create_quote',
        forbidTables: false,
        buyerName: 'Sunrise Traders',
        buyerContactName: null,
        buyerPhone: null,
        buyerEmail: null,
        buyerAddress: null,
        buyerShipToAddress: null,
        discountPct: null,
        shippingCharges: null,
        paymentTerms: null,
        requirements: [
          {
            rawText: '10 rose gold infrared sensor faucets',
            intent: 'quote_workflow',
            normalizedQuery: 'Rose Gold Infrared Sensor Faucets',
            catalogSearchQueries: ['Automatic Sensor Tap Rose Gold', 'Sensor Tap RG'],
            entityRefs: [],
            requestedFields: ['price', 'availability'],
            categoryHint: 'products-services',
            quantity: '10',
            unit: 'nos',
            exclusions: [],
          },
          {
            rawText: '5 stainless steel manual soap dispensers',
            intent: 'quote_workflow',
            normalizedQuery: 'Stainless Steel Manual Soap Dispensers',
            catalogSearchQueries: ['Stainless Steel Soap Dispenser', '304 SS Soap Dispenser'],
            entityRefs: [],
            requestedFields: ['price', 'availability'],
            categoryHint: 'products-services',
            quantity: '5',
            unit: 'nos',
            exclusions: [],
          },
        ],
      },
    });

    const { parser } = makeMockParser({ provider: 'openai', generateStructured });
    const summary = formatWorkspaceKnowledgeProfileForPrompt(sampleProfile);
    const turn = await parser.parseTurn(
      'Sunrise Traders wants 10 rose gold infrared sensor faucets and 5 stainless steel manual soap dispensers, prepare quote',
      [],
      EMPTY_MEMORY,
      { workspaceKnowledgeSummary: summary },
    );

    expect(generateStructured).toHaveBeenCalledTimes(1);
    const callArg = generateStructured.mock.calls[0]?.[0] as { systemPrompt?: string };
    expect(callArg?.systemPrompt).toContain('Isolated Workspace Knowledge Profile');
    expect(callArg?.systemPrompt).toContain('Sensor Tap (58)');
    expect(callArg?.systemPrompt).toContain('12-Month Warranty & Return Policy');

    expect(turn.requirements).toHaveLength(2);
    expect(turn.requirements[0].buyerName).toBe('Sunrise Traders');
    expect(turn.requirements[0].commercialFacts?.buyerName).toBe('Sunrise Traders');
    expect(turn.requirements[0].quantity).toBe('10');
    expect(turn.requirements[0].catalogSearchQueries).toEqual(['Automatic Sensor Tap Rose Gold', 'Sensor Tap RG']);
    expect(turn.requirements[1].quantity).toBe('5');
    expect(turn.requirements[1].catalogSearchQueries).toEqual(['Stainless Steel Soap Dispenser', '304 SS Soap Dispenser']);
  });

  it('produces valid OpenAI strict JSON schema from plannerOutputSchema via Zod v4 toJSONSchema (no transform crash)', () => {
    const rawJsonSchema = toJSONSchema(plannerOutputSchema);
    const strictSchema = normalizeOpenAiStrictSchema(rawJsonSchema) as Record<string, unknown>;
    expect(strictSchema.type).toBe('object');
    expect(strictSchema.additionalProperties).toBe(false);
    const props = strictSchema.properties as Record<string, unknown>;
    expect(props.quoteAction).toBeDefined();
    expect(props.buyerShipToAddress).toBeDefined();
    expect(props.requirements).toBeDefined();
    expect(Array.isArray(strictSchema.required)).toBe(true);
    expect((strictSchema.required as string[]).length).toBe(Object.keys(props).length);
  });

  it('extracts Sunrise Hospitality 3 items, billing+delivery addresses, and 10% discount without leaking "Please give them"', async () => {
    const prompt =
      'Hi, I need a quotation for Sunrise Hospitality in Bengaluru. They need 10 Slimmest High-Speed Hand Dryers SS 304, 15 Stainless Steel Wall-Mounted Soap Dispensers and 8 Automatic Square Sensor Taps Black. Their billing address is 24 MG Road, Bengaluru, Karnataka 560001 and delivery will be at Plot 18, Whitefield Main Road, Bengaluru, Karnataka 560066. Please give them a 10% discount.';
    const parsed = parseCommercialMessage(prompt);
    expect(parsed.facts.buyerName).toBe('Sunrise Hospitality');
    expect(parsed.facts.discountPct).toBe(10);
    expect(parsed.facts.buyerAddress).toContain('24 MG Road');
    expect(parsed.facts.buyerShipToAddress).toContain('Plot 18, Whitefield Main Road');
    expect(parsed.eligibleItemText.toLowerCase()).not.toContain('please give them');

    const { parser } = makeMockParser();
    const turn = await parser.parseTurn(prompt, [], EMPTY_MEMORY);
    expect(turn.requirements).toHaveLength(3);
    expect(turn.requirements.map((r) => r.quantity)).toEqual(['10', '15', '8']);
    for (const r of turn.requirements) {
      const q = (r.normalizedQuery ?? r.rawText).toLowerCase();
      expect(q).not.toContain('please give');
      expect(q).not.toContain('mg road');
      expect(q).not.toContain('whitefield');
    }
  });

  it('treats "nothing is left, just create the qutation now." on an active quote as drop_unresolved_and_finalize (zero bogus searches)', async () => {
    expect(isNonOfferingConversationalClause('Please give them')).toBe(true);
    expect(isNonOfferingConversationalClause('nothing is left')).toBe(true);
    expect(isNonOfferingConversationalClause('just create the qutation now')).toBe(true);
    expect(isNonOfferingConversationalClause('Slimmest High-Speed Hand Dryers SS 304')).toBe(false);

    const activeMem: ThreadMemoryState = {
      ...EMPTY_MEMORY,
      activeReviewId: 'rev-sunrise-1',
    };
    const { parser } = makeMockParser();
    const turn = await parser.parseTurn('nothing is left, just create the qutation now.', [], activeMem);
    expect(turn.task).toBe('start_or_resume_quote');
    expect(turn.requirements).toHaveLength(1);
    expect(turn.requirements[0].queryMode).toBe('no_retrieval');
    expect(turn.requirements[0].quoteEditCommand?.kind).toBe('drop_unresolved_and_finalize');
  });

  it('routes order-total discount update cleanly, computes canonical totals, and hides per-line DISC. column in PDF', () => {
    const reviewStub = {
      id: 'rev-sunrise',
      revision: 1,
      buyerName: 'Sunrise Hospitality',
      lines: [
        { id: 'l1', ordinal: 1, itemCode: 'DAHD0061', itemTitle: 'Slimmest High Speed Hand Dryer SS304', requirementText: 'Hand Dryer', quotedQuantity: '10', unitPrice: '11855', currency: 'INR', discountPct: '10', excluded: false },
        { id: 'l2', ordinal: 2, itemCode: 'DSDR0162', itemTitle: 'Stainless Steel Wall Mounted Soap Dispenser', requirementText: 'Soap Dispenser', quotedQuantity: '15', unitPrice: '1890', currency: 'INR', discountPct: '10', excluded: false },
        { id: 'l3', ordinal: 3, itemCode: 'DAST0006-B', itemTitle: 'Automatic Square Sensor Tap', requirementText: 'Sensor Tap', quotedQuantity: '8', unitPrice: '8650', currency: 'INR', discountPct: '10', excluded: false },
      ],
    };

    const plan = parseScopedCaseCommand(
      'do not add 10% discount on all each product, only apply the the 10% discount on total sum of those products.',
      reviewStub,
    );
    expect(plan.kind).toBe('scoped_edit');
    expect(plan.discountScope).toBe('order_total');
    expect(plan.discountPct).toBe(10);

    const removePlan = parseScopedCaseCommand('remove discount', reviewStub);
    expect(removePlan.kind).toBe('scoped_edit');
    expect(removePlan.discountScope).toBe('remove');
    expect(removePlan.discountPct).toBe(0);

    const totals = computeCommercialTotals(
      [
        { lineId: 'l1', quantity: '10', unitPrice: '11855', discountPct: 0, currency: 'INR', excluded: false },
        { lineId: 'l2', quantity: '15', unitPrice: '1890', discountPct: 0, currency: 'INR', excluded: false },
        { lineId: 'l3', quantity: '8', unitPrice: '8650', discountPct: 0, currency: 'INR', excluded: false },
      ],
      { configured: false, taxLabel: 'Tax unconfirmed', defaultRate: null, taxInclusive: false },
      null,
      { mode: 'percent', value: '10' },
    );
    expect(totals.grossSubtotal).toBe('216100.00');
    expect(totals.orderDiscountMode).toBe('percent');
    expect(totals.orderDiscountPct).toBe('10');
    expect(totals.orderDiscountAmount).toBe('21610.00');
    expect(totals.discountTotal).toBe('21610.00');
    expect(totals.subtotal).toBe('194490.00');

    const html = renderDraftQuoteHtml({
      workspaceName: 'Acme Enterprise',
      draftCode: 'QT-44226C-V2',
      versionNumber: 2,
      createdAt: '2026-12-25T10:00:00.000Z',
      buyerName: 'Sunrise Hospitality',
      effectiveAudience: 'buyer',
      currency: 'INR',
      approvalStatus: 'draft',
      snapshotDigest: 'a'.repeat(64),
      templateId: '01-executive-letter',
      terms: {},
      includedLines: [
        { ordinal: 1, itemCode: 'DAHD0061', itemTitle: 'Slimmest High Speed Hand Dryer SS304', requirementText: 'Hand Dryer', quotedQuantity: '10', unit: 'units', billingBasis: 'per_unit', unitPrice: '11855.00', discountPct: '0', lineSubtotal: '118550.00', stockStatus: 'unknown', priceEvidenceId: null },
        { ordinal: 2, itemCode: 'DSDR0162', itemTitle: 'Stainless Steel Wall Mounted Soap Dispenser', requirementText: 'Soap Dispenser', quotedQuantity: '15', unit: 'units', billingBasis: 'per_unit', unitPrice: '1890.00', discountPct: '0', lineSubtotal: '28350.00', stockStatus: 'unknown', priceEvidenceId: null },
        { ordinal: 3, itemCode: 'DAST0006-B', itemTitle: 'Automatic Square Sensor Tap', requirementText: 'Sensor Tap', quotedQuantity: '8', unit: 'units', billingBasis: 'per_unit', unitPrice: '8650.00', discountPct: '0', lineSubtotal: '69200.00', stockStatus: 'unknown', priceEvidenceId: null },
      ],
      excludedLines: [],
      totals: {
        ...totals,
        taxConfirmed: false,
      },
    });
    expect(html).not.toContain('>Disc.<');
    expect(html).not.toContain('10.00%');
    expect(html).toContain('1,18,550.00');
    expect(html).toContain('28,350.00');
    expect(html).toContain('69,200.00');
    expect(html).toContain('Discount (10% on Total)');
    expect(html).toContain('21,610.00');
    expect(html).toContain('1,94,490.00');
  });
});

describe('10-item RFQ parsing, relevance accuracy, quantity/finalize fixes, and conversational catalog intake', () => {
  it('parses all 10 Royal Infrastructure items with exact quantities (12 L-Shaped is qty 12, never 12 Liters)', async () => {
    const prompt =
      'Please prepare a quotation for Royal Infrastructure & Interiors Pvt. Ltd. in Pune. ' +
      'Their billing address is 302, Business Square, FC Road, Shivajinagar, Pune, Maharashtra 411005. ' +
      'Delivery address is Warehouse 7, MIDC Industrial Area, Bhosari, Pune, Maharashtra 411026. ' +
      'They need 10 Rose Gold Brush-Motor High-Speed Hand Dryers, 15 Black ABS Manual Soap Dispensers 1000ml, ' +
      '12 Automatic Curve-Neck Sensor Taps Black, 20 304 SS Black Paper Dispensers, ' +
      '8 Silver Rectangle Soap Dispensers 1100ml, 15 Automatic Urinal Flushers with Sensor, ' +
      '10 Black Wall-Mounted HRT Roll Paper Dispensers, 12 L-Shaped Single-Wall Handicap Safety Grab Bars Black, ' +
      '6 Stainless Steel Wall-Mounted Soap Dispensers and 5 Air-Purifier Hand Dryers with Brush Motor. ' +
      'Please apply a 17% discount on all products';

    const { parser } = makeMockParser();
    const turn = await parser.parseTurn(prompt, [], EMPTY_MEMORY);
    expect(turn.requirements).toHaveLength(10);
    expect(turn.requirements.map((r) => r.quantity)).toEqual([
      '10',
      '15',
      '12',
      '20',
      '8',
      '15',
      '10',
      '12',
      '6',
      '5',
    ]);
    // Item 8: "12 L-Shaped..." must NOT generate a 12 L capacity predicate
    const grabBarReq = turn.requirements[7];
    expect(grabBarReq.quantity).toBe('12');
    expect(grabBarReq.hardPredicates.some((p) => p.kind === 'measure' && p.field === 'capacity')).toBe(false);
    expect(extractMeasurePredicates('12 L-Shaped Single-Wall Handicap Safety Grab Bars Black')).toEqual([]);
  });

  it('never misclassifies finished goods with "(Battery & Adapter Not Included)" as accessories', () => {
    const role = inferOfferingRole(
      'product_variant',
      'Black Automatic Hand Towel Roll Dispenser-(Battery & Adapter Not Included)',
    );
    expect(role).not.toBe('accessory');
    expect(role).not.toBe('spare_part');
  });

  it('fixes "10 quantity of remaining 1 item" (captures 10, not 1) and "no, just create the qutation."', () => {
    const qtyCmd = extractQuoteEditCommand('10 quantity of remaining 1 item');
    expect(qtyCmd?.kind).toBe('update_quantity');
    expect(qtyCmd?.newQuantity).toBe('10');

    const skipCmd = extractQuoteEditCommand('no, just create the qutation.');
    expect(skipCmd?.kind).toBe('drop_unresolved_and_finalize');
  });

  it('accurately verifies & selects Rose Gold Hand Dryer, Curve-Neck Sensor Tap, HRT Roll Dispenser, L-Shaped Grab Bar, and Air-Purifier Hand Dryer', () => {
    // 1) Rose Gold Brush-Motor High-Speed Hand Dryers -> must be complete_equipment and prefer -RG
    const rgDemand = analyzeRequestedDemand('Rose Gold Brush-Motor High-Speed Hand Dryers');
    expect(rgDemand.requestedRole).toBe('complete_equipment');
    const rgCand = {
      entityId: 'e-rg',
      entityKind: 'product_variant',
      code: 'DAHD0049-RG',
      title: 'High Speed Hand Dryer (Rose Gold)',
      observations: [{ kind: 'price', amount: '16660', valueState: 'value' }],
    };
    const silverCand = {
      entityId: 'e-slv',
      entityKind: 'product_variant',
      code: 'DAHD0085',
      title: 'Mini High Speed Hand Dryer With Brushless Motor',
      observations: [{ kind: 'price', amount: '11590', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(rgDemand, rgCand).accepted).toBe(true);
    const rgResolved = resolveVariantForDemand({ demand: rgDemand, verifiedCandidates: [silverCand, rgCand] });
    expect(rgResolved.status).toBe('resolved');
    expect(rgResolved.chosen?.code).toBe('DAHD0049-RG');

    // 2) Automatic Curve-Neck Sensor Taps Black -> DAST0016-B beats DAST0029-B
    const curveDemand = analyzeRequestedDemand('Automatic Curve-Neck Sensor Taps Black');
    const curveTap = {
      entityId: 'e-curve',
      entityKind: 'product_variant',
      code: 'DAST0016-B',
      title: 'Automatic Curve-Neck Design Sensor Tap',
      score: 0.72,
      observations: [{ kind: 'price', amount: '14440', valueState: 'value' }],
    };
    const wallTap = {
      entityId: 'e-wall',
      entityKind: 'product_variant',
      code: 'DAST0029-B',
      title: 'Black Wall Mounted Automatic Sensor Tap',
      score: 0.85,
      observations: [{ kind: 'price', amount: '12390', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(curveDemand, curveTap).accepted).toBe(true);
    const curveResolved = resolveVariantForDemand({ demand: curveDemand, verifiedCandidates: [wallTap, curveTap] });
    expect(curveResolved.status).toBe('resolved');
    expect(curveResolved.chosen?.code).toBe('DAST0016-B');

    // 3) Black Wall-Mounted HRT Roll Paper Dispensers -> accepts DPDR0019-BLACK & DPDR0072
    const hrtDemand = analyzeRequestedDemand('Black Wall-Mounted HRT Roll Paper Dispensers');
    const hrtManual = {
      entityId: 'e-hrt',
      entityKind: 'product_variant',
      code: 'DPDR0019-BLACK',
      title: 'Manual HRT Roll Dispenser',
      observations: [{ kind: 'price', amount: '2840', valueState: 'value' }],
    };
    const hrtAuto = {
      entityId: 'e-hrt-auto',
      entityKind: 'product_variant',
      code: 'DPDR0072',
      title: 'Black Automatic Hand Towel Roll Dispenser-(Battery & Adapter Not Included)',
      observations: [{ kind: 'price', amount: '14090', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(hrtDemand, hrtManual).accepted).toBe(true);
    expect(verifyCandidateRelevance(hrtDemand, hrtAuto).accepted).toBe(true);
    const hrtResolved = resolveVariantForDemand({ demand: hrtDemand, verifiedCandidates: [hrtAuto, hrtManual] });
    expect(hrtResolved.status).toBe('resolved');
    expect(hrtResolved.chosen?.code).toBe('DPDR0019-BLACK');
    expect(expandQuerySynonymsForSearch('roll paper dispensers').some((s) => /roll\s+dispensers/i.test(s))).toBe(true);

    // 4) L-Shaped Single-Wall Handicap Safety Grab Bars Black -> accepts DHGB0018-B
    const grabDemand = analyzeRequestedDemand('L-Shaped Single-Wall Handicap Safety Grab Bars Black');
    const grabBar = {
      entityId: 'e-grab',
      entityKind: 'product_variant',
      code: 'DHGB0018-B',
      title: 'Stainless Steel L-Shape Single Wall Handicap Safety Grab Bar - 600 x 600mm (Black)',
      observations: [{ kind: 'price', amount: '6050', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(grabDemand, grabBar).accepted).toBe(true);

    // 5) Air-Purifier Hand Dryers with Brush Motor -> accepts DAHD0063
    const airPurDemand = analyzeRequestedDemand('Air-Purifier Hand Dryers with Brush Motor');
    expect(airPurDemand.requestedRole).toBe('complete_equipment');
    const airPurCand = {
      entityId: 'e-ap',
      entityKind: 'product_variant',
      code: 'DAHD0063',
      title: 'Air Purifier Hand Dryer With Brushless, UV Lamp Sterilizing, High Speed',
      observations: [{ kind: 'price', amount: '24045', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(airPurDemand, airPurCand).accepted).toBe(true);

    // 6) Silver Rectangle Soap Dispensers 1100ml -> honestly rejects non-rectangular 1100ml dispenser
    const rectDemand = analyzeRequestedDemand('Silver Rectangle Soap Dispensers 1100ml');
    const nonRectCand = {
      entityId: 'e-nonrect',
      entityKind: 'product_variant',
      code: 'DSDR0100',
      title: 'Stainless Steel Wall Mounted Soap Dispenser 1100ML',
      observations: [{ kind: 'price', amount: '2150', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(rectDemand, nonRectCand).accepted).toBe(false);
  });

  it('verifies capacity predicates printed in product titles (e.g. "Manual ABS Soap Dispenser Black 1000ML") in ClaimVerifierService', async () => {
    const fakeRetrieval = {
      discover: vi.fn().mockResolvedValue({
        routes: [{ route: 'lexical', status: 'ok', hitCount: 1, durationMs: 5, safeError: null }],
        candidates: [
          {
            entityId: 'ent-dsdr0046',
            entityKind: 'product_variant',
            code: 'DSDR0046',
            title: 'Manual ABS Soap Dispenser Black 1000ML',
            score: 0.92,
            contentSnippets: ['Manual ABS Soap Dispenser Black 1000ML | INR 2180'],
            facts: [],
            observations: [{ kind: 'price', amount: '2180', currency: 'INR', basis: 'per_unit', valueState: 'value', evidenceId: 'ev-1', observedAt: '2026-12-25T00:00:00Z' }],
            capabilities: [],
            evidenceIds: ['ev-1'],
            sourceVersionId: 'sv-1',
          },
        ],
        sourceVersions: ['sv-1'],
        degraded: false,
        capabilityStatus: 'unmapped',
        recoveryReason: null,
      }),
      evaluateMeasure: vi.fn().mockResolvedValue({ verified: [], considered: [] }),
      getEntitySnapshot: vi.fn().mockResolvedValue({
        entity: {
          id: 'ent-dsdr0046',
          entity_kind: 'product_variant',
          entity_key: 'DSDR0046',
          title: 'Manual ABS Soap Dispenser Black 1000ML',
          source_version_id: 'sv-1',
        },
        facts: [],
        observations: [
          {
            kind: 'price',
            amount: '2180',
            currency: 'INR',
            basis: 'per_unit',
            valueState: 'value',
            evidenceId: 'ev-1',
            observedAt: '2026-12-25T00:00:00Z',
          },
        ],
      }),
    };

    const verifier = new ClaimVerifierService(fakeRetrieval as never, {} as never);
    const res = await verifier.executeRequirement(
      {
        workspaceId: 'ws-1',
        actorId: 'u-1',
        effectiveAudience: 'buyer',
        capabilities: ['knowledge.read', 'quotes.review'],
        currentTime: new Date('2026-12-25T10:00:00Z'),
      },
      {
        id: 'req-cap-1',
        originalSpans: [{ start: 0, end: 40, text: 'Black ABS Manual Soap Dispensers 1000ml' }],
        rawText: 'Black ABS Manual Soap Dispensers 1000ml',
        normalizedQuery: 'Black ABS Manual Soap Dispensers 1000ml',
        intent: 'quote_workflow',
        queryMode: 'discovery',
        requestedFields: ['price', 'specifications'],
        entityRefs: [],
        hardPredicates: [{ kind: 'measure', field: 'capacity', operator: '=', value: '1000', unit: 'ml', explicit: true }],
        preferences: [],
        alternatives: [],
        exclusions: [],
        dependencies: [],
        quantity: '15',
      },
      async () => undefined,
    );

    expect(res.status).toBe('verified');
    expect(res.displayedItems).toHaveLength(1);
    expect(res.displayedItems[0].code).toBe('DSDR0046');
    expect(res.allEligibleCandidates?.[0]?.code).toBe('DSDR0046');
  });

  it('parses conversational catalog learning replies (save to catalog + pgvector vs quote-only exclusion)', () => {
    const missing = [
      {
        lineId: 'line-5',
        ordinal: 5,
        title: 'Silver Rectangle Soap Dispensers 1100ml',
        quantity: '8',
        unit: 'pcs',
      },
    ];

    const catalogAdd = parseConversationalCatalogIntake(
      'Price is ₹2,450 per unit, 304 SS matte silver rectangular wall-mounted soap dispenser 1100ml with key lock, SKU: DSDR-RECT-1100, stock 40',
      missing,
      'ws-1',
    );
    expect(catalogAdd).not.toBeNull();
    expect(catalogAdd?.saveToCatalog).toBe(true);
    expect(catalogAdd?.unitPrice).toBe('2450');
    expect(catalogAdd?.currency).toBe('INR');
    expect(catalogAdd?.sku).toBe('DSDR-RECT-1100');
    expect(catalogAdd?.skuWasExplicit).toBe(true);
    expect(catalogAdd?.onHandQty).toBe(40);
    expect(catalogAdd?.description).toContain('304 SS matte silver rectangular');
    expect(catalogAdd?.targetLineId).toBe('line-5');

    // Quote-only reply must NEVER save to catalog
    const quoteOnly = parseConversationalCatalogIntake(
      '₹2,450 each, rectangular matte silver dispenser, sirf is quote mein',
      missing,
      'ws-1',
    );
    expect(quoteOnly).not.toBeNull();
    expect(quoteOnly?.saveToCatalog).toBe(false);
    expect(quoteOnly?.unitPrice).toBe('2450');

    // Non-price reply ("no, just create the quotation") must return null
    expect(parseConversationalCatalogIntake('no, just create the qutation.', missing, 'ws-1')).toBeNull();
    expect(parseConversationalCatalogIntake('apply 15% discount', missing, 'ws-1')).toBeNull();
  });

  it('guards against noisy ERP Spare-Parts mislabeling while still rejecting genuine spare parts, recessed panels, and unrequested color suffixes', () => {
    // 1. Curve-Neck Sensor Tap mislabeled as "Spare Parts" in noisy ERP column MUST be accepted and beat generic wall tap
    const tapDemand = analyzeRequestedDemand('Automatic Curve-Neck Sensor Taps Black');
    const curveNeck = {
      entityId: 'e-dast0016-b',
      entityKind: 'product_variant',
      code: 'DAST0016-B',
      title: 'Automatic Curve-Neck Design Sensor Tap',
      score: 0.72,
      contentSnippets: ['DAST0016-B Automatic Curve-Neck Design Sensor Tap Finish: Black Price: 14440'],
      facts: [{ fieldKey: 'Product type', valueText: 'Spare Parts' }],
      observations: [{ kind: 'price', amount: '14440', valueState: 'value' }],
      capabilities: [],
    };
    const wallTap = {
      entityId: 'e-dast0029-b',
      entityKind: 'product_variant',
      code: 'DAST0029-B',
      title: 'Black Wall Mounted Automatic Sensor Tap',
      score: 0.75,
      contentSnippets: ['DAST0029-B Black Wall Mounted Automatic Sensor Tap Price: 12440'],
      facts: [],
      observations: [{ kind: 'price', amount: '12440', valueState: 'value' }],
      capabilities: [],
    };
    const genuineSpare = {
      entityId: 'e-spare-1',
      entityKind: 'product_variant',
      code: 'SP-TAP-01',
      title: 'Replacement Solenoid Valve Spare Part for Sensor Tap',
      score: 0.9,
      contentSnippets: ['Replacement solenoid valve spare part'],
      facts: [{ fieldKey: 'Product type', valueText: 'Spare Parts' }],
      observations: [{ kind: 'price', amount: '1200', valueState: 'value' }],
      capabilities: [],
    };
    expect(verifyCandidateRelevance(tapDemand, curveNeck).accepted).toBe(true);
    expect(verifyCandidateRelevance(tapDemand, genuineSpare).accepted).toBe(false);
    const tapOutcome = resolveVariantForDemand({
      demand: tapDemand,
      verifiedCandidates: [wallTap, curveNeck],
    });
    expect(tapOutcome.status).toBe('resolved');
    if (tapOutcome.status === 'resolved') {
      expect(tapOutcome.chosen.code).toBe('DAST0016-B');
    }

    // 2. Manual HRT Roll Dispenser mislabeled as "Spare Parts" MUST beat Auto Roll Towel Dispenser
    const hrtDemand = analyzeRequestedDemand('Black Wall-Mounted HRT Roll Paper Dispensers');
    const hrtManual = {
      entityId: 'e-dpdr0019',
      entityKind: 'product_variant',
      code: 'DPDR0019-BLACK',
      title: 'Manual HRT Roll Dispenser',
      score: 0.7,
      contentSnippets: ['DPDR0019-BLACK Manual HRT Roll Dispenser Wall Mounted Black Price: 2840'],
      facts: [{ fieldKey: 'Product type', valueText: 'Spare Parts' }],
      observations: [{ kind: 'price', amount: '2840', valueState: 'value' }],
      capabilities: [],
    };
    expect(verifyCandidateRelevance(hrtDemand, hrtManual).accepted).toBe(true);

    // 3. Recessed Mount Paper Dispenser MUST be rejected when user asks for standard 304 SS Black Paper Dispensers
    const paperDemand = analyzeRequestedDemand('304 SS Black Paper Dispensers');
    const recessed = {
      entityId: 'e-dwcb0011',
      entityKind: 'product_variant',
      code: 'DWCB0011-B',
      title: 'Recessed Mount Paper Dispenser 304 Stainless Steel-Black Finish',
      score: 0.92,
      contentSnippets: ['DWCB0011-B Recessed Mount Paper Dispenser 304 Stainless Steel-Black Finish'],
      facts: [{ fieldKey: 'Product category', valueText: 'Recessed Panel' }],
      observations: [{ kind: 'price', amount: '14990', valueState: 'value' }],
      capabilities: [],
    };
    const standardPaper = {
      entityId: 'e-dpdr0032-b',
      entityKind: 'product_variant',
      code: 'DPDR0032-B',
      title: 'Stainless Steel Paper Dispenser 304 - Black',
      score: 0.74,
      contentSnippets: ['DPDR0032-B Stainless Steel Paper Dispenser 304 Black'],
      facts: [],
      observations: [{ kind: 'price', amount: '4990', valueState: 'value' }],
      capabilities: [],
    };
    expect(verifyCandidateRelevance(paperDemand, recessed).accepted).toBe(false);
    expect(verifyCandidateRelevance(paperDemand, standardPaper).accepted).toBe(true);

    // 4. Base uncolored SKU (DAHD0063) beats colored suffix (DAHD0063-B) when no color is requested
    const airDemand = analyzeRequestedDemand('Air-Purifier Hand Dryers with Brush Motor');
    const coloredVariant = {
      entityId: 'e-dahd0063-b',
      entityKind: 'product_variant',
      code: 'DAHD0063-B',
      title: 'Air Purifier Hand Dryer With Brushless, UV Lamp Sterilizing, High Speed',
      score: 0.9,
      contentSnippets: ['DAHD0063-B Black Finish Air Purifier Hand Dryer'],
      facts: [],
      observations: [{ kind: 'price', amount: '29790', valueState: 'value' }],
      capabilities: [],
    };
    const baseVariant = {
      entityId: 'e-dahd0063',
      entityKind: 'product_variant',
      code: 'DAHD0063',
      title: 'Air Purifier Hand Dryer With Brushless, UV Lamp Sterilizing, High Speed',
      score: 0.88,
      contentSnippets: ['DAHD0063 Air Purifier Hand Dryer'],
      facts: [],
      observations: [{ kind: 'price', amount: '24045', valueState: 'value' }],
      capabilities: [],
    };
    const airOutcome = resolveVariantForDemand({
      demand: airDemand,
      verifiedCandidates: [coloredVariant, baseVariant],
    });
    expect(airOutcome.status).toBe('resolved');
    if (airOutcome.status === 'resolved') {
      expect(airOutcome.chosen.code).toBe('DAHD0063');
    }
  });

  it('normalizes sequential 1..N row numbering, omits Excluded/Unresolved tables, and applies QuoteDocumentConfig overrides', () => {
    const doc: QuoteDocument = {
      draftCode: 'QT-SEQ-01',
      versionNumber: 2,
      isPreview: true,
      createdAt: '2026-12-26T00:00:00.000Z',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      effectiveAudience: 'buyer',
      approvalStatus: 'not_required',
      snapshotDigest: 'digest-seq-test',
      templateId: '01-executive-letter',
      templateVersion: '1.0.0',
      seller: { legalName: 'Original Seller', email: 'old@seller.example' },
      sellerLogo: null,
      buyer: { legalName: 'Royal Infrastructure Pvt Ltd', address: 'Pune' },
      shipTo: { legalName: 'Bhosari Warehouse', address: 'MIDC Pune' },
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'SKU-A',
          itemKind: 'product_variant',
          itemTitle: 'First Item',
          requirementText: 'First Item',
          requestedQuantity: '5',
          quotedQuantity: '5',
          unit: 'pcs',
          unitPrice: '1000',
          currency: 'INR',
          discountPct: '0',
          lineGross: '5000.00',
          lineDiscount: '0.00',
          lineSubtotal: '5000.00',
          stockStatus: 'verified_sufficient',
        },
        {
          ordinal: 4, // intentional gap from skipped/removed rows
          itemCode: 'SKU-B',
          itemKind: 'product_variant',
          itemTitle: 'Second Item',
          requirementText: 'Second Item',
          requestedQuantity: '2',
          quotedQuantity: '2',
          unit: 'pcs',
          unitPrice: '2000',
          currency: 'INR',
          discountPct: '0',
          lineGross: '4000.00',
          lineDiscount: '0.00',
          lineSubtotal: '4000.00',
          stockStatus: 'verified_sufficient',
        },
        {
          ordinal: 9, // intentional gap
          itemCode: 'SKU-C',
          itemKind: 'product_variant',
          itemTitle: 'Third Item',
          requirementText: 'Third Item',
          requestedQuantity: '1',
          quotedQuantity: '1',
          unit: 'pcs',
          unitPrice: '3000',
          currency: 'INR',
          discountPct: '0',
          lineGross: '3000.00',
          lineDiscount: '0.00',
          lineSubtotal: '3000.00',
          stockStatus: 'verified_sufficient',
        },
      ],
      excludedLines: [
        {
          ordinal: 2,
          itemCode: 'REMOVED-1',
          itemKind: 'product_variant',
          itemTitle: 'Removed Product Should Never Show',
          requirementText: 'Removed Product Should Never Show',
          requestedQuantity: '10',
          quotedQuantity: '10',
          unit: 'pcs',
          unitPrice: '500',
          currency: 'INR',
          discountPct: '0',
          lineGross: '5000.00',
          lineDiscount: '0.00',
          lineSubtotal: '5000.00',
          stockStatus: 'unverified',
        },
      ],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '12000.00',
        discountTotal: '0.00',
        subtotal: '12000.00',
        taxConfirmed: false,
        taxInclusive: false,
        taxLabel: 'Tax unconfirmed',
        taxRate: null,
        taxAmount: null,
        grandTotal: null,
        unconfirmedReasons: [],
      },
      terms: { paymentTerms: 'Net 30' },
      documentConfig: {
        documentTitle: 'COMMERCIAL PROPOSAL',
        greetingText: 'Custom greeting for Royal Infrastructure.',
        sellerOverrides: { legalName: 'Overridden Enterprise Corp' },
        customFields: [
          { id: 'cf-1', label: 'PO Reference', value: 'PO-ROYAL-2026', placement: 'header' },
          { id: 'cf-2', label: 'Project Site', value: 'Pune IT Park', placement: 'buyer' },
        ],
        hiddenSections: { shipTo: true, skuCodes: true, footer: true },
      },
    };

    const { html } = renderQuoteDocumentHtml(doc);
    // Sequential 1, 2, 3 row numbering (NO gap to 4 or 9!)
    const rowIndices = [...html.matchAll(/<tr>\s*<td[^>]*>(\d+)<\/td>/g)].map((m) => m[1]);
    expect(rowIndices).toEqual(['1', '2', '3']);
    // Excluded/Unresolved table & removed items NEVER appear on client PDF
    expect(html).not.toContain('Excluded / Unresolved');
    expect(html).not.toContain('Removed Product Should Never Show');
    expect(html).not.toContain('REMOVED-1');
    // Custom config applied cleanly
    expect(html).toContain('COMMERCIAL PROPOSAL');
    expect(html).toContain('Overridden Enterprise Corp');
    expect(html).toContain('Custom greeting for Royal Infrastructure.');
    expect(html).toContain('PO Reference');
    expect(html).toContain('PO-ROYAL-2026');
    expect(html).toContain('Project Site');
    expect(html).toContain('Pune IT Park');
    // Hidden sections respected
    expect(html).not.toContain('Bhosari Warehouse');
    expect(html).not.toContain('SKU-A');
    expect(html).not.toContain('draft-watermark');
  });

  it('parses rich preview-mode chat edit commands and explicit confirmation commands accurately', () => {
    const reviewStub = {
      id: 'rev-1',
      revision: 1,
      buyerName: 'Royal Infrastructure',
      lines: [
        { id: 'l-1', ordinal: 1, itemCode: 'SKU-1', itemTitle: 'Hand Dryer', requirementText: 'Hand Dryer', excluded: false },
        { id: 'l-2', ordinal: 2, itemCode: 'SKU-2', itemTitle: 'Removed Item', requirementText: 'Removed Item', excluded: true },
        { id: 'l-3', ordinal: 5, itemCode: 'SKU-3', itemTitle: 'Soap Dispenser', requirementText: 'Soap Dispenser', excluded: false },
      ],
    };

    // Confirm preview command
    const confirmCmd = parseScopedCaseCommand('confirm and generate pdf', reviewStub);
    expect(confirmCmd.kind).toBe('confirm_preview');

    // Displayed 1-based ordinal targeting (item #2 of active lines is l-3, NOT excluded l-2!)
    const priceEdit = parseScopedCaseCommand('change price of item 2 to 2500', reviewStub);
    expect(priceEdit.kind).toBe('scoped_edit');
    expect(priceEdit.priceEdits).toEqual([
      { lineId: 'l-3', ordinal: 5, label: 'Soap Dispenser', unitPrice: '2500' },
    ]);

    // Tax, custom field, hide section, and buyer update in chat
    const multiEdit = parseScopedCaseCommand(
      'add 18% GST, add custom field PO Number: PO-998, hide ship to address and change buyer name to Royal Infra Ltd',
      reviewStub,
    );
    expect(multiEdit.kind).toBe('scoped_edit');
    expect(multiEdit.taxOverride?.ratePct).toBe(18);
    expect(multiEdit.customFieldsToAdd?.[0]?.label).toBe('PO Number');
    expect(multiEdit.customFieldsToAdd?.[0]?.value).toBe('PO-998');
    expect(multiEdit.hiddenSectionsPatch?.shipTo).toBe(true);
    expect(multiEdit.buyerName).toBe('Royal Infra Ltd');
  });

  it('handles "skip and create the pdf" and natural EN/Hinglish skip follow-ups against active review with zero catalog searches', async () => {
    const reviewWithMissing = {
      id: 'rev-royal-10',
      revision: 1,
      buyerName: 'Royal Infrastructure & Interiors Pvt. Ltd.',
      lines: [
        {
          id: 'l-1',
          ordinal: 1,
          entityId: 'ent-1',
          itemCode: 'DAHD0063-RG',
          itemTitle: 'Air Purifier Hand Dryer - Rose Gold',
          requirementText: 'Rose Gold Hand Dryers',
          quotedQuantity: '10',
          unit: 'pcs',
          unitPrice: '29990',
          currency: 'INR',
          discountPct: '17',
          excluded: false,
        },
        {
          id: 'l-5',
          ordinal: 5,
          entityId: null,
          itemCode: null,
          itemTitle: 'Silver Rectangle Soap Dispensers 1100ml',
          requirementText: 'Silver Rectangle Soap Dispensers 1100ml',
          quotedQuantity: '8',
          unit: 'pcs',
          unitPrice: null,
          currency: null,
          discountPct: '17',
          excluded: false,
        },
      ],
    };

    // Exact reported Turn 2 + natural EN/Hinglish variants MUST resolve to drop_unresolved_and_finalize targeting l-5
    for (const msg of [
      'skip and create the pdf',
      'skip',
      'skip it',
      'skip this and generate pdf',
      'leave it out and proceed',
      'proceed without the missing item',
      'rehne do, pdf bana do',
      'baki ka quote bana do',
      'isse chhod do aur bana do',
    ]) {
      const scoped = parseScopedCaseCommand(msg, reviewWithMissing);
      expect(scoped.kind, `parseScopedCaseCommand("${msg}")`).toBe('drop_unresolved_and_finalize');
      expect(scoped.skipTargetLineIds, `skipTargetLineIds("${msg}")`).toEqual(['l-5']);

      const cmd = extractQuoteEditCommand(msg);
      expect(cmd?.kind, `extractQuoteEditCommand("${msg}")`).toBe('drop_unresolved_and_finalize');
    }

    // RequestParserService.parseTurn with activeReviewId MUST return start_or_resume_quote + no_retrieval
    const { parser } = makeMockParser();
    const memoryWithActiveReview: ThreadMemoryState = {
      ...EMPTY_MEMORY,
      activeReviewId: 'rev-royal-10',
      recentTurns: [
        {
          turnId: 'turn-1',
          task: 'start_or_resume_quote',
          messageText: 'Please prepare a quotation for Royal Infrastructure...',
          answerSummary:
            'Needs confirmation: Silver Rectangle Soap Dispensers 1100ml: not found. Say "quote only" or "skip" to generate the quotation.',
          language: 'en',
          sourceAt: '2026-12-26T00:00:00Z',
        },
      ],
    };
    const parsedSkip = await parser.parseTurn('skip and create the pdf', [], memoryWithActiveReview);
    expect(parsedSkip.task).toBe('start_or_resume_quote');
    expect(parsedSkip.requirements[0]?.queryMode).toBe('no_retrieval');
    expect(parsedSkip.requirements[0]?.quoteEditCommand?.kind).toBe('drop_unresolved_and_finalize');

    // Novel human phrasing handled by context-aware LLM planner (mocked AiService — zero external API calls)
    const generateStructured = vi.fn().mockResolvedValue({
      model: 'mock-gpt',
      output: {
        task: 'start_or_resume_quote',
        quoteAction: 'drop_unresolved_and_finalize',
        forbidTables: null,
        buyerName: null,
        buyerContactName: null,
        buyerPhone: null,
        buyerEmail: null,
        buyerAddress: null,
        buyerShipToAddress: null,
        discountPct: null,
        shippingCharges: null,
        paymentTerms: null,
        requirements: [],
      },
      usage: null,
    });
    const { parser: llmParser } = makeMockParser({ provider: 'openai', generateStructured });
    const novelTurn = await llmParser.parseTurn(
      'we actually do not need the missing silver one anymore, go ahead with the rest',
      [],
      memoryWithActiveReview,
      {
        activeReviewContext:
          'Active quotation review open: Royal Infrastructure (rev r1, 9/10 verified priced line(s)). Unmatched/missing item(s) awaiting user decision: "Silver Rectangle Soap Dispensers 1100ml".',
      },
    );
    expect(novelTurn.task).toBe('start_or_resume_quote');
    expect(novelTurn.requirements[0]?.queryMode).toBe('no_retrieval');
    expect(novelTurn.requirements[0]?.quoteEditCommand?.kind).toBe('drop_unresolved_and_finalize');
    const sysPrompt = String(generateStructured.mock.calls[0]?.[0]?.systemPrompt ?? '');
    expect(sysPrompt).toContain('Silver Rectangle Soap Dispensers 1100ml');
    expect(sysPrompt).toContain('9/10 verified priced line(s)');
  });

  it('parses Sunrise Hospitality Turn 1 (buyer, contact, billing address, 4 SKUs, Apply 10%), Turn 3 (18% gst also), buyer company edits, and contextual "yes" without hallucinations', async () => {
    // 1. Exact Turn 1: buyerName + buyerContactName + buyerAddress + 4 SKUs + bare "Apply 10%"
    const turn1 =
      'Create a quote for Sunrise Hospitality Pvt. Ltd. Contact person: Amit Shah. ' +
      'Billing address: 101, Sample Business Hub, Ring Road, Surat, Gujarat 395002 ' +
      'Items: 15 x DAHD0062 12 x DAHD0011 40 x DSDR0053 10 x DSDR0146 Apply 10%';
    const parsed1 = parseCommercialMessage(turn1);
    expect(parsed1.facts.buyerName).toBe('Sunrise Hospitality Pvt. Ltd.');
    expect(parsed1.facts.buyerContactName).toBe('Amit Shah');
    expect(parsed1.facts.buyerAddress).toContain('101, Sample Business Hub, Ring Road, Surat, Gujarat 395002');
    expect(parsed1.facts.discountPct).toBe(10);
    expect(parsed1.lines.map((l) => `${l.sku}:${l.quantity}`)).toEqual([
      'DAHD0062:15',
      'DAHD0011:12',
      'DSDR0053:40',
      'DSDR0146:10',
    ]);

    // 2. Exact Turn 3: "18% gst also" MUST NOT parse as buyerTaxId="ALSO", and MUST set taxOverride 18% GST!
    const gstParsed = parseCommercialMessage('18% gst also');
    expect(gstParsed.facts.buyerTaxId).toBeUndefined();
    const reviewStub = {
      id: 'rev-sunrise-surat',
      revision: 2,
      buyerName: null,
      lines: [
        {
          id: 'l-1',
          ordinal: 1,
          entityId: 'e-1',
          itemCode: 'DAHD0062',
          itemTitle: 'Hand Dryer',
          requirementText: 'DAHD0062',
          quotedQuantity: '15',
          unit: 'units',
          unitPrice: '10000',
          currency: 'INR',
          discountPct: '10',
          excluded: false,
        },
      ],
    };
    const gstScoped = parseScopedCaseCommand('18% gst also', reviewStub);
    expect(gstScoped.kind).toBe('scoped_edit');
    expect(gstScoped.taxOverride).toEqual({
      enabled: true,
      label: 'GST (18%)',
      ratePct: 18,
      inclusive: false,
    });

    // 3. Exact Turns 4 & 7: Natural buyer company name edits MUST update buyerName (never seller company_info!)
    const t4 = parseScopedCaseCommand(
      "You didn't added company name with is Sunrise Hospitality Pvt. Ltd.",
      reviewStub,
    );
    expect(t4.kind).toBe('scoped_edit');
    expect(t4.buyerName).toBe('Sunrise Hospitality Pvt. Ltd.');

    const t7 = parseScopedCaseCommand(
      'Add company name in the bill to section Sunrise Hospitality Pvt. Ltd.',
      reviewStub,
    );
    expect(t7.kind).toBe('scoped_edit');
    expect(t7.buyerName).toBe('Sunrise Hospitality Pvt. Ltd.');

    // 4. Bare "yes" MUST NEVER fall into catalog_browse!
    const { parser } = makeMockParser();
    const memWithReview: ThreadMemoryState = {
      ...EMPTY_MEMORY,
      activeReviewId: 'rev-sunrise-surat',
      recentTurns: [
        {
          turnId: 't-7',
          task: 'start_or_resume_quote',
          messageText: 'Add company name in the bill to section Sunrise Hospitality Pvt. Ltd.',
          answerSummary: 'Add this to the Bill To section: Sunrise Hospitality Pvt. Ltd.',
          language: 'en',
          sourceAt: '2026-12-26T00:00:00Z',
        },
      ],
    };
    const yesTurn = await parser.parseTurn('yes', [], memWithReview);
    expect(yesTurn.task).toBe('acknowledgment');
    expect(yesTurn.requirements[0]?.queryMode).toBe('no_retrieval');

    // Genuine non-quote seller company & policy questions still route cleanly (zero preview hijacking!)
    const policyTurn = await parser.parseTurn('What is your return and warranty policy?', [], memWithReview);
    expect(policyTurn.task).toBe('support_qa');
    expect(policyTurn.requirements[0]?.intent).toBe('policy_or_sla');

    // 5. activeQuoteOrchestrationSchema MUST compile into a valid OpenAI strict JSON schema
    const strictSchema = normalizeOpenAiStrictSchema(toJSONSchema(activeQuoteOrchestrationSchema));
    expect(strictSchema).toBeTruthy();
    expect((strictSchema as { additionalProperties?: boolean }).additionalProperties).toBe(false);

    // 6. Unified AI #1 Orchestrator resolves multi-turn indirect edit ("Address is already there just add the company name")
    const generateStructured = vi.fn().mockResolvedValue({
      model: 'mock-gpt',
      output: {
        action: 'quote_edit',
        otherTaskKind: 'none',
        clarificationMessage: null,
        replyMessage: null,
        targetCaseHint: null,
        buyerName: 'Sunrise Hospitality Pvt. Ltd.',
        buyerContactName: null,
        buyerPhone: null,
        buyerEmail: null,
        buyerAddress: null,
        buyerShipToAddress: null,
        buyerTaxId: null,
        discountScope: null,
        discountPct: null,
        taxEnabled: null,
        taxLabel: null,
        taxRatePct: null,
        taxInclusive: null,
        freightMode: null,
        freightAmount: null,
        paymentTerms: null,
        validityDays: null,
        deliveryTerms: null,
        warrantyTerms: null,
        notes: null,
        documentTitle: null,
        greetingText: null,
        lineQuantityEdits: [],
        linePriceEdits: [],
        removeLines: [],
        customFieldsToAdd: [],
        hideSections: [],
        showSections: [],
      },
      usage: null,
    });
    const { parser: aiParser } = makeMockParser({ provider: 'openai', generateStructured });
    const aiOut = await aiParser.planActiveQuoteFollowupWithAi(
      'Address is already there just add the company name',
      memWithReview,
      {
        activeReviewContext:
          'Active quotation review open (rev r4, 4/4 verified priced line(s)). Seller (our company): "Dolphy India Private Limited". Bill To / Buyer Company Name: (NOT SET YET). Billing Address: "101, Sample Business Hub, Ring Road, Surat, Gujarat 395002".',
      },
    );
    expect(aiOut?.action).toBe('quote_edit');
    expect(aiOut?.buyerName).toBe('Sunrise Hospitality Pvt. Ltd.');
    const promptPassed = String(generateStructured.mock.calls[0]?.[0]?.systemPrompt ?? '');
    expect(promptPassed).toContain('Seller (our company): "Dolphy India Private Limited"');
    expect(promptPassed).toContain('Bill To / Buyer Company Name: (NOT SET YET)');

    // 7. "change the company name from Sunrise Hospitality Pvt. Ltd. to Sunrise Pvt. Ltd." MUST extract ONLY "Sunrise Pvt. Ltd."
    const renameFromTo = parseScopedCaseCommand(
      'change the company name from Sunrise Hospitality Pvt. Ltd. to Sunrise Pvt. Ltd.',
      reviewStub,
    );
    expect(renameFromTo.kind).toBe('scoped_edit');
    expect(renameFromTo.buyerName).toBe('Sunrise Pvt. Ltd.');

    // 8. 18% GST math MUST compute ₹48,373.20 (Grand Total ₹3,17,113.20) whether rate is passed as "0.18" or "18" (NEVER 1800%!)
    for (const rateInput of ['0.18', '18']) {
      const gstTotals = computeCommercialTotals(
        [{ lineId: 'l-1', quantity: '1', unitPrice: '298600', discountPct: 10, currency: 'INR', excluded: false }],
        { configured: true, taxLabel: 'GST (18%)', defaultRate: rateInput, taxInclusive: false },
      );
      expect(gstTotals.subtotal).toBe('268740.00');
      expect(gstTotals.taxAmount).toBe('48373.20');
      expect(gstTotals.grandTotal).toBe('317113.20');
    }

    // 9. Hardware items with "(Warranty: 1 Year)" MUST NOT pick "07-recurring-plans" AND PDF totals MUST show "Total Discount (10%)"
    const hardwareDoc: QuoteDocument = {
      draftCode: 'QT-HW-01',
      versionNumber: 1,
      isPreview: true,
      createdAt: '2026-12-26T00:00:00.000Z',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      effectiveAudience: 'buyer',
      approvalStatus: 'not_required',
      snapshotDigest: 'digest-hw',
      templateId: '01-executive-letter',
      templateVersion: '1.0.0',
      seller: { legalName: 'Anmol Enterprise' },
      sellerLogo: null,
      buyer: { legalName: 'Sunrise Pvt. Ltd.' },
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'DAHD0011',
          itemKind: 'product_variant',
          itemTitle: 'Led Hand Dryer 2 Wave White 1800W (Warranty: 1 Year)',
          requirementText: '12 x DAHD0011',
          requestedQuantity: '12',
          quotedQuantity: '12',
          unit: 'units',
          billingBasis: 'per_unit',
          unitPrice: '4100',
          currency: 'INR',
          discountPct: '10',
          lineGross: '49200.00',
          lineDiscount: '4920.00',
          lineSubtotal: '44280.00',
          stockStatus: 'unknown',
        },
      ],
      excludedLines: [],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '49200.00',
        discountTotal: '4920.00',
        subtotal: '44280.00',
        taxConfirmed: true,
        taxInclusive: false,
        taxLabel: 'GST (18%)',
        taxRate: '0.18',
        taxAmount: '7970.40',
        grandTotal: '52250.40',
        unconfirmedReasons: [],
      },
      terms: {},
    };
    const picked = selectQuoteTemplate(hardwareDoc);
    expect(picked.selectedId).not.toBe('07-recurring-plans');
    const { html: hwHtml } = renderQuoteDocumentHtml({ ...hardwareDoc, templateId: picked.selectedId });
    expect(hwHtml).toContain('Total Discount (10%)');
    expect(hwHtml).not.toContain('RECURRING SUBSCRIPTION');
  });
});
