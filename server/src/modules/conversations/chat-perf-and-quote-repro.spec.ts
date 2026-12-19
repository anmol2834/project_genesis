/**
 * Deterministic Chat Orchestration & Conversational Quotation Context Probe (§1, §3, §4).
 */
import { describe, expect, it, vi } from 'vitest';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import { RequestParserService } from './services/request-parser.service.js';
import type { ThreadMemoryState, TrustedScope } from './dto/conversation.contracts.js';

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

function makeChatProbeHarness() {
  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const threadMetaById = new Map<string, { id: string; title: string; created_by: string | null; active_revision: number }>();
  const turnsById = new Map<string, Record<string, unknown>>();
  let turnOrdinal = 0;
  let txExecCalls = 0;
  let tenantScopes = 0;
  const structuredSchemas: string[] = [];
  const createdReviews: Array<Record<string, unknown>> = [];

  const entities = [
    {
      id: 'aaaa1111-1111-4111-8111-111111111111',
      entityKind: 'product_variant',
      code: 'HD-100',
      title: 'Jet Air Dryer 100',
      price: '8500',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '1111aaaa-1111-4111-8111-111111111111',
    },
    {
      id: 'bbbb2222-2222-4222-8222-222222222222',
      entityKind: 'product_variant',
      code: 'HD-200',
      title: 'Compact Dryer 200',
      price: '12400',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '2222bbbb-2222-4222-8222-222222222222',
    },
    {
      id: 'cccc3333-3333-4333-8333-333333333333',
      entityKind: 'product_variant',
      code: 'HD-300',
      title: 'Sensor Pro Dryer 300',
      price: '15900',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '3333cccc-3333-4333-8333-333333333333',
    },
    {
      id: 'dddd4444-4444-4444-8444-444444444444',
      entityKind: 'product_variant',
      code: 'DAHD0079',
      title: 'Stainless Steel Hand Dryer - 1800W',
      price: '18590',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: '4444dddd-4444-4444-8444-444444444444',
    },
  ];

  const fakeTx = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      txExecCalls += 1;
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
          request_id: 'req-1',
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
      if (qLow.includes('from workspaces') && qLow.includes('business_type')) {
        return { rows: [{ name: 'Acme Commercial Co', business_type: 'hybrid' }] };
      }
      if (qLow.includes('from knowledge_sources') && qLow.includes('category_slug')) {
        return { rows: [{ category_slug: 'products-services', n: 1 }, { category_slug: 'company-info', n: 1 }] };
      }
      return { rows: [] };
    }),
  };

  const fakeDb = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => {
      tenantScopes += 1;
      return fn(fakeTx);
    }),
  };

  const fakeAi = {
    provider: 'openai',
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536,
    generateStructured: vi.fn(async (req: { schemaName: string }) => {
      structuredSchemas.push(req.schemaName);
      if (req.schemaName === 'conversation_requirement_plan') {
        return {
          provider: 'openai',
          model: 'gpt-4o-mini',
          output: { requirements: [{ intent: 'general_lookup', categoryHint: 'products-services', normalizedQuery: 'hand dryers', requestedFields: ['price'], exclusions: [] }] },
        };
      }
      return {
        provider: 'openai',
        model: 'gpt-4o-mini',
        output: {
          answerText: 'Here are the verified hand dryer options from your catalog.',
          summary: 'Verified hand dryers',
          blocks: [{ type: 'paragraph', markdown: 'Here are the verified hand dryer options from your catalog.' }],
          citedEvidenceIds: [entities[0].evidenceId],
          tone: 'helpful',
        },
      };
    }),
  };

  const fakeRetrieval = {
    priceOf: vi.fn(async (_ws: string, qText: string) => {
      const hit = entities.find((e) => e.code.toLowerCase() === qText.trim().toLowerCase());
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
    availability: vi.fn(async (_ws: string, input: { entityId?: string; query?: string; quantity: string }) => {
      const hit = entities.find(
        (e) =>
          (input.entityId && e.id === input.entityId) ||
          e.code.toLowerCase() === (input.query ?? '').trim().toLowerCase(),
      );
      if (!hit) return { status: 'not_found' };
      return {
        status: 'sufficient',
        entity: { entityId: hit.id, code: hit.code, title: hit.title },
        requested: input.quantity,
        quantity: '25',
        unit: 'units',
        basis: 'sellable (reservations deducted)',
        observedAt: new Date().toISOString(),
        evidenceId: hit.evidenceId,
      };
    }),
    discover: vi.fn(async () => ({
      model: 'text-embedding-3-small',
      queryVariants: ['hand dryers'],
      routes: [{ route: 'lexical', status: 'ok', hitCount: 3, durationMs: 5, safeError: null }],
      recoveryApplied: false,
      recoveryReason: null,
      capabilityStatus: 'skipped',
      matchedConcepts: [],
      sourceVersions: ['v1'],
      degraded: false,
      candidates: entities.map((e, i) => ({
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
      totalEligible: 4,
      shownCount: 4,
      remainingCount: 0,
      exhausted: true,
      nextCursor: null,
      revision: 1,
    })),
  };

  const fakeQuotations = {
    createReview: vi.fn(async (_ws: string, _actor: string, _aud: string, payload: { lines: Array<Record<string, unknown>>; shippingCharges?: number | string | null }) => {
      createdReviews.push(payload);
      return {
        id: 'rev-1',
        revision: 1,
        status: 'DRAFT',
        lines: payload.lines.map((l, idx) => ({
          id: `line-${idx + 1}`,
          ordinal: idx + 1,
          entityId: l.entityId,
          itemKind: l.itemKind ?? 'product_variant',
          itemCode: l.itemCode,
          itemTitle: l.itemTitle ?? l.itemCode,
          requirementText: l.requirementText,
          requestedQuantity: l.requestedQuantity,
          quotedQuantity: l.quotedQuantity,
          unit: l.unit ?? 'pcs',
          currency: 'INR',
          lineSubtotal: '55770',
        })),
      };
    }),
    getReview: vi.fn(async () => null),
  };

  const fakeWorkflows = {
    computeContractForReview: vi.fn(async () => ({
      workflowId: 'wf-1',
      reviewId: 'rev-1',
      revision: 1,
      state: 'needs_decision',
      actionState: 'proposed',
      nextAction: {
        id: 'act-1',
        kind: 'verify_stock',
        reason: 'Confirm stock availability and missing quotation details',
        lineIds: ['line-1'],
        allowedChoices: ['confirm_stock', 'skip_stock'],
        canSkip: true,
        dependencyVersion: 'v1',
        payload: {},
      },
    })),
    proposeAction: vi.fn(async (_ws: string, input: Record<string, unknown>) => ({
      id: 'act-sel',
      kind: input.kind,
      reason: 'quote_requires_item_selection',
      lineIds: [],
      allowedChoices: ['start_quote'],
      canSkip: true,
      dependencyVersion: 'v1',
      payload: input.payload,
    })),
    newWorkflowId: () => 'wf-new',
    getThreadWorkflow: vi.fn(async () => ({ workflow: null })),
  };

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
    fakeWorkflows as unknown as ConversationWorkflowService,
  );

  const scope: TrustedScope = {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    actorId: 'user-1',
    effectiveAudience: 'buyer',
    capabilities: ['knowledge.read', 'quotes.review', 'quotes.create'],
    currentTime: new Date().toISOString(),
    channel: 'workspace_chat',
  };

  const resetCounters = () => {
    txExecCalls = 0;
    tenantScopes = 0;
    structuredSchemas.length = 0;
  };
  const readCounters = () => ({
    txExecCalls,
    tenantScopes,
    structuredSchemas: [...structuredSchemas],
    createdReviewsCount: createdReviews.length,
    lastReview: createdReviews.at(-1) ?? null,
  });

  return { conv, scope, resetCounters, readCounters };
}

describe('Chat Orchestration Counts & Conversational Quotation Context Probe', () => {
  it('measures baseline DB calls, LLM calls, and reproduces single-SKU quote + follow-up context loss', async () => {
    const h = makeChatProbeHarness();

    h.resetCounters();
    await h.conv.submitTurn(h.scope, { message: 'hello', attachmentIds: [], idempotencyKey: 'probe-hello-1' });
    const greeting = h.readCounters();

    h.resetCounters();
    await h.conv.submitTurn(h.scope, { message: 'How can you help me?', attachmentIds: [], idempotencyKey: 'probe-help-1' });
    const help = h.readCounters();

    h.resetCounters();
    await h.conv.submitTurn(h.scope, { message: 'What is the price of HD-100?', attachmentIds: [], idempotencyKey: 'probe-price-1' });
    const price = h.readCounters();

    h.resetCounters();
    await h.conv.submitTurn(h.scope, { message: 'Show me 10 hand dryers', attachmentIds: [], idempotencyKey: 'probe-browse-1' });
    const browse = h.readCounters();

    h.resetCounters();
    await h.conv.submitTurn(h.scope, {
      message: 'HD-100 qty 2\nHD-200 qty 3\nHD-300 qty 1',
      attachmentIds: [],
      idempotencyKey: 'probe-lines-1',
    });
    const lines = h.readCounters();

    // Reproduce screenshot bug: single-SKU direct quote + "ok create it now" follow-up
    const h2 = makeChatProbeHarness();
    const t1 = await h2.conv.submitTurn(h2.scope, {
      message: 'Create quotation for dahd0079 3 qty and 1500 shipping charges',
      attachmentIds: [],
      idempotencyKey: 'probe-quote-1',
    });
    const afterT1 = h2.readCounters();

    const t2 = await h2.conv.submitTurn(h2.scope, {
      threadId: t1.threadId,
      message: 'ok create it now',
      attachmentIds: [],
      idempotencyKey: 'probe-quote-2',
    });
    const afterT2 = h2.readCounters();

    console.log(
      '[CHAT_PROBE_METRICS]',
      JSON.stringify(
        {
          help,
          price,
          browse,
          lines,
          quoteT1: {
            task: t1.result?.presentation?.task,
            hasWorkflow: Boolean(t1.result?.workflow),
            reviews: afterT1.createdReviewsCount,
            lastReview: afterT1.lastReview,
          },
          quoteT2: {
            task: t2.result?.presentation?.task,
            hasWorkflow: Boolean(t2.result?.workflow),
            answerPreview: (t2.answerText ?? '').slice(0, 140),
            reviews: afterT2.createdReviewsCount,
          },
        },
        null,
        2,
      ),
    );

    // Performance regression budgets (vs baseline: help=21/6, price=18/5, browse=18/5+2 LLM, 3 lines=27/5)
    expect(greeting.txExecCalls).toBeLessThanOrEqual(14);
    expect(greeting.structuredSchemas).toEqual([]);
    expect(help.txExecCalls).toBeLessThanOrEqual(16);
    expect(help.structuredSchemas).toEqual([]);
    expect(price.txExecCalls).toBeLessThanOrEqual(14);
    expect(price.structuredSchemas).toEqual([]);
    expect(browse.txExecCalls).toBeLessThanOrEqual(16);
    expect(browse.structuredSchemas).toEqual([]); // 0 LLM calls on clear catalog browse!
    expect(lines.txExecCalls).toBeLessThanOrEqual(16);

    // Screenshot quotation bug regressions + exact line & freight assertions
    expect(afterT1.createdReviewsCount).toBe(1);
    const createdQuote = afterT1.lastReview as {
      freightCharge?: { mode?: string; amount?: string };
      lines?: Array<{ itemCode?: string; requestedQuantity?: string | null; quotedQuantity?: string | null }>;
    };
    expect(createdQuote?.lines?.[0]?.itemCode).toBe('DAHD0079');
    expect(createdQuote?.lines?.[0]?.requestedQuantity).toBe('3');
    expect(createdQuote?.lines?.[0]?.quotedQuantity).toBe('3');
    expect(createdQuote?.freightCharge?.mode).toBe('chargeable');
    expect(createdQuote?.freightCharge?.amount).toBe('1500');
    expect(t1.result?.workflow).toBeTruthy();
    expect(t2.answerText ?? '').not.toMatch(/what would you like me to create/i);
  });
});
