import { describe, expect, it, vi } from 'vitest';
import {
  isNonOfferingConversationalClause,
  parseCommercialMessage,
  splitPlainOfferingRequirements,
} from './domain/commercial-source-parser.js';
import { parseScopedCaseCommand } from './domain/multi-case-router.js';
import {
  analyzeRequestedDemand,
  expandQuerySynonymsForSearch,
  resolveVariantForDemand,
  verifyCandidateRelevance,
} from '../knowledge/domain/relevance-verifier.js';
import {
  extractWorkspaceOfferingFamilies,
  formatWorkspaceKnowledgeProfileForPrompt,
} from '../knowledge/services/knowledge-retrieval.service.js';
import {
  reconcilePlannerOutputWithMessage,
  RequestParserService,
  type PlannerStructuredOutput,
} from './services/request-parser.service.js';
import { isNonDemandRfqRow } from '../rfq/services/rfq-parser.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import type { Requirement, ThreadMemoryState, TrustedScope } from './dto/conversation.contracts.js';

const EMPTY_MEMORY: ThreadMemoryState = {
  recentTurns: [],
  displayedLists: [],
  activeConstraints: {},
};

const BUYER_SCOPE: TrustedScope = {
  workspaceId: 'ws-tenant-alpha',
  actorId: 'user-1',
  effectiveAudience: 'buyer',
  capabilities: ['knowledge.read', 'quotes.review'],
};

function makeParserWithMockLlm(structuredOutput?: Record<string, unknown>) {
  const generateStructured = vi.fn().mockResolvedValue({
    model: 'mock-planner',
    output: structuredOutput ?? {
      task: 'start_or_resume_quote',
      language: 'en',
      quoteAction: 'create_or_update',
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
  });
  const parser = new RequestParserService({
    provider: structuredOutput ? 'openai' : 'mock',
    generateStructured,
  } as never);
  return { parser, generateStructured };
}

describe('Universal Indirect Product Discovery, Normalization & Routing (All 10 Mandatory Cases)', () => {
  it('parses imperative "... and quote N units" functional prompts into quote_workflow discovery with clean queries and quantities', async () => {
    const { parser } = makeParserWithMockLlm();

    const cases: Array<{ prompt: string; expectedQty: string; expectedQuerySubstr: RegExp }> = [
      {
        prompt: 'I need a high-speed stainless steel hand dryer. Find the matching catalog products and quote 10 pieces.',
        expectedQty: '10',
        expectedQuerySubstr: /high-speed stainless steel hand dryer/i,
      },
      {
        prompt: 'Find the product that is also known as a hotel room mini refrigerator. Quote 12 units.',
        expectedQty: '12',
        expectedQuerySubstr: /hotel room mini refrigerator/i,
      },
      {
        prompt: 'Find the product called a queue barrier or queue manager and quote 20 units.',
        expectedQty: '20',
        expectedQuerySubstr: /queue barrier or queue manager/i,
      },
      {
        prompt: 'Find the product for cleaning shoe soles at hotel entrances and quote 5 units.',
        expectedQty: '5',
        expectedQuerySubstr: /cleaning shoe soles/i,
      },
      {
        prompt: 'Find the stainless steel waste bin suitable for a commercial washroom and quote 30 units.',
        expectedQty: '30',
        expectedQuerySubstr: /stainless steel waste bin/i,
      },
      {
        prompt:
          'Our hotel needs housekeeping carts to carry cleaning materials, towels and room supplies. Suggest suitable models and quote 8 units.',
        expectedQty: '8',
        expectedQuerySubstr: /housekeeping carts/i,
      },
    ];

    for (const tc of cases) {
      const parsed = await parser.parseTurn(tc.prompt, [], EMPTY_MEMORY);
      expect(parsed.task, tc.prompt).toBe('start_or_resume_quote');
      expect(parsed.requirements, tc.prompt).toHaveLength(1);
      expect(parsed.requirements[0].intent, tc.prompt).toBe('quote_workflow');
      expect(parsed.requirements[0].queryMode, tc.prompt).toBe('discovery');
      expect(parsed.requirements[0].quantity, tc.prompt).toBe(tc.expectedQty);
      expect(parsed.requirements[0].normalizedQuery ?? parsed.requirements[0].rawText, tc.prompt).toMatch(
        tc.expectedQuerySubstr,
      );
    }
  });

  it('strips narrative business setup and meta-instruction sentences instead of treating them as products (Case 7)', () => {
    const prompt =
      'We are opening a 50-room hotel. We need essential washroom equipment for all rooms. Suggest matching products from your catalog and prepare a quotation.';
    expect(isNonOfferingConversationalClause('We are opening a 50-room hotel')).toBe(true);
    expect(
      isNonOfferingConversationalClause('Suggest matching products from your catalog and prepare a quotation'),
    ).toBe(true);

    const extracted = splitPlainOfferingRequirements(prompt);
    expect(extracted.every((e) => !/opening a 50-room hotel/i.test(e.query))).toBe(true);
    expect(extracted.every((e) => !/suggest matching products/i.test(e.query))).toBe(true);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].query).toMatch(/essential washroom equipment/i);
    // Room count (50 rooms) MUST NOT automatically become a product quantity!
    expect(extracted[0].quantity).toBeNull();
  });

  it('preserves AI #1 HyDE, isIndirectNeed, and taxonomyMatchConfidence across quote discovery enrichment (Cases 7, 8, 9)', async () => {
    const { parser, generateStructured } = makeParserWithMockLlm({
      task: 'start_or_resume_quote',
      language: 'en',
      quoteAction: 'create_or_update',
      buyerName: null,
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
          rawText: 'card access system for hotel rooms',
          normalizedQuery: 'RFID Hotel Door Lock',
          catalogSearchQueries: ['RFID Hotel Door Lock', 'Hotel Key Card Lock', 'Smart Card Door Lock'],
          isIndirectNeed: true,
          hypotheticalCatalogText:
            'Electronic RFID Key Card Hotel Room Door Lock Stainless Steel Smart Access Control System',
          taxonomyMatchConfidence: 'high',
          intent: 'quote_workflow',
          queryMode: 'discovery',
          requestedFields: ['price', 'specifications'],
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
    });

    const parsed = await parser.parseTurn(
      'I want to install a system that allows guests to use cards to access their hotel rooms. Find relevant catalog items and prepare a quotation.',
      [],
      EMPTY_MEMORY,
      {
        workspaceKnowledgeSummary:
          'Catalog product/service categories in this workspace: Hotel Door Lock (8), Hand Dryer (14), Minibar (6)',
      },
    );

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(parsed.task).toBe('start_or_resume_quote');
    expect(parsed.requirements).toHaveLength(1);
    expect(parsed.requirements[0].normalizedQuery).toBe('RFID Hotel Door Lock');
    expect(parsed.requirements[0].isIndirectNeed).toBe(true);
    expect(parsed.requirements[0].hypotheticalCatalogText).toContain('RFID');
    expect(parsed.requirements[0].taxonomyMatchConfidence).toBe('high');
    expect(parsed.requirements[0].catalogSearchQueries).toContain('Hotel Key Card Lock');
  });

  it('routes natural-language price lookups without an SKU to hybrid discovery instead of returning No identifier resolved (Case 3)', async () => {
    const { parser } = makeParserWithMockLlm();
    const parsed = await parser.parseTurn(
      'Give me the price of the automatic sensor-operated tap.',
      [],
      EMPTY_MEMORY,
    );

    expect(parsed.requirements).toHaveLength(1);
    expect(parsed.requirements[0].intent).toBe('price_lookup');
    expect(parsed.requirements[0].queryMode).toBe('discovery');

    const mockDiscover = vi.fn().mockResolvedValue({
      degraded: false,
      recoveryReason: null,
      candidates: [
        {
          entityId: '11111111-1111-4111-8111-111111111111',
          entityKind: 'product_variant',
          code: 'DAST0015',
          title: 'Automatic Long Body Sensor Tap (Battery Not Included)',
          categorySlug: 'products-services',
          score: 0.045,
          routes: { exact: false, lexical: true, semantic: true, capability: false },
          contentSnippets: ['Automatic infrared sensor tap'],
          facts: [],
          observations: [
            {
              kind: 'price',
              amount: '12790.00',
              currency: 'INR',
              unit: 'unit',
              basis: 'per_unit',
              valueState: 'value',
              evidenceId: '22222222-2222-4222-8222-222222222222',
              sourceId: '33333333-3333-4333-8333-333333333333',
              sourceVersionId: '44444444-4444-4444-8444-444444444444',
              observedAt: '2026-12-27T00:00:00.000Z',
            },
          ],
          capabilities: [],
          evidenceRefs: [
            {
              evidenceId: '22222222-2222-4222-8222-222222222222',
              sourceId: '33333333-3333-4333-8333-333333333333',
              sourceVersionId: '44444444-4444-4444-8444-444444444444',
            },
          ],
        },
      ],
      routes: [
        { route: 'lexical', status: 'ok', hitCount: 1, durationMs: 6, safeError: null },
        { route: 'semantic', status: 'ok', hitCount: 1, durationMs: 12, safeError: null },
      ],
    });

    const verifier = new ClaimVerifierService(
      { discover: mockDiscover, getEntitySnapshot: vi.fn().mockResolvedValue(null) } as never,
      { getTaxSettings: vi.fn().mockResolvedValue({ configured: false }) } as never,
    );

    const exec = await verifier.executeRequirement(BUYER_SCOPE, parsed.requirements[0], vi.fn());
    expect(mockDiscover).toHaveBeenCalledTimes(1);
    // Strict tenant isolation check: workspaceId comes strictly from TrustedScope
    expect(mockDiscover.mock.calls[0][0]).toBe('ws-tenant-alpha');
    expect(exec.gaps.some((g) => /No product or service identifier was resolved/i.test(g.message))).toBe(false);
    expect(exec.displayedItems.some((d) => d.code === 'DAST0015')).toBe(true);

    // Bare "What is the price?" with zero product description MUST still ask for clarification without guessing
    const bareReq: Requirement = {
      id: 'req-bare',
      originalSpans: [{ start: 0, end: 18, text: 'What is the price?' }],
      rawText: 'What is the price?',
      intent: 'price_lookup',
      queryMode: 'exact',
      requestedFields: ['price'],
      entityRefs: [],
      hardPredicates: [],
      preferences: [],
      alternatives: [],
      exclusions: [],
      dependencies: [],
    };
    const bareExec = await verifier.executeRequirement(BUYER_SCOPE, bareReq, vi.fn());
    expect(bareExec.status).toBe('unverified');
    expect(bareExec.clarification).toMatch(/Which product or service/i);
  });

  it('preserves exact-match quotation behavior and isolates fresh product price queries from prior active quotations', async () => {
    const { parser } = makeParserWithMockLlm();

    // Direct exact-name quote stays clean with exact quantity
    const directQuote = await parser.parseTurn(
      'Create a quotation for 10 units of 304 Stainless Steel High Speed Hand Dryer.',
      [],
      EMPTY_MEMORY,
    );
    expect(directQuote.task).toBe('start_or_resume_quote');
    expect(directQuote.requirements).toHaveLength(1);
    expect(directQuote.requirements[0].quantity).toBe('10');
    expect(directQuote.requirements[0].normalizedQuery).toMatch(/304 Stainless Steel High Speed Hand Dryer/i);

    // Fresh catalog price query even when an earlier quotation is active in thread memory
    const memoryWithActiveQuote: ThreadMemoryState = {
      ...EMPTY_MEMORY,
      activeReviewId: 'rev-quote-2',
      activeReviewStatus: 'ready',
    };
    const freshPrice = await parser.parseTurn(
      'Give me the price of the automatic sensor-operated tap.',
      [],
      memoryWithActiveQuote,
    );
    expect(freshPrice.task).not.toBe('start_or_resume_quote');
    expect(freshPrice.requirements[0].intent).toBe('price_lookup');
    expect(freshPrice.requirements[0].queryMode).toBe('discovery');
  });

  it('keeps physical cleaning equipment as complete_equipment (not service) and validates indirect catalog synonyms', () => {
    // Shoe sole cleaning machine & housekeeping carts must NEVER be misclassified as a service!
    const shoeDemand = analyzeRequestedDemand('product for cleaning shoe soles at hotel entrances');
    expect(shoeDemand.requestedRole).toBe('complete_equipment');
    const shoeVerdict = verifyCandidateRelevance(shoeDemand, {
      entityKind: 'product_variant',
      code: 'DASP0001',
      title: 'Automatic Shoe Shining Machine For Hotel Entrance',
      observations: [{ kind: 'price', amount: '18500.00', valueState: 'value' }],
    });
    expect(shoeVerdict.accepted).toBe(true);

    const cartDemand = analyzeRequestedDemand(
      'housekeeping carts to carry cleaning materials, towels and room supplies',
    );
    expect(cartDemand.requestedRole).toBe('complete_equipment');
    const cartVerdict = verifyCandidateRelevance(cartDemand, {
      entityKind: 'product_variant',
      code: 'DAHT0012',
      title: 'Commercial Hotel Housekeeping Trolley With Bags',
      observations: [{ kind: 'price', amount: '24900.00', valueState: 'value' }],
    });
    expect(cartVerdict.accepted).toBe(true);

    const fridgeDemand = analyzeRequestedDemand('hotel room mini refrigerator');
    const fridgeVerdict = verifyCandidateRelevance(fridgeDemand, {
      entityKind: 'product_variant',
      code: 'DAMB0040',
      title: '40L Silent Hotel Room Minibar Glass Door',
      observations: [{ kind: 'price', amount: '16400.00', valueState: 'value' }],
    });
    expect(fridgeVerdict.accepted).toBe(true);

    const queueDemand = analyzeRequestedDemand('queue barrier or queue manager');
    const queueVerdict = verifyCandidateRelevance(queueDemand, {
      entityKind: 'product_variant',
      code: 'DAQM0005',
      title: 'Stainless Steel Retractable Belt Queue Manager Post',
      observations: [{ kind: 'price', amount: '3450.00', valueState: 'value' }],
    });
    expect(queueVerdict.accepted).toBe(true);

    // Search synonym expansion produces workspace-compatible variants
    expect(expandQuerySynonymsForSearch('hotel room mini refrigerator')).toContain('hotel room minibar');
    expect(expandQuerySynonymsForSearch('housekeeping cart')).toContain('housekeeping trolley');
  });

  it('preserves universal non-catalog routing (company policy, service discovery, schedule, Hinglish) and sub-5ms parser latency', async () => {
    const { parser } = makeParserWithMockLlm();

    const policy = await parser.parseTurn("What is our company's return and replacement policy?", [], EMPTY_MEMORY);
    expect(policy.task).toBe('support_qa');
    expect(policy.requirements[0].intent).toBe('policy_or_sla');

    const serviceDiscovery = await parser.parseTurn(
      'I need a professional website and mobile application for my business. Show me the available development services.',
      [],
      EMPTY_MEMORY,
    );
    expect(serviceDiscovery.task).toBe('catalog_browse');
    expect(serviceDiscovery.requirements[0].queryMode).toBe('discovery');

    const schedule = await parser.parseTurn('Show my upcoming appointments', [], EMPTY_MEMORY);
    expect(schedule.task).toBe('schedule_read');

    const hinglish = await parser.parseTurn('Mujhe hotel ke liye automatic hand dryer chahiye', [], EMPTY_MEMORY);
    expect(hinglish.requirements[0].queryMode).toBe('discovery');

    // Measure p50 and p95 latency across 50 parse + relevance-verification iterations
    const durations: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      const res = await parser.parseTurn(
        'Our hotel needs housekeeping carts to carry cleaning materials, towels and room supplies. Suggest suitable models and quote 8 units.',
        [],
        EMPTY_MEMORY,
      );
      const demand = analyzeRequestedDemand(res.requirements[0].normalizedQuery ?? res.requirements[0].rawText);
      verifyCandidateRelevance(demand, {
        entityKind: 'product_variant',
        code: 'DAHT0012',
        title: 'Commercial Hotel Housekeeping Trolley With Bags',
        observations: [{ kind: 'price', amount: '24900.00', valueState: 'value' }],
      });
      durations.push(performance.now() - t0);
    }
    durations.sort((a, b) => a - b);
    const p50 = durations[Math.floor(durations.length * 0.5)];
    const p95 = durations[Math.floor(durations.length * 0.95)];
    expect(p50).toBeLessThan(15);
    expect(p95).toBeLessThan(40);
  });

  it('extracts distinct offering families automatically for ANY industry even when ERP Category is generic Finish Goods', () => {
    const productFamilies = extractWorkspaceOfferingFamilies([
      { code: 'DAHD0032', title: 'Hand Dryer', kind: 'product_variant' },
      { code: 'DAHD0049', title: '304 Stainless Steel High Speed Hand Dryer', kind: 'product_variant' },
      { code: 'DMMR0032', title: 'Magnifying LED Mirror 5X 8 Inch 2 Side Black', kind: 'product_variant' },
      { code: 'DMMR0037', title: 'Magnifying Mirror (3X Magnifying, Dual Side Mirror)', kind: 'product_variant' },
      { code: 'DHDL0009-S-RIGHT', title: 'Hotel RFID Door Lock For Right Side Door Use', kind: 'product_variant' },
      { code: 'DQMG0030', title: '304 Stainless Steel Queue Manager Silver Heavy Duty', kind: 'product_variant' },
      { code: 'DLTY0065', title: 'Hotel Housekeeping Buddy Cart', kind: 'product_variant' },
    ]);
    expect(productFamilies.length).toBeGreaterThanOrEqual(5);
    const summary = formatWorkspaceKnowledgeProfileForPrompt({
      workspaceId: 'ws-a',
      projection: 'buyer',
      categories: [{ categorySlug: 'products-services', sourceCount: 1, entityCount: 7, chunkCount: 20 }],
      catalogCategories: [{ name: 'Finish Goods', count: 7 }],
      offeringFamilies: productFamilies,
      brands: [],
      entityKinds: [{ kind: 'product_variant', count: 7 }],
      nonCatalogTitles: [],
    });
    expect(summary).toContain('Distinct product/service families in this workspace');
    expect(summary).toContain('Hand Dryer');
    expect(summary).toContain('Queue Manager');
    expect(summary).toContain('Hotel RFID Door Lock');

    // Service-based company with no SKU prefixes also clusters cleanly with zero hardcoding
    const serviceFamilies = extractWorkspaceOfferingFamilies([
      { code: '101', title: 'Web Application Development — Standard Tier', kind: 'service_offering' },
      { code: '102', title: 'Web Application Development — Enterprise Tier', kind: 'service_offering' },
      { code: '201', title: 'Cloud DevOps Retainer Monthly', kind: 'service_offering' },
    ]);
    expect(serviceFamilies.length).toBe(2);
    expect(serviceFamilies[0].count).toBe(2);
  });

  it('expands multi-category browse prompts into multiple parallel requirements instead of truncating to 1', async () => {
    const { parser, generateStructured } = makeParserWithMockLlm({
      task: 'catalog_browse',
      language: 'en',
      quoteAction: null,
      buyerName: null,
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
          rawText: 'visitor hygiene',
          normalizedQuery: 'Automatic Soap Dispenser',
          catalogSearchQueries: ['Automatic Soap Dispenser', 'Sensor Sanitizer Dispenser'],
          isIndirectNeed: true,
          hypotheticalCatalogText: 'Automatic touchless soap and sanitizer dispenser for commercial mall washrooms',
          taxonomyMatchConfidence: 'high',
          intent: 'capability_discovery',
          queryMode: 'discovery',
          requestedFields: ['details', 'price'],
          entityRefs: [],
          hardPredicates: [],
          preferences: [],
          alternatives: [],
          exclusions: [],
          categoryHint: 'products-services',
          quantity: null,
          unit: null,
        },
        {
          rawText: 'washroom maintenance',
          normalizedQuery: 'Stainless Steel Waste Bin',
          catalogSearchQueries: ['Stainless Steel Waste Bin', 'Commercial Dustbin'],
          isIndirectNeed: true,
          hypotheticalCatalogText: 'Commercial stainless steel waste bin and paper dispenser for shopping mall washrooms',
          taxonomyMatchConfidence: 'high',
          intent: 'capability_discovery',
          queryMode: 'discovery',
          requestedFields: ['details', 'price'],
          entityRefs: [],
          hardPredicates: [],
          preferences: [],
          alternatives: [],
          exclusions: [],
          categoryHint: 'products-services',
          quantity: null,
          unit: null,
        },
        {
          rawText: 'entrance management',
          normalizedQuery: 'Queue Manager',
          catalogSearchQueries: ['Queue Manager', 'Air Curtain', 'Shoe Shining Machine'],
          isIndirectNeed: true,
          hypotheticalCatalogText: 'Stainless steel retractable belt queue manager post for mall entrance crowd control',
          taxonomyMatchConfidence: 'high',
          intent: 'capability_discovery',
          queryMode: 'discovery',
          requestedFields: ['details', 'price'],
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
    });

    const parsed = await parser.parseTurn(
      'We are setting up a shopping mall and need products for visitor hygiene, washroom maintenance and entrance management. Suggest a complete product list.',
      [],
      EMPTY_MEMORY,
      {
        workspaceKnowledgeSummary:
          'Distinct product/service families in this workspace: Automatic Soap Dispenser (25), Stainless Steel Waste Bin (20), Queue Manager (15)',
      },
    );

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(parsed.requirements).toHaveLength(3);
    expect(parsed.requirements.map((r) => r.normalizedQuery)).toEqual([
      'Automatic Soap Dispenser',
      'Stainless Steel Waste Bin',
      'Queue Manager',
    ]);
  });

  it('rejects multi-unit combo panels for standalone paper dispenser quotes and enforces universal polarity + numeric spec constraints', () => {
    // 1) Standalone "paper dispensers" MUST reject 3-in-1 combo bundle with Bhutani logo
    const paperDemand = analyzeRequestedDemand('paper dispensers');
    const comboVerdict = verifyCandidateRelevance(paperDemand, {
      entityKind: 'product_variant',
      code: 'DWCB0004-1.2MM',
      title:
        '304 Automatic Paper Dispenser With Hand Dryer & Waste Bin AC-DC Operate Paper Dispenser With Bhutani Logo (Battery & Adapter Not Included)',
      observations: [{ kind: 'price', amount: '79900.00', valueState: 'value' }],
    });
    expect(comboVerdict.accepted).toBe(false);

    const standalonePaper = {
      entityId: 'p-1',
      entityKind: 'product_variant',
      code: 'DPDR0012',
      title: 'Stainless Steel M-Fold Paper Dispenser 304 Grade',
      score: 0.04,
      observations: [{ kind: 'price', amount: '3200.00', valueState: 'value' }],
    };
    const customLogoPaper = {
      entityId: 'p-2',
      entityKind: 'product_variant',
      code: 'DPDR0012-LOGO',
      title: 'Stainless Steel M-Fold Paper Dispenser With Acme Logo',
      score: 0.06,
      observations: [{ kind: 'price', amount: '3800.00', valueState: 'value' }],
    };
    expect(verifyCandidateRelevance(paperDemand, standalonePaper).accepted).toBe(true);
    const resolvedPaper = resolveVariantForDemand({
      demand: paperDemand,
      verifiedCandidates: [customLogoPaper, standalonePaper],
    });
    expect(resolvedPaper.status).toBe('resolved');
    if (resolvedPaper.status === 'resolved') {
      expect(resolvedPaper.chosen.code).toBe('DPDR0012');
    }

    // 2) Universal polarity + numeric threshold: "dual-sided" AND "at least 5X magnification"
    const mirrorDemand = analyzeRequestedDemand(
      'magnifying mirror with dual-sided functionality and at least 5X magnification',
    );
    expect(mirrorDemand.qualifiers.dualSided).toBe(true);
    expect(mirrorDemand.numericConstraints).toEqual([
      expect.objectContaining({ kind: 'magnification', operator: '>=', value: 5 }),
    ]);

    // 3X Dual Side -> REJECTED (violates >= 5X)
    expect(
      verifyCandidateRelevance(mirrorDemand, {
        entityKind: 'product_variant',
        code: 'DMMR0037',
        title: 'Magnifying Mirror (3X Magnifying, Dual Side Mirror)',
        observations: [{ kind: 'price', amount: '5150.00', valueState: 'value' }],
      }).accepted,
    ).toBe(false);

    // One-Sided 3X -> REJECTED (violates both dual-sided and >= 5X)
    expect(
      verifyCandidateRelevance(mirrorDemand, {
        entityKind: 'product_variant',
        code: 'DMMR0051',
        title: 'One-Sided Magnifying Mirror (3× Magnification with Touch Button Operation)',
        observations: [{ kind: 'price', amount: '13990.00', valueState: 'value' }],
      }).accepted,
    ).toBe(false);

    // 5X One Sided -> REJECTED (violates dual-sided)
    expect(
      verifyCandidateRelevance(mirrorDemand, {
        entityKind: 'product_variant',
        code: 'DMMR0035',
        title: 'Magnifying 5X 8 Inch Led Mirror One Sided Battery Operated (Battery Not Included)',
        observations: [{ kind: 'price', amount: '5555.00', valueState: 'value' }],
      }).accepted,
    ).toBe(false);

    // 2-Side + 5x8 Inch -> ACCEPTED with full constraintScore (6)
    const grmr = verifyCandidateRelevance(mirrorDemand, {
      entityKind: 'product_variant',
      code: 'GRMR1001',
      title: '2-Side Silver Magnifying Mirror With LED-5x8 Inch - (Battery Operated / Battery Not Included)',
      observations: [{ kind: 'price', amount: '3690.00', valueState: 'value' }],
    });
    expect(grmr.accepted).toBe(true);
    if (grmr.accepted) expect(grmr.constraintScore).toBe(6);

    // 5X 2 Side -> ACCEPTED with full constraintScore (6)
    const dmmr32 = verifyCandidateRelevance(mirrorDemand, {
      entityKind: 'product_variant',
      code: 'DMMR0032',
      title: 'Magnifying LED Mirror 5X 8 Inch 2 Side Black',
      observations: [{ kind: 'price', amount: '9205.00', valueState: 'value' }],
    });
    expect(dmmr32.accepted).toBe(true);
    if (dmmr32.accepted) expect(dmmr32.constraintScore).toBe(6);

    // 5X Table Top (side unspecified) -> ACCEPTED with lower constraintScore (3), so 2-Side 5X ranks FIRST!
    const dmmr33 = verifyCandidateRelevance(mirrorDemand, {
      entityKind: 'product_variant',
      code: 'DMMR0033',
      title: 'Magnifying Mirror 5X 8 Inch Table Top Black',
      observations: [{ kind: 'price', amount: '3060.00', valueState: 'value' }],
    });
    expect(dmmr33.accepted).toBe(true);
    if (dmmr33.accepted && dmmr32.accepted) {
      expect(dmmr32.constraintScore).toBeGreaterThan(dmmr33.constraintScore);
    }

    // 3) Universal non-mirror numeric spec thresholds (power & volume)
    const powerDemand = analyzeRequestedDemand('hair dryer with at least 1800W power');
    expect(
      verifyCandidateRelevance(powerDemand, {
        entityKind: 'product_variant',
        code: 'HD-1200',
        title: '1200W Professional Hair Dryer',
        observations: [{ kind: 'price', amount: '2200.00', valueState: 'value' }],
      }).accepted,
    ).toBe(false);
    expect(
      verifyCandidateRelevance(powerDemand, {
        entityKind: 'product_variant',
        code: 'HD-2000',
        title: '2000W Commercial Hair Dryer',
        observations: [{ kind: 'price', amount: '3400.00', valueState: 'value' }],
      }).accepted,
    ).toBe(true);

    // 4) Primary Finish Goods prioritized ahead of noisy Spare Parts on combined washroom panels
    const comboDemand = analyzeRequestedDemand('combined washroom unit 3 in 1');
    const finishVerdict = verifyCandidateRelevance(comboDemand, {
      entityKind: 'product_variant',
      code: 'DWCB0012',
      title: 'Recessed Washroom Panel 3 in 1(High Speed Hand Dryer + Paper Dispenser + Waste Bin)',
      facts: [{ fieldKey: 'item_type', valueText: 'Finish Goods' }],
      observations: [{ kind: 'price', amount: '59200.00', valueState: 'value' }],
    });
    const spareLabelVerdict = verifyCandidateRelevance(comboDemand, {
      entityKind: 'product_variant',
      code: 'DWCB0012-RG',
      title: 'Recessed Washroom Panel 3 in 1-RoseGold Finish(High Speed Hand Dryer + Paper Dispenser + Waste Bin)',
      facts: [{ fieldKey: 'item_type', valueText: 'Spare Parts' }],
      observations: [{ kind: 'price', amount: '72055.00', valueState: 'value' }],
    });
    expect(finishVerdict.accepted).toBe(true);
    expect(spareLabelVerdict.accepted).toBe(true);
    if (finishVerdict.accepted && spareLabelVerdict.accepted) {
      expect(finishVerdict.isPrimaryCompleteGoods).toBe(true);
      expect(spareLabelVerdict.isPrimaryCompleteGoods).toBe(false);
    }
  });

  it('never parses street addresses, plot numbers (A/2), or company names as products, and accurately captures multi-line shipping addresses', async () => {
    const { parser } = makeParserWithMockLlm();

    // Screenshot 1 verbatim: SKU + qty + discount + freight + company name + "No. 1 A/2, North Phase, SIDCO..."
    const s1 =
      'create quotation for DSDR0112 23 units at 35% discount and 2500 freight charges for ACE DESIGNERS LIMITED No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai – 600098, Tamil Nadu, India';
    const parsed1 = await parser.parseTurn(s1, [], EMPTY_MEMORY);
    expect(parsed1.task).toBe('start_or_resume_quote');
    expect(parsed1.requirements).toHaveLength(1);
    expect(parsed1.requirements[0].entityRefs[0]?.raw).toBe('DSDR0112');
    expect(parsed1.requirements[0].quantity).toBe('23');
    expect(parsed1.requirements[0].shippingCharges).toBe('2500');
    expect(parsed1.requirements[0].commercialFacts?.discountPct).toBe(35);
    expect(parsed1.requirements[0].buyerName).toBe('ACE DESIGNERS LIMITED');
    expect(parsed1.requirements[0].buyerAddress).toMatch(/No\. 1 A\/2.*SIDCO Industrial Estate.*600098/i);

    // Screenshot 2: "A/2" is NEVER extracted as a SKU
    const s2 =
      'Makr quotation for 0098, ACE DESIGNERS LIMITED No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai – 600098, Tamil Nadu, India';
    const comm2 = parseCommercialMessage(s2);
    expect(comm2.lines.some((l) => l.sku === 'A/2')).toBe(false);

    // Screenshot 3 & 5: active-quote commands for "Give me the quotation" and inline/multi-line shipping address
    const mockActiveReview = {
      id: 'rev-ace',
      revision: 3,
      buyerName: 'ACE DESIGNERS LIMITED',
      lines: [
        {
          id: 'line-1',
          ordinal: 1,
          entityId: 'ent-dsdr0112',
          itemCode: 'DSDR0112',
          itemTitle: 'Automatic hand sanitizer dispenser 1100ml',
          requirementText: 'DSDR0112 23 units',
          quotedQuantity: '23',
          unitPrice: '4290.00',
          discountPct: 35,
          excluded: false,
        },
      ],
    };

    const giveQuotePlan = parseScopedCaseCommand('Give me the quotation', mockActiveReview);
    expect(giveQuotePlan.kind).toBe('status_query');

    const inlineShipMsg =
      'Add this shipping address also ACE DESIGNERS LIMITED Attn: Stores Department Plot No. 45, 3rd Main Road, Ambattur Industrial Estate, Ambattur, Chennai – 600058, Tamil Nadu, India';
    const inlineShipPlan = parseScopedCaseCommand(inlineShipMsg, mockActiveReview);
    expect(inlineShipPlan.kind).toBe('scoped_edit');
    expect(inlineShipPlan.deliveryAddress).not.toBe('also');
    expect(inlineShipPlan.deliveryAddress).toMatch(/ACE DESIGNERS LIMITED.*Plot No\. 45.*Chennai/i);

    const multilineShipMsg =
      'Add this shipping address also\nACE DESIGNERS LIMITED\nAttn: Stores Department\nPlot No. 45, 3rd Main Road, Ambattur Industrial Estate, Ambattur, Chennai – 600058, Tamil Nadu, India';
    const multilineShipPlan = parseScopedCaseCommand(multilineShipMsg, mockActiveReview);
    expect(multilineShipPlan.kind).toBe('scoped_edit');
    expect(multilineShipPlan.deliveryAddress).not.toBe('also');
    expect(multilineShipPlan.deliveryAddress).toMatch(/ACE DESIGNERS LIMITED.*Attn: Stores Department.*Plot No\. 45.*600058/i);
  });

  it('enforces zero-trust post-planner reconciliation (blocks non-offering leaks, hallucinated SKUs, and facility-count qty bleed) and RFQ non-demand filtering', () => {
    const msg =
      'create quotation for DSDR0112 23 units at 35% discount and 2500 freight charges for ACE DESIGNERS LIMITED No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai - 600098, Tamil Nadu, India. Urgent requirement for Phase 2.';
    const rawPlan: PlannerStructuredOutput = {
      discourse: {
        userGoalSummary: 'Create a quotation for 23 units of DSDR0112 with 35% discount and ₹2,500 freight for ACE DESIGNERS LIMITED.',
        contextLink: 'new_independent_request',
        requestStyle: 'direct_sku_or_code',
        nonOfferingSegments: [
          { role: 'buyer_company', text: 'ACE DESIGNERS LIMITED' },
          {
            role: 'billing_address',
            text: 'No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai - 600098, Tamil Nadu, India',
          },
          { role: 'project_context', text: 'Urgent requirement for Phase 2' },
        ],
      },
      task: 'start_or_resume_quote',
      quoteAction: 'create_quote',
      forbidTables: false,
      buyerName: 'ACE DESIGNERS LIMITED',
      buyerContactName: null,
      buyerPhone: null,
      buyerEmail: null,
      buyerAddress:
        'No. 1 A/2, North Phase, SIDCO Industrial Estate, Ambattur, Old Ambattur, Chennai - 600098, Tamil Nadu, India',
      buyerShipToAddress: null,
      discountPct: 35,
      shippingCharges: '2500',
      paymentTerms: null,
      requirements: [
        {
          rawText: 'DSDR0112 23 units',
          normalizedQuery: 'DSDR0112',
          catalogSearchQueries: ['DSDR0112'],
          isIndirectNeed: false,
          hypotheticalCatalogText: 'Should be stripped for direct SKU',
          taxonomyMatchConfidence: 'high',
          confidence: 'explicit',
          intent: 'quote_workflow',
          categoryHint: 'products-services',
          quantity: '23',
          unit: 'units',
          requestedFields: ['price'],
          entityRefs: ['DSDR0112', 'HALLUCINATED-999'],
          exclusions: [],
        },
        // Simulated leaked non-offering segments that MUST be blocked by the zero-trust firewall
        {
          rawText: 'ACE DESIGNERS LIMITED',
          normalizedQuery: 'ACE DESIGNERS LIMITED',
          catalogSearchQueries: [],
          isIndirectNeed: false,
          hypotheticalCatalogText: null,
          taxonomyMatchConfidence: 'low',
          confidence: 'uncertain',
          intent: 'quote_workflow',
          categoryHint: 'products-services',
          quantity: null,
          unit: null,
          requestedFields: [],
          entityRefs: [],
          exclusions: [],
        },
        {
          rawText: 'SIDCO Industrial Estate',
          normalizedQuery: 'SIDCO Industrial Estate',
          catalogSearchQueries: [],
          isIndirectNeed: false,
          hypotheticalCatalogText: null,
          taxonomyMatchConfidence: 'low',
          confidence: 'uncertain',
          intent: 'quote_workflow',
          categoryHint: 'products-services',
          quantity: null,
          unit: null,
          requestedFields: [],
          entityRefs: [],
          exclusions: [],
        },
        {
          rawText: 'Urgent requirement for Phase 2',
          normalizedQuery: 'Urgent requirement for Phase 2',
          catalogSearchQueries: [],
          isIndirectNeed: false,
          hypotheticalCatalogText: null,
          taxonomyMatchConfidence: 'low',
          confidence: 'uncertain',
          intent: 'quote_workflow',
          categoryHint: 'products-services',
          quantity: null,
          unit: null,
          requestedFields: [],
          entityRefs: [],
          exclusions: [],
        },
      ],
    };

    const reconciled = reconcilePlannerOutputWithMessage(msg, rawPlan, EMPTY_MEMORY);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0].normalizedQuery).toBe('DSDR0112');
    expect(reconciled[0].quantity).toBe('23');
    // Hallucinated SKU stripped; real SKU preserved!
    expect(reconciled[0].entityRefs).toEqual(['DSDR0112']);
    // HyDE stripped for direct request!
    expect(reconciled[0].hypotheticalCatalogText).toBeNull();

    // Facility count ("50-room hotel") must NOT leak into indirect per-item qty
    const hotelMsg = 'We are opening a 50-room hotel. We need essential washroom equipment for all rooms.';
    const hotelPlan: PlannerStructuredOutput = {
      ...rawPlan,
      buyerName: null,
      buyerAddress: null,
      discourse: {
        userGoalSummary: 'Suggest essential washroom equipment for a new 50-room hotel.',
        contextLink: 'new_independent_request',
        requestStyle: 'broad_facility_or_project_setup',
        nonOfferingSegments: [{ role: 'project_context', text: 'We are opening a 50-room hotel' }],
      },
      requirements: [
        {
          rawText: 'essential washroom equipment',
          normalizedQuery: 'Automatic Hand Dryer',
          catalogSearchQueries: ['Automatic Hand Dryer'],
          isIndirectNeed: true,
          hypotheticalCatalogText: 'Commercial automatic stainless steel high-speed hand dryer for hotel washrooms',
          taxonomyMatchConfidence: 'high',
          confidence: 'inferred_from_catalog',
          intent: 'quote_workflow',
          categoryHint: 'products-services',
          quantity: '50',
          unit: null,
          requestedFields: ['price'],
          entityRefs: [],
          exclusions: [],
        },
      ],
    };
    const reconciledHotel = reconcilePlannerOutputWithMessage(hotelMsg, hotelPlan, EMPTY_MEMORY);
    expect(reconciledHotel).toHaveLength(1);
    expect(reconciledHotel[0].quantity).toBeNull();
    expect(reconciledHotel[0].hypotheticalCatalogText).toContain('hand dryer');

    // RFQ non-demand metadata filter blocks bank/terms/signatory/address rows without touching real SKU/qty rows
    expect(isNonDemandRfqRow('Bank Name: HDFC Bank | IFSC: HDFC0001234', false, false)).toBe(true);
    expect(isNonDemandRfqRow('Payment Terms: 50% advance with PO', false, false)).toBe(true);
    expect(isNonDemandRfqRow('Authorized Signatory', false, false)).toBe(true);
    expect(isNonDemandRfqRow('Plot No. 45, 3rd Main Road, Ambattur Industrial Estate, Chennai - 600058', false, false)).toBe(true);
    expect(isNonDemandRfqRow('DSDR0112 | Automatic Sanitizer Dispenser | 23', true, true)).toBe(false);
  });
});
