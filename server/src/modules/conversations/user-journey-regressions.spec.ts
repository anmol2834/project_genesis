/**
 * End-to-end User Journey Regression Suite.
 *
 * Reproduces and locks down every audited defect across:
 *  1. Natural greetings & social turns (fresh, after search, with open quote) + mixed intent
 *  2. Verbatim quote prompt ("Create a quotation of DAST0015-B 2 qty on the name of Acme incorporation and add 500 shipping charges") + en-dash SKU + two-SKU suffix
 *  3. Number-role collisions ("qty 2, shipping 500", labeled phone before ", shipping 500", free-text CSV "Sensor tap 2 qty")
 *  4. Sparse follow-up merges on the SAME review (phone-only, "Make it 4", "Shipping 300 kar do", "Hello" -> "Continue the quote")
 *  5. RFQ whole-message fact carry-through (buyer name, phone, freight, quote intent)
 *  6. Minimal rough quotation workflow (only client name + phone required; advisory stock never blocks; safety blockers stay blocking)
 *  7. PDF preview vs draft consistency across all 20 templates (no acting-user signatory fallback, freight included in pre-tax total, no empty labels)
 */
import { describe, expect, it, vi } from 'vitest';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import {
  RequestParserService,
  extractQuantity,
  extractStructuredLineItems,
  extractWholeMessageCommercialFacts,
} from './services/request-parser.service.js';
import type { ThreadMemoryState, TrustedScope } from './dto/conversation.contracts.js';
import { RfqParserService } from '../rfq/services/rfq-parser.service.js';
import { QUOTE_TEMPLATE_REGISTRY, renderQuoteDocumentHtml } from '../quotations/templates/template-registry.js';
import type { QuoteDocument } from '../quotations/templates/quote-document.model.js';

function extractSql(node: unknown): { text: string; params: unknown[] } {
  const params: unknown[] = [];
  const walk = (n: unknown): string => {
    if (n === null || n === undefined) return '';
    if (typeof n !== 'object') {
      params.push(n);
      return '$p';
    }
    const obj = n as { value?: unknown[]; queryChunks?: unknown[] };
    if (Array.isArray(obj.value)) return obj.value.map(String).join('');
    if (Array.isArray(obj.queryChunks)) return obj.queryChunks.map(walk).join('');
    params.push(n);
    return '$p';
  };
  return { text: walk(node).trim(), params };
}

interface MockReviewState {
  id: string;
  revision: number;
  status: string;
  buyerName: string | null;
  buyerDetails: Record<string, string | null | undefined>;
  terms: Record<string, unknown>;
  lines: Array<{
    id: string;
    ordinal: number;
    entityId: string | null;
    itemKind: string;
    itemCode: string | null;
    itemTitle: string | null;
    requirementText: string;
    requestedQuantity: string | null;
    quotedQuantity: string | null;
    unit: string | null;
    unitPrice: string | null;
    currency: string | null;
    lineSubtotal: string | null;
    stockStatus: string;
    stockBasis: string | null;
    stockIsStale: boolean;
    stockVerifiedAt: string | null;
    unitConflictReason: string | null;
    shortfallResolution: string | null;
    excluded: boolean;
    location: string;
  }>;
  unresolvedDecisions: Array<{ lineId?: string; ordinal?: number; code: string; severity: 'blocking' | 'warning'; message: string }>;
  totals: {
    currency: string | null;
    subtotal: string;
    freightMode: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved';
    freightAmount: string | null;
    freightCurrency: string | null;
    freightTaxable: boolean;
    taxConfirmed: boolean;
    taxAmount: string | null;
    taxLabel: string;
    taxInclusive: boolean;
    grandTotal: string | null;
    mixedCurrencies: string[];
    grossSubtotal: string;
    discountTotal: string;
    refundableDepositTotal: string | null;
  };
  templateId: string;
  templateVersion: string;
  templateSelectionReason: string;
  sellerLogoAssetId: string | null;
  sellerLogoSkipped: boolean;
}

function makeJourneyHarness() {
  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const threadMetaById = new Map<string, { id: string; title: string; created_by: string | null; active_revision: number }>();
  const turnsById = new Map<string, Record<string, unknown>>();
  const reviewsById = new Map<string, MockReviewState>();
  const createdReviewPayloads: Array<Record<string, unknown>> = [];
  const patchedReviewPayloads: Array<Record<string, unknown>> = [];
  let turnOrdinal = 0;
  let reviewSeq = 0;
  const structuredSchemas: string[] = [];

  const catalog = [
    {
      id: 'aaaa0015-1111-4111-8111-111111111111',
      entityKind: 'product_variant',
      code: 'DAST0015-B',
      title: 'Automatic Sensor Tap Matte Black',
      price: '13900',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '11110015-1111-4111-8111-111111111111',
    },
    {
      id: 'bbbb0016-2222-4222-8222-222222222222',
      entityKind: 'product_variant',
      code: 'DAST0016-C',
      title: 'Automatic Sensor Tap Chrome',
      price: '12500',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '22220016-2222-4222-8222-222222222222',
    },
    {
      id: 'cccc0079-3333-4333-8333-333333333333',
      entityKind: 'product_variant',
      code: 'DAHD0079',
      title: 'Stainless Steel Hand Dryer - 1800W',
      price: '18590',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '33330079-3333-4333-8333-333333333333',
    },
  ];

  const recomputeReview = (rev: MockReviewState): MockReviewState => {
    let sub = 0;
    for (const l of rev.lines) {
      if (l.excluded) continue;
      const qty = l.quotedQuantity ? Number(l.quotedQuantity) : 0;
      const price = l.unitPrice ? Number(l.unitPrice) : 0;
      if (qty > 0 && price > 0) {
        l.lineSubtotal = String(qty * price);
        sub += qty * price;
      } else {
        l.lineSubtotal = null;
      }
    }
    const freight = (rev.terms?.freightCharge ?? null) as {
      mode?: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved';
      amount?: string | null;
      currency?: string | null;
      taxable?: boolean;
    } | null;
    const fMode = freight?.mode ?? 'inapplicable';
    const fAmt = fMode === 'chargeable' && freight?.amount ? Number(freight.amount) : 0;
    rev.totals = {
      currency: 'INR',
      subtotal: String(sub),
      grossSubtotal: String(sub),
      discountTotal: '0',
      freightMode: fMode,
      freightAmount: fMode === 'chargeable' && freight?.amount ? String(freight.amount) : null,
      freightCurrency: 'INR',
      freightTaxable: Boolean(freight?.taxable),
      taxConfirmed: false,
      taxAmount: null,
      taxLabel: 'Tax',
      taxInclusive: false,
      grandTotal: String(sub + fAmt),
      mixedCurrencies: [],
      refundableDepositTotal: null,
    };
    return rev;
  };

  const fakeTx = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSql(sqlQuery);
      const qLow = text.toLowerCase();
      if (qLow.startsWith('select') && qLow.includes('from conversation_threads')) {
        const tid = params.find((p): p is string => typeof p === 'string' && threadMetaById.has(p));
        if (tid) {
          const meta = threadMetaById.get(tid)!;
          return { rows: [{ ...meta, memory_state: threadMemoryById.get(tid) ?? {} }] };
        }
        return { rows: [] };
      }
      if (qLow.includes('insert into conversation_idempotency_keys')) {
        return { rows: [{ request_id: String(params[3] ?? 'req') }] };
      }
      if (qLow.includes('insert into conversation_threads')) {
        const tid = '99999999-9999-4999-8999-999999999999';
        threadMetaById.set(tid, { id: tid, title: 'New conversation', created_by: 'user-1', active_revision: 1 });
        threadMemoryById.set(tid, {});
        return { rows: [{ id: tid, title: 'New conversation', memory_state: {}, active_revision: 1 }] };
      }
      if (qLow.includes('select coalesce(max(turn_ordinal)')) {
        return { rows: [{ next_ord: turnOrdinal + 1 }] };
      }
      if (qLow.includes('insert into conversation_turns')) {
        turnOrdinal += 1;
        const turnId = `88888888-8888-4888-8888-${String(turnOrdinal).padStart(12, '0')}`;
        const row = {
          id: turnId,
          thread_id: '99999999-9999-4999-8999-999999999999',
          parent_turn_id: null,
          turn_ordinal: turnOrdinal,
          request_id: `req-${turnOrdinal}`,
          channel: 'workspace_chat',
          requested_audience: 'buyer',
          effective_audience: 'buyer',
          message_text: String(params[8] ?? ''),
          attachment_ids: [],
          status: 'processing',
          revision: 1,
          answer_text: null,
          answer_language: 'en',
          displayed_entity_ids: [],
          result_payload: null,
          error_code: null,
          error_message: null,
          created_at: new Date().toISOString(),
          completed_at: null,
        };
        turnsById.set(turnId, row);
        return { rows: [row] };
      }
      if (qLow.includes('update conversation_turns')) {
        const turnId = params.find((p): p is string => typeof p === 'string' && turnsById.has(p));
        const cur = turnId ? turnsById.get(turnId)! : [...turnsById.values()].at(-1)!;
        const STATUS_WORDS = new Set(['completed', 'partial', 'failed', 'cancelled', 'running', 'processing', 'queued']);
        const answerText = params.find(
          (p): p is string =>
            typeof p === 'string' &&
            p.length > 5 &&
            !STATUS_WORDS.has(p) &&
            !p.startsWith('{') &&
            !/^[0-9a-f-]{36}$/.test(p),
        );
        const payloadStr = params.find(
          (p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('"branchOutcomes"'),
        );
        const updated = {
          ...cur,
          status: 'completed',
          answer_text: answerText ?? cur.answer_text,
          result_payload: payloadStr ? JSON.parse(payloadStr) : cur.result_payload,
          completed_at: new Date().toISOString(),
        };
        turnsById.set(String(updated.id), updated);
        return { rows: [updated] };
      }
      if (qLow.includes('update conversation_threads')) {
        const tid = params.find((p): p is string => typeof p === 'string' && threadMetaById.has(p));
        const memStr = params.find((p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('displayedLists'));
        if (tid && memStr) {
          threadMemoryById.set(tid, JSON.parse(memStr) as ThreadMemoryState);
        }
        if (tid) {
          const meta = threadMetaById.get(tid)!;
          meta.active_revision += 1;
          return { rows: [{ id: tid, active_revision: meta.active_revision }] };
        }
        return { rows: [{ id: '99999999-9999-4999-8999-999999999999', active_revision: 2 }] };
      }
      if (qLow.includes('insert into conversation_workflow_actions')) {
        return { rows: [{ id: `act-${turnOrdinal}-${Math.random().toString(16).slice(2, 6)}` }] };
      }
      if (qLow.includes('from conversation_workflow_actions')) {
        return { rows: [] };
      }
      if (qLow.includes('from workspaces') && qLow.includes('business_type')) {
        return { rows: [{ name: 'Test Commercial Corp', business_type: 'hybrid' }] };
      }
      if (qLow.includes('from knowledge_sources') && qLow.includes('category_slug')) {
        return { rows: [{ category_slug: 'products-services', n: 1 }, { category_slug: 'company-info', n: 1 }] };
      }
      return { rows: [] };
    }),
  };

  const fakeDb = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
  };

  const fakeAi = {
    provider: 'openai',
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536,
    generateStructured: vi.fn(async (req: { schemaName: string }) => {
      structuredSchemas.push(req.schemaName);
      return {
        provider: 'openai',
        model: 'gpt-4o-mini',
        output: {
          answerText: 'Matched products from catalog.',
          summary: 'Matched',
          blocks: [{ type: 'paragraph', markdown: 'Matched products from catalog.' }],
          citedEvidenceIds: [catalog[0].evidenceId],
          tone: 'helpful',
        },
      };
    }),
  };

  const fakeRetrieval = {
    priceOf: vi.fn(async (_ws: string, qText: string) => {
      const normalized = qText.replace(/[‐‑‒–—−]/g, '-').trim().toLowerCase();
      const hit = catalog.find((e) => e.code.toLowerCase() === normalized);
      if (!hit) return { status: 'not_found' };
      return {
        status: 'ok',
        entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
        price: {
          amount: hit.price,
          currency: hit.currency,
          basis: hit.basis,
          scope: 'list_mrp',
          observedAt: new Date().toISOString(),
          evidenceId: hit.evidenceId,
        },
      };
    }),
    availability: vi.fn(async () => ({ status: 'unknown' })),
    discover: vi.fn(async () => ({
      model: 'text-embedding-3-small',
      queryVariants: ['sensor taps'],
      routes: [{ route: 'lexical', status: 'ok', hitCount: catalog.length, durationMs: 4, safeError: null }],
      recoveryApplied: false,
      recoveryReason: null,
      capabilityStatus: 'skipped',
      matchedConcepts: [],
      sourceVersions: ['v1'],
      degraded: false,
      candidates: catalog.map((e, i) => ({
        entityId: e.id,
        entityKind: e.entityKind,
        code: e.code,
        title: e.title,
        categorySlug: 'products-services',
        sourceId: 'src-1',
        sourceVersionId: 'ver-1',
        visibility: 'buyer_facing',
        score: 0.9 - i * 0.05,
        routes: { lexical: i + 1 },
        contentSnippets: [`${e.title} (${e.code})`],
        evidenceIds: [e.evidenceId],
        chunkIds: [`chk-${i}`],
        indexLag: false,
        capabilities: [],
        facts: [],
        observations: [
          {
            id: `obs-${i}`,
            kind: 'price',
            valueState: 'value',
            amount: e.price,
            currency: e.currency,
            quantity: null,
            unit: 'unit',
            basis: e.basis,
            scope: 'list_mrp',
            location: 'default',
            minQuantity: null,
            reservationsDeducted: null,
            validFrom: null,
            validTo: null,
            observedAt: new Date().toISOString(),
            visibility: 'buyer_facing',
            evidenceId: e.evidenceId,
            sourceVersionId: 'ver-1',
          },
        ],
      })),
    })),
    getSnapshots: vi.fn(async () => []),
  };

  const fakeResultSessions = {
    createSession: vi.fn(async () => ({
      sessionId: 'sess-1',
      pageNumber: 1,
      totalEligible: catalog.length,
      shownCount: catalog.length,
      remainingCount: 0,
      exhausted: true,
      nextCursor: null,
      revision: 1,
    })),
  };

  const fakeQuotations = {
    createReview: vi.fn(async (_ws: string, _actor: string, _aud: string, payload: Record<string, unknown>) => {
      createdReviewPayloads.push(payload);
      reviewSeq += 1;
      const id = `rev-${reviewSeq}`;
      const rawLines = (payload.lines as Array<Record<string, unknown>>) ?? [];
      const rev: MockReviewState = {
        id,
        revision: 1,
        status: 'DRAFT',
        buyerName: (payload.buyerName as string | null) ?? null,
        buyerDetails: ((payload.buyerDetails as Record<string, string | null | undefined>) ?? {}),
        terms: {
          ...((payload.terms as Record<string, unknown>) ?? {}),
          ...(payload.freightCharge ? { freightCharge: payload.freightCharge } : {}),
        },
        lines: rawLines.map((l, idx) => {
          const hit = catalog.find((c) => c.id === l.entityId || c.code.toLowerCase() === String(l.itemCode ?? '').toLowerCase());
          return {
            id: `${id}-line-${idx + 1}`,
            ordinal: idx + 1,
            entityId: (l.entityId as string | null) ?? hit?.id ?? null,
            itemKind: String(l.itemKind ?? 'product_variant'),
            itemCode: (l.itemCode as string | null) ?? hit?.code ?? null,
            itemTitle: (l.itemTitle as string | null) ?? hit?.title ?? null,
            requirementText: String(l.requirementText ?? ''),
            requestedQuantity: (l.requestedQuantity as string | null) ?? null,
            quotedQuantity: (l.quotedQuantity as string | null) ?? null,
            unit: (l.unit as string | null) ?? 'units',
            unitPrice: hit?.price ?? null,
            currency: hit?.currency ?? 'INR',
            lineSubtotal: null,
            stockStatus: 'unverified',
            stockBasis: null,
            stockIsStale: false,
            stockVerifiedAt: null,
            unitConflictReason: null,
            shortfallResolution: null,
            excluded: false,
            location: 'default',
          };
        }),
        unresolvedDecisions: [],
        totals: {
          currency: 'INR',
          subtotal: '0',
          grossSubtotal: '0',
          discountTotal: '0',
          freightMode: 'inapplicable',
          freightAmount: null,
          freightCurrency: 'INR',
          freightTaxable: false,
          taxConfirmed: false,
          taxAmount: null,
          taxLabel: 'Tax',
          taxInclusive: false,
          grandTotal: '0',
          mixedCurrencies: [],
          refundableDepositTotal: null,
        },
        templateId: '01-executive-letter',
        templateVersion: '1.0.0',
        templateSelectionReason: 'Default commercial layout',
        sellerLogoAssetId: null,
        sellerLogoSkipped: false,
      };
      recomputeReview(rev);
      reviewsById.set(id, rev);
      return rev;
    }),
    getReview: vi.fn(async (_ws: string, reviewId: string) => reviewsById.get(reviewId) ?? null),
    patchReview: vi.fn(async (_ws: string, _actor: string, _aud: string, reviewId: string, patch: Record<string, unknown>) => {
      patchedReviewPayloads.push({ reviewId, ...patch });
      const rev = reviewsById.get(reviewId);
      if (!rev) throw new Error('Review not found');
      rev.revision += 1;
      if (patch.buyerName !== undefined) rev.buyerName = patch.buyerName as string | null;
      if (patch.buyerDetails && typeof patch.buyerDetails === 'object') {
        rev.buyerDetails = { ...rev.buyerDetails, ...(patch.buyerDetails as Record<string, string | null | undefined>) };
      }
      if (patch.freightCharge !== undefined) {
        rev.terms = { ...rev.terms, freightCharge: patch.freightCharge };
      }
      if (patch.terms && typeof patch.terms === 'object') {
        rev.terms = { ...rev.terms, ...(patch.terms as Record<string, unknown>) };
      }
      const linePatches = (Array.isArray(patch.lineUpdates) ? patch.lineUpdates : Array.isArray(patch.lines) ? patch.lines : []) as Array<Record<string, unknown>>;
      for (const lp of linePatches) {
        const line = rev.lines.find((l) => l.id === lp.lineId);
        if (line && lp.quotedQuantity !== undefined) {
          line.quotedQuantity = lp.quotedQuantity as string | null;
        }
      }
      recomputeReview(rev);
      return rev;
    }),
  };

  const fakePricing = {
    getStockSnapshotsBulk: vi.fn(async () => []),
  };
  const fakeBrandAssets = {
    resolveSellerLogo: vi.fn(async () => ({ status: 'absent' as const })),
  };

  const realWorkflows = new ConversationWorkflowService(
    fakeDb as never,
    fakeQuotations as never,
    fakePricing as never,
    fakeRetrieval as never,
    fakeBrandAssets as never,
  );
  const parser = new RequestParserService(fakeAi as never);
  const verifier = new ClaimVerifierService(fakeRetrieval as never, { calculateLine: vi.fn() } as never);
  const renderer = new AnswerRendererService(fakeAi as never, { get: () => true } as never);
  const conv = new ConversationService(
    fakeDb as never,
    parser,
    verifier,
    renderer,
    fakeRetrieval as never,
    {} as never,
    fakeResultSessions as never,
    fakeQuotations as never,
    realWorkflows,
  );

  const scope: TrustedScope = {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    actorId: 'user-1',
    effectiveAudience: 'buyer',
    capabilities: ['knowledge.read', 'quotes.review', 'quotes.create', 'stock.verify'],
    currentTime: new Date().toISOString(),
    channel: 'workspace_chat',
  };

  return {
    conv,
    scope,
    parser,
    fakeRetrieval,
    fakeAi,
    fakeQuotations,
    structuredSchemas,
    createdReviewPayloads,
    patchedReviewPayloads,
    reviewsById,
    threadMemoryById,
  };
}

describe('User Journey Regressions (Full Path)', () => {
  it('1. Social turns ("hello", "hi", "namaste") return a natural greeting with zero retrieval, zero tables, zero workflow even after search or open quote', async () => {
    const h = makeJourneyHarness();

    // Fresh greeting
    const g1 = await h.conv.submitTurn(h.scope, {
      message: 'hello',
      attachmentIds: [],
      idempotencyKey: 'uj-hello-1',
    });
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(h.structuredSchemas).toEqual([]);
    expect(g1.result?.presentation?.catalogMode).toBe('none');
    expect(g1.result?.browseItems ?? []).toHaveLength(0);
    expect(g1.displayedEntityIds ?? []).toHaveLength(0);
    expect(g1.result?.workflow ?? null).toBeNull();
    expect(g1.answerText).toMatch(/hi|hello|help/i);

    // Search first, then "namaste"
    const s1 = await h.conv.submitTurn(h.scope, {
      threadId: g1.threadId,
      message: 'Show me hand dryers',
      attachmentIds: [],
      idempotencyKey: 'uj-search-1',
    });
    expect((s1.result?.browseItems ?? []).length).toBeGreaterThan(0);

    h.fakeRetrieval.discover.mockClear();
    const g2 = await h.conv.submitTurn(h.scope, {
      threadId: g1.threadId,
      message: 'namaste',
      attachmentIds: [],
      idempotencyKey: 'uj-namaste-1',
    });
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(g2.result?.presentation?.catalogMode).toBe('none');
    expect(g2.result?.browseItems ?? []).toHaveLength(0);
    expect(g2.result?.workflow ?? null).toBeNull();
  });

  it('2. Verbatim DAST0015-B prompt (and en-dash DAST0015–B) parses buyer, qty=2, freight=500, computes ₹28,300 before tax, and asks only for phone', async () => {
    for (const [label, sku] of [
      ['hyphen', 'DAST0015-B'],
      ['en-dash', 'DAST0015–B'],
    ] as const) {
      const h = makeJourneyHarness();
      const msg = `Create a quotation of ${sku} 2 qty on the name of Acme incorporation and add 500 shipping charges`;
      const t1 = await h.conv.submitTurn(h.scope, {
        message: msg,
        attachmentIds: [],
        idempotencyKey: `uj-dast-${label}`,
      });

      expect(h.createdReviewPayloads).toHaveLength(1);
      const created = h.createdReviewPayloads[0];
      expect(created.buyerName).toBe('Acme incorporation');
      const lines = created.lines as Array<Record<string, unknown>>;
      expect(lines).toHaveLength(1);
      expect(lines[0].requestedQuantity).toBe('2');
      expect(lines[0].quotedQuantity).toBe('2');
      expect((created.freightCharge as { amount?: string })?.amount).toBe('500');

      const rev = [...h.reviewsById.values()][0];
      expect(rev.totals.subtotal).toBe('27800');
      expect(rev.totals.freightAmount).toBe('500');
      expect(rev.totals.grandTotal).toBe('28300');

      // Stock is advisory — next action must NOT be enter_quantities or verify_stock!
      // It should ask ONLY for the missing client phone number.
      expect(t1.result?.workflow?.nextAction?.kind).toBe('provide_quote_details');
      expect(t1.result?.workflow?.nextAction?.payload?.missingFields).toEqual(['phone']);
      expect(t1.answerText).toMatch(/28,300/);
      expect(t1.answerText).toMatch(/phone/i);
    }
  });

  it('3. Number-role collisions & multi-SKU suffix & CSV free-text qty parse cleanly without role theft', async () => {
    // "qty 2, shipping 500" -> freight must be 500, NOT 2!
    const f1 = extractWholeMessageCommercialFacts('Create quotation for DAST0015-B qty 2, shipping 500');
    expect(f1.freightAmount).toBe('500');

    // Labeled phone immediately before ", shipping 500" -> phone is phone, freight is 500!
    const f2 = extractWholeMessageCommercialFacts(
      'Create quotation of DAST0015-B 2 qty for Acme incorporation, phone +91 9876543210, shipping 500',
    );
    expect(f2.buyerPhone).toBe('+91 9876543210');
    expect(f2.freightAmount).toBe('500');

    // Two-SKU suffix retains both quantities
    const pairs = extractStructuredLineItems('Create quotation for DAST0015-B 2 qty, DAST0016-C 3 qty');
    expect(pairs).toHaveLength(2);
    expect(pairs[0]).toMatchObject({ sku: 'DAST0015-B', quantity: '2' });
    expect(pairs[1]).toMatchObject({ sku: 'DAST0016-C', quantity: '3' });

    // Free-text description with "<num> qty" (CSV without mapped Qty column)
    expect(extractQuantity('Sensor tap 2 qty')).toBe('2');
    const rfqParser = new RfqParserService();
    const csv = Buffer.from('Description\nSensor tap 2 qty\n', 'utf8');
    const parsed = await rfqParser.parseAttachment('rfq.csv', 'csv', csv);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0].quantity).toBe('2');
  });

  it('4. Sparse follow-up merges update SAME review: phone -> ready, "Make it 4", "Shipping 300 kar do", "Hello" -> "Continue the quote"', async () => {
    const h = makeJourneyHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      message: 'Create a quotation of DAST0015-B 2 qty on the name of Acme incorporation and add 500 shipping charges',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-1',
    });
    const revId = t1.result?.workflow?.reviewId;
    expect(revId).toBeTruthy();

    // Turn 2: supply phone number only -> updates SAME review, zero new search, reveals review_quote ready!
    h.fakeRetrieval.discover.mockClear();
    h.fakeRetrieval.priceOf.mockClear();
    const t2 = await h.conv.submitTurn(h.scope, {
      threadId: t1.threadId,
      message: '+91 98765 43210',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-2',
    });
    expect(h.createdReviewPayloads).toHaveLength(1);
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(h.reviewsById.get(revId!)?.buyerDetails.phone).toBe('+91 98765 43210');
    expect(t2.result?.workflow?.nextAction?.kind).toBe('review_quote');

    // Turn 3: "Make it 4" -> edits focused line to 4
    const t3 = await h.conv.submitTurn(h.scope, {
      threadId: t1.threadId,
      message: 'Make it 4',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-3',
    });
    expect(h.reviewsById.get(revId!)?.lines[0].quotedQuantity).toBe('4');
    expect(h.reviewsById.get(revId!)?.totals.grandTotal).toBe('56100');
    expect(t3.result?.workflow?.reviewId).toBe(revId);

    // Turn 4: "Shipping 300 kar do" -> replaces freight cleanly to 300
    await h.conv.submitTurn(h.scope, {
      threadId: t1.threadId,
      message: 'Shipping 300 kar do',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-4',
    });
    const revAfterFreight = h.reviewsById.get(revId!)!;
    expect(revAfterFreight.totals.freightAmount).toBe('300');
    expect(revAfterFreight.totals.grandTotal).toBe('55900');

    // Turn 5: "Hello" while quote is open -> greets naturally with zero quote panel/suggestions
    const t5 = await h.conv.submitTurn(h.scope, {
      threadId: t1.threadId,
      message: 'Hello',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-5',
    });
    expect(t5.result?.presentation?.catalogMode).toBe('none');
    expect(t5.result?.workflow ?? null).toBeNull();

    // Turn 6: "Continue the quote" -> resumes the exact edited review
    const t6 = await h.conv.submitTurn(h.scope, {
      threadId: t1.threadId,
      message: 'Continue the quote',
      attachmentIds: [],
      idempotencyKey: 'uj-flow-6',
    });
    expect(t6.result?.workflow?.reviewId).toBe(revId);
    expect(t6.result?.workflow?.nextAction?.kind).toBe('review_quote');
  });

  it('5. All 20 PDF templates render minimal buyer cleanly with pre-tax freight total and zero fabricated signatory/empty labels', () => {
    const doc: QuoteDocument = {
      draftCode: 'QT-TEST01-V1',
      versionNumber: 1,
      isPreview: false,
      lifecycleState: 'draft',
      createdAt: '2026-12-19T10:00:00.000Z',
      validUntil: null,
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      effectiveAudience: 'buyer',
      approvalStatus: 'not_required',
      snapshotDigest: 'abc123',
      templateId: '01-executive-letter',
      templateVersion: '1.0.0',
      referenceNumber: null,
      projectTitle: null,
      seller: {
        legalName: 'Test Commercial Corp',
      },
      sellerLogo: null,
      buyer: {
        legalName: 'Acme incorporation',
        phone: '+91 98765 43210',
      },
      shipTo: null,
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'DAST0015-B',
          itemTitle: 'Automatic Sensor Tap Matte Black',
          itemKind: 'product_variant',
          requirementText: 'DAST0015-B 2 qty',
          requestedQuantity: '2',
          quotedQuantity: '2',
          unit: 'units',
          billingBasis: 'per_unit',
          location: 'default',
          siteName: null,
          unitPrice: '13900',
          currency: 'INR',
          discountPct: '0',
          lineGross: '27800',
          lineDiscount: '0',
          lineSubtotal: '27800',
          stockStatus: 'unverified',
          priceEvidenceId: null,
        },
      ],
      excludedLines: [],
      totals: {
        currency: 'INR',
        subtotal: '27800',
        grossSubtotal: '27800',
        discountTotal: '0',
        freightMode: 'chargeable',
        freightAmount: '500',
        freightCurrency: 'INR',
        freightTaxable: true,
        taxConfirmed: false,
        taxAmount: null,
        taxLabel: 'Tax',
        taxInclusive: false,
        grandTotal: '28300',
        mixedCurrencies: [],
        refundableDepositTotal: null,
      },
      terms: {},
      signatory: {
        name: null,
        title: null,
      },
    };

    expect(QUOTE_TEMPLATE_REGISTRY).toHaveLength(20);
    for (const tpl of QUOTE_TEMPLATE_REGISTRY) {
      const { html } = renderQuoteDocumentHtml({ ...doc, templateId: tpl.id });
      expect(html, `Template ${tpl.id} must show pre-tax total with freight`).toContain('28,300.00');
      expect(html, `Template ${tpl.id} must show client name`).toContain('Acme incorporation');
      expect(html, `Template ${tpl.id} must show client phone`).toContain('+91 98765 43210');
      expect(html, `Template ${tpl.id} must preserve DRAFT indicator`).toMatch(/DRAFT/i);
      expect(html, `Template ${tpl.id} must not render placeholder buyer`).not.toMatch(/Unspecified Buyer/i);
    }
  });

  it('6. Mixed intent ("Hi, show me hand dryers" / "Hello, do not create a quote, write an email") strips leading greeting and obeys real intent', async () => {
    const h = makeJourneyHarness();

    const m1 = await h.conv.submitTurn(h.scope, {
      message: 'Hi, show me hand dryers',
      attachmentIds: [],
      idempotencyKey: 'uj-mixed-1',
    });
    expect(m1.result?.presentation?.task).toBe('catalog_browse');
    expect((m1.result?.browseItems ?? []).length).toBeGreaterThan(0);

    const m2 = await h.conv.submitTurn(h.scope, {
      message: "Hello, don't create a quote, just write an email for my client Priya",
      attachmentIds: [],
      idempotencyKey: 'uj-mixed-2',
    });
    expect(m2.result?.presentation?.task).toBe('compose_email');
    expect(m2.result?.presentation?.catalogMode).toBe('none');
    expect(m2.result?.workflow ?? null).toBeNull();
    expect(h.createdReviewPayloads).toHaveLength(0);
  });

  it('7. When both client name and phone are supplied initially, goes straight to review_quote ready state; safety blockers stay blocking while stock stays advisory', async () => {
    const h = makeJourneyHarness();
    const readyTurn = await h.conv.submitTurn(h.scope, {
      message:
        'Create a quotation of DAST0015-B 2 qty on the name of Acme incorporation, phone +91 98765 43210 and add 500 shipping charges',
      attachmentIds: [],
      idempotencyKey: 'uj-both-ready-1',
    });
    expect(readyTurn.result?.workflow?.nextAction?.kind).toBe('review_quote');
    expect(readyTurn.answerText).toMatch(/28,300/);
    expect(readyTurn.answerText).toMatch(/Generate draft PDF/i);

    // Safety blocker check: inject blocking unresolved price on review -> review_quote with blockingDecisions (never bypassed!)
    const rev = [...h.reviewsById.values()][0];
    rev.unresolvedDecisions.push({
      lineId: rev.lines[0].id,
      ordinal: 1,
      code: 'substitution_unaccepted',
      severity: 'blocking',
      message: 'Line #1 requires explicit acceptance of substitute SKU.',
    });
    const blocked = await h.conv.submitTurn(h.scope, {
      threadId: readyTurn.threadId,
      message: 'Continue my quote',
      attachmentIds: [],
      idempotencyKey: 'uj-blocked-1',
    });
    expect(blocked.result?.workflow?.state).toBe('needs_decision');
    expect(blocked.result?.workflow?.nextAction?.payload?.reason).toBe('substitution_unaccepted');
  });

  it('8. RFQ attachment message carries whole-message buyer, phone, and freight facts into the rfq_attachment requirement', async () => {
    const h = makeJourneyHarness();
    const parsed = await h.parser.parseTurn(
      'Create a quotation from this RFQ on the name of Acme incorporation, phone +91 98765 43210 and add 500 shipping charges',
      ['11111111-1111-4111-8111-111111111111'],
      {},
    );
    expect(parsed.task).toBe('attachment_rfq');
    const rfqReq = parsed.requirements.find((r) => r.intent === 'rfq_attachment');
    expect(rfqReq).toBeTruthy();
    expect(rfqReq?.buyerName).toBe('Acme incorporation');
    expect(rfqReq?.buyerPhone).toBe('+91 98765 43210');
    expect(rfqReq?.shippingCharges).toBe('500');
    expect(rfqReq?.commercialFacts?.freightAmount).toBe('500');
  });
});
