/**
 * End-to-End & Regression Test Suite for ProxiPilot Response Planning,
 * Task Routing, Memory Preservation, Format Controls, EntityKind Isolation,
 * Service-Business Parity, and ConversationService Orchestration.
 */
import { describe, expect, it, vi } from 'vitest';
import { AnswerRendererService, validateRenderedAnswer } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import { RequestParserService } from './services/request-parser.service.js';
import { createWorkflowTestDouble } from './testing/workflow-test-double.js';
import type { Claim, ThreadMemoryState, TrustedScope, TurnResult } from './dto/conversation.contracts.js';

function createParser(aiOverride?: unknown) {
  return new RequestParserService((aiOverride ?? { provider: 'mock' }) as never);
}

/**
 * In-memory SQL query harness for ConversationService that persists threads,
 * turns, and memory_state cleanly without touching PostgreSQL production DBs.
 */
function createConversationHarness(opts?: {
  companyName?: string;
  businessType?: 'product' | 'service' | 'hybrid';
  aiProvider?: 'mock' | 'openai';
  entities?: Array<{
    id: string;
    entityKind: string;
    code: string;
    title: string;
    price: string;
    basis: string;
    currency: string;
    evidenceId: string;
  }>;
  simulateTimeout?: boolean;
}) {
  const companyName = opts?.companyName ?? 'Acme Commercial Co';
  const businessType = opts?.businessType ?? 'hybrid';
  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const threadMetaById = new Map<string, { id: string; title: string; created_by: string | null }>();
  const turnsById = new Map<string, Record<string, unknown>>();
  let turnOrdinal = 0;

  const entities = opts?.entities ?? [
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
  ];

    const extractSqlText = (node: unknown): { text: string; params: unknown[] } => {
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
  };

  const strParam = (val: unknown, fallback: string) => (typeof val === 'string' ? val : fallback);

  const fakeTx = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlText(sqlQuery);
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
        return { rows: [{ request_id: strParam(params[3], 'req') }] };
      }

      if (qLow.includes('insert into conversation_threads')) {
        const tid = '99999999-9999-4999-8999-999999999999';
        threadMetaById.set(tid, { id: tid, title: 'New conversation', created_by: strParam(params[1], 'user-1') });
        threadMemoryById.set(tid, {});
        return { rows: [{ id: tid, title: 'New conversation', memory_state: {} }] };
      }

      if (qLow.includes('select coalesce(max(turn_ordinal)')) {
        turnOrdinal += 1;
        return { rows: [{ next_ord: turnOrdinal }] };
      }

      if (qLow.includes('select name, business_type from workspaces')) {
        return { rows: [{ name: companyName, business_type: businessType }] };
      }

      if (qLow.includes('from knowledge_sources') && qLow.includes('category_slug')) {
        return {
          rows: [
            { category_slug: 'company-info', published: 1 },
            { category_slug: 'products-services', published: 1 },
          ],
        };
      }

      if (qLow.includes('from workspace_tax_settings')) {
        return { rows: [{ configured: true }] };
      }

      if (qLow.includes('from conversation_decisions')) {
        return { rows: [] };
      }

      if (qLow.includes('from conversation_attachments')) {
        return {
          rows: [
            {
              id: '55555555-5555-4555-8555-555555555555',
              status: 'ready',
              uploaded_by: 'user-1',
            },
          ],
        };
      }

      if (qLow.startsWith('update conversation_threads') && qLow.includes('set memory_state')) {
        const memJson = params.find((p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('lastTask'));
        const tid = [...threadMetaById.keys()][0];
        if (tid && memJson) {
          threadMemoryById.set(tid, JSON.parse(memJson) as ThreadMemoryState);
        }
        return { rows: [] };
      }

      if (qLow.startsWith('update conversation_turns') && qLow.includes('returning')) {
        const resultJsonStr = params.find((p): p is string => typeof p === 'string' && p.includes('"answerText"'));
        const parsedResult = resultJsonStr ? (JSON.parse(resultJsonStr) as TurnResult) : null;
        const row = {
          id: strParam(params[params.length - 1], `turn-${turnOrdinal}`),
          thread_id: [...threadMetaById.keys()][0] ?? '99999999-9999-4999-8999-999999999999',
          parent_turn_id: null,
          turn_ordinal: turnOrdinal,
          request_id: strParam(params[0], 'req-1'),
          channel: 'workspace_chat',
          requested_audience: 'buyer',
          effective_audience: 'buyer',
          message_text: '',
          attachment_ids: [],
          status: parsedResult?.status ?? strParam(params[0], 'completed'),
          revision: 1,
          answer_text: parsedResult?.answerText ?? '',
          answer_language: parsedResult?.answerLanguage ?? 'en',
          displayed_entity_ids: parsedResult?.displayedEntityIds ?? [],
          result_payload: parsedResult,
          error_code: null,
          error_message: null,
          created_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
        };
        turnsById.set(row.id, row);
        return { rows: [row] };
      }

      if (qLow.includes('from conversation_turns ct')) {
        const last = [...turnsById.values()].at(-1);
        return { rows: last ? [last] : [] };
      }

      if (qLow.includes('(cancelled_at is not null')) {
        return { rows: [{ cancelled: false }] };
      }

      return { rows: [] };
    }),
  };

  const database = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx)),
  };

  const discoverSpy = vi.fn(async (_ws: string, input: { entityKinds?: string[]; categoryHint?: string | null }) => {
    if (opts?.simulateTimeout) {
      throw new Error('Request timed out after 8000ms');
    }
    const matching = entities.filter(
      (e) => !input.entityKinds?.length || input.entityKinds.includes(e.entityKind),
    );
    return {
      model: 'mock',
      queryVariants: ['q'],
      routes: [{ route: 'lexical', status: matching.length ? 'ok' : 'empty', hitCount: matching.length, durationMs: 4, safeError: null }],
      recoveryApplied: false,
      recoveryReason: null,
      capabilityStatus: 'unmapped',
      matchedConcepts: [],
      sourceVersions: ['ver-1'],
      degraded: false,
      candidates: matching.map((e, i) => ({
        entityId: e.id,
        entityKind: e.entityKind,
        code: e.code,
        title: e.title,
        categorySlug: e.entityKind === 'company_profile' ? 'company-info' : 'products-services',
        sourceId: 'src-1',
        sourceVersionId: 'ver-1',
        visibility: 'buyer_facing',
        score: 0.95 - i * 0.05,
        routes: { lexical: i + 1 },
        contentSnippets: [`${e.title} (${e.code})`],
        evidenceIds: [e.evidenceId],
        chunkIds: ['chunk-1'],
        indexLag: false,
        capabilities: [],
        facts: [
          {
            factId: `fact-${e.code}`,
            fieldKey: 'attr.brand',
            valueState: 'value',
            valueText: companyName,
            valueNumeric: null,
            rangeMin: null,
            rangeMax: null,
            qualifier: null,
            unit: null,
            currency: null,
            basis: null,
            conditions: {},
            visibility: 'buyer_facing',
            evidenceId: e.evidenceId,
            sourceVersionId: 'ver-1',
          },
        ],
        observations: [
          {
            id: `obs-${e.code}`,
            kind: 'price',
            valueState: 'value',
            amount: e.price,
            currency: e.currency,
            quantity: null,
            unit: null,
            basis: e.basis,
            scope: null,
            location: null,
            minQuantity: null,
            reservationsDeducted: null,
            validFrom: null,
            validTo: null,
            observedAt: '2026-12-01T00:00:00.000Z',
            visibility: 'buyer_facing',
            evidenceId: e.evidenceId,
            sourceVersionId: 'ver-1',
          },
        ],
      })),
    };
  });

  const retrieval = {
    discover: discoverSpy,
    resolve: vi.fn(async (_ws: string, q: string) =>
      entities
        .filter((e) => q.toLowerCase().includes(e.code.toLowerCase()) || q.toLowerCase().includes(e.title.toLowerCase()))
        .map((e) => ({ id: e.id, entity_kind: e.entityKind, entity_key: e.code, title: e.title, via: 'exact', score: 1 })),
    ),
    getEntitySnapshot: vi.fn(async (_ws: string, entityId: string) => {
      const e = entities.find((x) => x.id === entityId);
      if (!e) return null;
      return {
        entity: {
          id: e.id,
          entity_kind: e.entityKind,
          entity_key: e.code,
          title: e.title,
          summary: e.title,
          category_slug: e.entityKind === 'company_profile' ? 'company-info' : 'products-services',
          owner_source_id: 'src-1',
          source_version_id: 'ver-1',
          visibility: 'buyer_facing',
          evidence_id: e.evidenceId,
        },
        facts: [
          {
            factId: `fact-${e.code}`,
            fieldKey: 'attr.brand',
            valueState: 'value',
            valueText: companyName,
            valueNumeric: null,
            rangeMin: null,
            rangeMax: null,
            qualifier: null,
            unit: null,
            currency: null,
            basis: null,
            conditions: {},
            visibility: 'buyer_facing',
            evidenceId: e.evidenceId,
            sourceVersionId: 'ver-1',
          },
        ],
        observations: [
          {
            id: `obs-${e.code}`,
            kind: 'price',
            valueState: 'value',
            amount: e.price,
            currency: e.currency,
            quantity: null,
            unit: null,
            basis: e.basis,
            scope: null,
            location: null,
            minQuantity: null,
            reservationsDeducted: null,
            validFrom: null,
            validTo: null,
            observedAt: '2026-12-01T00:00:00.000Z',
            visibility: 'buyer_facing',
            evidenceId: e.evidenceId,
            sourceVersionId: 'ver-1',
          },
        ],
      };
    }),
    priceOf: vi.fn(async (_ws: string, q: string) => {
      const e = entities.find((x) => q.toLowerCase().includes(x.code.toLowerCase()));
      if (!e) return { status: 'not_found' as const, query: q };
      return {
        status: 'ok' as const,
        staleReason: null,
        entity: { entityId: e.id, entityKind: e.entityKind, code: e.code, title: e.title },
        price: {
          amount: e.price,
          currency: e.currency,
          basis: e.basis,
          scope: null,
          minQuantity: null,
          validTo: null,
          observedAt: '2026-12-01T00:00:00.000Z',
          evidenceId: e.evidenceId,
          lineTotal: null,
          requestedQuantity: null,
        },
      };
    }),
    availability: vi.fn(async (_ws: string, input: { entityId?: string; quantity: string }) => {
      const e = entities.find((x) => x.id === input.entityId) ?? entities[0];
      return {
        status: 'sufficient' as const,
        entity: { entityId: e.id, code: e.code, title: e.title },
        quantity: '50',
        requested: input.quantity,
        unit: 'units',
        basis: 'available_to_sell',
        location: 'default',
        observedAt: '2026-12-01T00:00:00.000Z',
        evidenceId: e.evidenceId,
      };
    }),
  };

  const rfq = {
    createFromAttachments: vi.fn(async () => ({ id: 'rfq-1', totalLines: 1000, totalRegions: 1, status: 'queued' })),
    inspectAttachmentsForSummary: vi.fn(async () => ({
      files: [
        {
          attachmentId: 'att-1',
          fileName: 'vendor-proposal.pdf',
          format: 'pdf',
          totalRegions: 2,
          lineCount: 12,
          previewLines: ['Commercial terms validity 30 days', 'Warranty 24 months onsite'],
          warnings: [],
          unreadableCount: 0,
        },
      ],
    })),
  };

  const createReviewSpy = vi.fn(async (_ws: string, _uid: string, _aud: string, input: { lines: Array<{ entityId?: string | null; itemCode?: string | null; itemTitle?: string | null; itemKind?: string; quotedQuantity?: string | null; unit?: string | null; requirementText: string }> }) => ({
    id: 'rev-1',
    revision: 1,
    status: 'NEEDS_INPUT',
    lines: input.lines.map((l, idx) => ({
      id: `line-${idx + 1}`,
      ordinal: idx + 1,
      entityId: l.entityId ?? null,
      itemCode: l.itemCode ?? null,
      itemTitle: l.itemTitle ?? null,
      itemKind: l.itemKind ?? 'product_variant',
      quotedQuantity: l.quotedQuantity ?? null,
      unit: l.unit ?? null,
      requirementText: l.requirementText,
      lineSubtotal: null,
      currency: 'INR',
    })),
  }));

  const quotations = {
    createReview: createReviewSpy,
    getReview: vi.fn(async () => ({ id: 'rev-1', revision: 1, status: 'NEEDS_INPUT', lines: [] })),
    patchReview: vi.fn(),
  };

  const workflows = createWorkflowTestDouble({
    newWorkflowId: () => 'wf-1',
    proposeAction: vi.fn(async (_ws, a) => ({
      id: 'act-1',
      kind: a.kind,
      reason: String(a.payload.reason ?? a.kind),
      lineIds: Array.isArray(a.payload.lineIds) ? (a.payload.lineIds as string[]) : [],
      allowedChoices: Array.isArray(a.payload.allowedChoices) ? (a.payload.allowedChoices as string[]) : [],
      canSkip: Boolean(a.payload.canSkip),
      dependencyVersion: a.dependencyVersion,
      payload: a.payload,
    })),
    computeContractForReview: vi.fn(async () => ({
      workflowId: 'wf-1',
      reviewId: 'rev-1',
      revision: 1,
      state: 'needs_quantities' as const,
      actionState: 'proposed' as const,
      nextAction: {
        id: 'act-1',
        kind: 'enter_quantities' as const,
        reason: 'quantities_needed',
        lineIds: ['line-1'],
        allowedChoices: ['submit_quantities'],
        canSkip: false,
        dependencyVersion: '1',
        payload: {},
      },
    })),
  });

  const ai = { provider: opts?.aiProvider ?? 'mock' };
  const parser = new RequestParserService(ai as never);
  const verifier = new ClaimVerifierService(
    retrieval as never,
    { getTaxSettings: vi.fn(async () => ({ configured: true })) } as never,
  );
  const renderer = new AnswerRendererService(ai as never);
  const resultSessions = {
    createSession: vi.fn(async () => ({
      sessionId: 'sess-1',
      pageNumber: 1,
      totalEligible: entities.filter((e) => e.entityKind !== 'company_profile').length,
      shownCount: 3,
      remainingCount: 0,
      exhausted: true,
      nextCursor: null,
      revision: 1,
    })),
    nextPage: vi.fn(),
    rejectEntities: vi.fn(),
  };

  const service = new ConversationService(
    database as never,
    parser,
    verifier,
    renderer,
    retrieval as never,
    rfq as never,
    resultSessions as never,
    quotations as never,
    workflows as never,
  );

  const scope: TrustedScope = {
    workspaceId: 'ws-test',
    actorId: 'user-1',
    effectiveAudience: 'buyer',
    capabilities: ['workspace.read', 'knowledge.read', 'quotes.review'],
    currentTime: '2026-12-16T09:00:00.000Z',
    channel: 'workspace_chat',
  };

  return {
    service,
    scope,
    discoverSpy,
    createReviewSpy,
    rfq,
    threadMemoryById,
    threadMetaById,
  };
}

describe('Regression & Response Pipeline Gates', () => {
  it('routes ProxiPilot platform capability question to platform_help with zero catalog retrieval', async () => {
    const parser = createParser();
    const res = await parser.parseTurn(
      'What can proxipilot do across company Q&A, product lookup in spreadsheets, formatted emails, quotes, and schedules?',
      [],
      {},
    );
    expect(res.task).toBe('platform_help');
    expect(res.requirements[0]?.queryMode).toBe('no_retrieval');
  });

  it('routes "how can you help me/" to platform_help with no_retrieval instead of general_lookup', async () => {
    const parser = createParser();
    const res = await parser.parseTurn('how can you help me/', [], {});
    expect(res.task).toBe('platform_help');
    expect(res.requirements[0]?.queryMode).toBe('no_retrieval');
  });

  it('routes email compose requests with "for my client" to compose_email (not capability_discovery)', async () => {
    const parser = createParser();
    const res = await parser.parseTurn(
      'generate a email for my client rishi raj to buy our products.',
      [],
      {},
    );
    expect(res.task).toBe('compose_email');
    expect(res.requirements[0]?.intent).not.toBe('capability_discovery');
    expect(res.responseFormat?.recipientName?.toLowerCase()).toContain('rishi raj');
  });

  it('routes "Make it shorter and warmer" with a prior email draft in memory to edit_draft without catalog search', async () => {
    const parser = createParser();
    const memory: ThreadMemoryState = {
      lastArtifact: {
        kind: 'email_draft',
        turnId: 'turn-prev',
        revision: 1,
        recipient: 'Rishi Raj',
        subject: 'Product Introduction',
        tone: 'professional',
        language: 'en',
        content: 'Subject: Product Introduction\n\nDear Rishi Raj,\nThank you for your interest in our products.\nBest regards,',
        referencedEntities: [],
      },
      activeConstraints: { exclusions: [] },
    };

    const res = await parser.parseTurn('Make it shorter and warmer', [], memory);
    expect(res.task).toBe('edit_draft');
    expect(res.requirements[0]?.queryMode).toBe('no_retrieval');
  });

  it('treats "Please explain how to create a quote", "Please do not create a quote, just write an email", and "Write an email about the quote" without starting quote_workflow', async () => {
    const parser = createParser();
    const explain = await parser.parseTurn('Please explain how to create a quote', [], {});
    expect(explain.task).toBe('platform_help');
    expect(explain.requirements.some((r) => r.intent === 'quote_workflow')).toBe(false);

    const negated = await parser.parseTurn('Please do not create a quote, just write an email', [], {});
    expect(negated.task).toBe('compose_email');
    expect(negated.requirements.some((r) => r.intent === 'quote_workflow')).toBe(false);

    const emailAboutQuote = await parser.parseTurn('Write an email about the quote', [], {});
    expect(emailAboutQuote.task).toBe('compose_email');
    expect(emailAboutQuote.requirements.some((r) => r.intent === 'price_lookup')).toBe(false);
  });

  it('distinguishes attachment summarization ("summarize this file in 3 lines") from RFQ intake', async () => {
    const parser = createParser();
    const res = await parser.parseTurn('summarize this file in 3 lines', ['att-1'], {});
    expect(res.task).toBe('attachment_summary');
    expect(res.requirements.some((r) => r.intent === 'rfq_attachment')).toBe(false);
  });

  it('does NOT allow company_profile hits into interactive browseItems or displayedLists memory on capability/company queries', async () => {
    const companyEntityId = '11111111-1111-4111-8111-111111111111';
    const evId = '22222222-2222-4222-8222-222222222222';
    const retrievalMock = {
      discover: vi.fn(async () => ({
        status: 'ok',
        candidates: [
          {
            entityId: companyEntityId,
            entityKind: 'company_profile',
            code: 'company',
            title: 'dolphy enterprise · Company Profile',
            categorySlug: 'company-info',
            visibility: 'buyer_facing',
            sourceId: 'src-1',
            sourceVersionId: 'ver-1',
            evidenceIds: [evId],
            routes: { lexical: 1 },
            indexLag: false,
            score: 0.9,
            facts: [
              {
                factId: 'f-1',
                fieldKey: 'description',
                valueState: 'value',
                valueText: 'Washroom automation and hotel amenities founded in 2014.',
                valueNumeric: null,
                rangeMin: null,
                rangeMax: null,
                qualifier: null,
                unit: null,
                currency: null,
                basis: null,
                conditions: {},
                visibility: 'buyer_facing',
                evidenceId: evId,
                sourceVersionId: 'ver-1',
              },
            ],
            observations: [],
            contentSnippets: ['Washroom automation founded in 2014.'],
            capabilities: [],
          },
        ],
        model: 'mock',
        queryVariants: ['company profile info'],
        routes: [{ route: 'lexical', status: 'ok', hitCount: 1, durationMs: 4, safeError: null }],
        capabilityStatus: 'unmapped',
        matchedConcepts: [],
        sourceVersions: ['ver-1'],
        degraded: false,
      })),
      resolve: vi.fn(async () => []),
      getEntitySnapshot: vi.fn(async () => null),
    };

    const verifier = new ClaimVerifierService(
      retrievalMock as never,
      { getTaxSettings: vi.fn(async () => ({ configured: false })) } as never,
    );

    const exec = await verifier.executeRequirement(
      {
        workspaceId: 'ws-1',
        actorId: 'u-1',
        effectiveAudience: 'buyer',
        capabilities: ['knowledge.read', 'quotes.review'],
        currentTime: '2026-12-16T09:00:00.000Z',
        channel: 'workspace_chat',
      },
      {
        id: 'req-1',
        originalSpans: [{ start: 0, end: 18, text: 'company profile info' }],
        rawText: 'company profile info',
        intent: 'company_info',
        queryMode: 'discovery',
        requestedFields: ['company_profile'],
        entityRefs: [],
        hardPredicates: [],
        preferences: [],
        alternatives: [],
        exclusions: [],
        dependencies: [],
        categoryHint: 'company-info',
      },
      vi.fn(async () => undefined),
    );

    expect(exec.status).toBe('verified');
    expect(exec.supportedClaims.length).toBeGreaterThan(0);
    expect(exec.displayedItems).toHaveLength(0);
    expect(exec.allEligibleCandidates ?? []).toHaveLength(0);
  });

  it('prevents deterministic renderer & validator from outputting/accepting a Markdown table when tables are forbidden in an email', async () => {
    const renderer = new AnswerRendererService({ provider: 'mock' } as never);
    const ev1 = '11111111-1111-4111-8111-111111111111';
    const ev2 = '22222222-2222-4222-8222-222222222222';
    const claims: Claim[] = [
      {
        requirementId: 'req-1',
        subjectId: 'e1',
        subjectCode: 'DAHD0039',
        subjectTitle: 'Small Jet Hand Dryer',
        entityKind: 'product_variant',
        field: 'price',
        typedValue: '₹12,000 per unit',
        unit: 'per_unit',
        currency: 'INR',
        basis: 'per_unit',
        verdict: 'supported',
        evidenceRefs: [{ evidenceId: ev1, sourceId: null, sourceVersionId: null, entityId: 'e1', factId: null, locator: null, observedAt: null, visibility: 'buyer_safe' }],
      },
      {
        requirementId: 'req-1',
        subjectId: 'e2',
        subjectCode: 'DAHD0032',
        subjectTitle: 'Compact Air Dryer',
        entityKind: 'product_variant',
        field: 'price',
        typedValue: '₹9,500 per unit',
        unit: 'per_unit',
        currency: 'INR',
        basis: 'per_unit',
        verdict: 'supported',
        evidenceRefs: [{ evidenceId: ev2, sourceId: null, sourceVersionId: null, entityId: 'e2', factId: null, locator: null, observedAt: null, visibility: 'buyer_safe' }],
      },
    ];

    const out = await renderer.render({
      userMessage: 'Write an email about these options without any table',
      language: 'en',
      audience: 'buyer',
      task: 'compose_email',
      forbidTables: true,
      supportedClaims: claims,
      conditionalClaims: [],
      gaps: [],
      clarification: null,
      actions: [],
      committedReceipts: [],
    });

    expect(out.answerText).not.toMatch(/\|[^\n]+\|/);
    expect(out.presentation?.blocks.some((b) => b.type === 'email_draft')).toBe(true);

    const forgedEmailWithTable = [
      'Subject: Product Options',
      '',
      '| Item | Price |',
      '| --- | --- |',
      `| Small Jet Hand Dryer | ₹12,000 [ev:${ev1}] |`,
      `| Compact Air Dryer | ₹9,500 [ev:${ev2}] |`,
    ].join('\n');

    const validation = validateRenderedAnswer(
      forgedEmailWithTable,
      new Set([ev1, ev2]),
      'buyer',
      claims,
      [],
      { forbidTables: true },
    );
    expect(validation.valid).toBe(false);
  });

  it('Section 7.1 & 7.2: answers ProxiPilot help directly without catalog lookup & preserves Rishi Raj email draft across help detour + refresh', async () => {
    const h = createConversationHarness({ companyName: 'Dolphy Commercial' });

    // 1) ProxiPilot 5-part capability question -> zero catalog discover calls, honest readiness, zero browseItems
    const helpTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-help-001',
      message: 'What can proxipilot do across company Q&A, product lookup in spreadsheets, formatted emails, quotes, and schedules?',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.discoverSpy).not.toHaveBeenCalled();
    expect(helpTurn.result?.presentation?.task).toBe('platform_help');
    expect(helpTurn.result?.presentation?.catalogMode).toBe('none');
    expect(helpTurn.result?.browseItems).toBeUndefined();
    expect(helpTurn.answerText).toContain('Company Q&A');
    expect(helpTurn.answerText).toContain('not connected');

    // 2) Draft email for Rishi Raj
    const emailTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-email-002',
      message: 'generate a email for my client rishi raj to buy our products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(emailTurn.result?.presentation?.task).toBe('compose_email');
    expect(emailTurn.result?.presentation?.catalogMode).toBe('none');
    const emailBlock1 = emailTurn.result?.presentation?.blocks.find((b) => b.type === 'email_draft');
    expect(emailBlock1?.type).toBe('email_draft');
    if (emailBlock1?.type === 'email_draft') {
      expect(emailBlock1.recipient).toBe('Rishi Raj');
      expect(emailBlock1.copyText).not.toContain('[ev:');
    }
    expect(h.createReviewSpy).not.toHaveBeenCalled();

    // 3) Side detour: "how can you help me/" -> must NOT erase Rishi Raj draft in thread memory!
    const detourTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-detour-003',
      threadId: emailTurn.threadId,
      message: 'how can you help me/',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(detourTurn.result?.presentation?.task).toBe('platform_help');

    // 4) Edit draft after detour: "Make it shorter and warmer" -> still knows Rishi Raj & previous email!
    const editTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-edit-004',
      threadId: emailTurn.threadId,
      message: 'Make it shorter and warmer',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(editTurn.result?.presentation?.task).toBe('edit_draft');
    expect(editTurn.result?.browseItems).toBeUndefined();
    const emailBlock2 = editTurn.result?.presentation?.blocks.find((b) => b.type === 'email_draft');
    expect(emailBlock2?.type).toBe('email_draft');
    if (emailBlock2?.type === 'email_draft') {
      expect(emailBlock2.recipient).toBe('Rishi Raj');
      expect(emailBlock2.toneLabel?.toLowerCase()).toContain('warm');
      expect(emailBlock2.paragraphs.length).toBeLessThanOrEqual(2);
    }
  });

  it('Section 7.3 & 7.4: enforces late format overrides, names-only, column projection, comparisons, and Hindi translation', async () => {
    const h = createConversationHarness();

    // 1) Browse hand dryers -> returns selectable catalog items
    const browseTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-browse-01',
      message: 'hey i want 3 types of hand dryer',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(browseTurn.result?.presentation?.catalogMode).toBe('select_for_quote');
    expect(browseTurn.result?.browseItems?.length).toBe(3);

    // 2) "Suggest one option in one sentence" -> single_sentence, catalogMode: 'none'
    const singleTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-single-02',
      threadId: browseTurn.threadId,
      message: 'Suggest one option in one sentence',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(singleTurn.result?.presentation?.catalogMode).toBe('none');
    expect(singleTurn.result?.browseItems).toBeUndefined();
    expect(singleTurn.answerText).not.toMatch(/\|[^\n]+\|/);

    // 3) "Bas teeno ke naam batao" -> bullet list of names ONLY (no prices, no table)
    const namesTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-names-03',
      threadId: browseTurn.threadId,
      message: 'Bas teeno ke naam batao',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(namesTurn.result?.presentation?.catalogMode).toBe('none');
    expect(namesTurn.result?.presentation?.blocks[0]?.type).toBe('bullet_list');
    expect(namesTurn.answerText).not.toContain('₹');

    // 4) "Ab sirf price aur unit ka table dikhao" -> comparison_table with only # | Item | Price | Unit (read_only!)
    const projTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-proj-04',
      threadId: browseTurn.threadId,
      message: 'Ab sirf price aur unit ka table dikhao',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(projTurn.result?.presentation?.catalogMode).toBe('read_only');
    expect(projTurn.result?.browseItems).toBeUndefined();
    const tblBlock = projTurn.result?.presentation?.blocks.find((b) => b.type === 'comparison_table');
    expect(tblBlock?.type).toBe('comparison_table');
    if (tblBlock?.type === 'comparison_table') {
      expect(tblBlock.headers).toEqual(['#', 'Item', 'Price', 'Unit']);
    }

    // 5) Compound with late override: "compare these three, then write a short email without a table"
    const compoundTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-comp-05',
      threadId: browseTurn.threadId,
      message: 'compare these three, then write a short email without a table',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(compoundTurn.result?.presentation?.task).toBe('compose_email');
    expect(compoundTurn.result?.presentation?.catalogMode).toBe('none');
    const em = compoundTurn.result?.presentation?.blocks.find((b) => b.type === 'email_draft');
    if (em?.type === 'email_draft') {
      expect(em.inlineTable).toBeNull();
    }
    expect(compoundTurn.answerText).not.toMatch(/\|[^\n]+\|/);

    // 6) Translate email into Hindi
    const hindiTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-hi-06',
      threadId: browseTurn.threadId,
      message: 'Translate that email into Hindi',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(hindiTurn.result?.presentation?.task).toBe('edit_draft');
    expect(hindiTurn.result?.answerLanguage).toBe('hi');
    expect(hindiTurn.answerText).toMatch(/[\u0900-\u097F]/);

    // 7) Last explicit instruction wins: "Make a product email with a table? Actually no, no table"
    const overrideTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-ovr-07',
      threadId: browseTurn.threadId,
      message: 'Write an email with a table? Actually no, no table, just write 2 short paragraphs',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(overrideTurn.answerText).not.toMatch(/\|[^\n]+\|/);
    expect(h.createReviewSpy).not.toHaveBeenCalled();
  });

  it('Section 7.4: handles multi-ordinal quote selection, stock meaning detour, service-only business, attachment summary & timeouts cleanly', async () => {
    const h = createConversationHarness();
    const browse = await h.service.submitTurn(h.scope, {
      requestId: 'req-br-1',
      message: 'show me hand dryers',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(browse.result?.browseItems?.length).toBe(3);

    // Side question: "What does available stock mean?" -> must NOT create quote review or lose displayed list!
    const helpStock = await h.service.submitTurn(h.scope, {
      requestId: 'req-stk-help',
      threadId: browse.threadId,
      message: 'What does available stock mean?',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(helpStock.result?.presentation?.task).toBe('platform_help');
    expect(helpStock.result?.browseItems).toBeUndefined();
    expect(h.createReviewSpy).not.toHaveBeenCalled();

    // Multi-ordinal quote selection: "Select the second and third options"
    const selectTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-sel-23',
      threadId: browse.threadId,
      message: 'Select the second and third options',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.createReviewSpy).toHaveBeenCalledTimes(1);
    const createdLines = h.createReviewSpy.mock.calls[0][3].lines;
    expect(createdLines).toHaveLength(2);
    expect(createdLines.map((l: { itemCode?: string | null }) => l.itemCode)).toEqual(['HD-200', 'HD-300']);
    expect(selectTurn.result?.workflow?.state).toBe('needs_quantities');

    // "Resume my quote" in the same thread resumes existing review cleanly without catalog discovery
    const prevDiscoverCount = h.discoverSpy.mock.calls.length;
    const resumeTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-resume-q',
      threadId: browse.threadId,
      message: 'Resume my quote',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.discoverSpy.mock.calls.length).toBe(prevDiscoverCount);
    expect(resumeTurn.result?.presentation?.task).toBe('start_or_resume_quote');
    expect(resumeTurn.result?.workflow?.reviewId).toBe('rev-1');

    // Attachment summary: "summarize this file in 3 lines" -> calls inspectAttachmentsForSummary, NEVER queues RFQ batch!
    const attTurn = await h.service.submitTurn(h.scope, {
      requestId: 'req-att-sum',
      message: 'summarize this file in 3 lines',
      attachmentIds: ['55555555-5555-4555-8555-555555555555'],
      requestedAudience: 'buyer',
    });
    expect(h.rfq.inspectAttachmentsForSummary).toHaveBeenCalledTimes(1);
    expect(h.rfq.createFromAttachments).not.toHaveBeenCalled();
    expect(attTurn.result?.presentation?.task).toBe('attachment_summary');
    expect(attTurn.result?.rfqJobId).toBeNull();

    // Service-only workspace parity
    const svc = createConversationHarness({
      businessType: 'service',
      entities: [
        {
          id: 'dddd4444-4444-4444-8444-444444444444',
          entityKind: 'service_offering',
          code: 'AMC-VISIT',
          title: 'On-Site Preventive Maintenance',
          price: '2400',
          basis: 'per_visit',
          currency: 'INR',
          evidenceId: '4444dddd-4444-4444-8444-444444444444',
        },
        {
          id: 'eeee5555-5555-4555-8555-555555555555',
          entityKind: 'service_offering',
          code: 'AMC-HR',
          title: 'Emergency Repair Engineering',
          price: '1200',
          basis: 'hourly',
          currency: 'INR',
          evidenceId: '5555eeee-5555-4555-8555-555555555555',
        },
      ],
    });
    const svcCompare = await svc.service.submitTurn(svc.scope, {
      requestId: 'req-svc-comp',
      message: 'Compare AMC-VISIT and AMC-HR',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(svcCompare.result?.presentation?.task).toBe('compare_options');
    expect(svcCompare.result?.presentation?.catalogMode).toBe('read_only');
    expect(svcCompare.answerText).toContain('AMC-VISIT');
    expect(svcCompare.answerText).toContain('AMC-HR');

    // Simulated timeout / retrieval degradation must fail/degrade safely without lying or creating quotes
    const timeoutHarness = createConversationHarness({ simulateTimeout: true });
    const failedTurn = await timeoutHarness.service.submitTurn(timeoutHarness.scope, {
      requestId: 'req-timeout-1',
      message: 'show me hand dryers',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(['partial', 'failed']).toContain(failedTurn.status);
    expect(timeoutHarness.createReviewSpy).not.toHaveBeenCalled();
  });

  it('Section 7.5: blocks non-quotable company_profile selection in ConversationWorkflowService & blocks unauthorized internal scope', async () => {
    const dbStub = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          execute: vi.fn(async (sqlQuery: unknown) => {
            const raw = JSON.stringify(sqlQuery);
            if (raw.includes('from conversation_threads') || raw.includes('FROM conversation_threads')) {
              return { rows: [{ id: 't-1', created_by: 'user-1', memory_state: {} }] };
            }
            if (raw.includes('FROM knowledge_entities')) {
              return {
                rows: [
                  {
                    id: '11111111-1111-4111-8111-111111111111',
                    entity_kind: 'company_profile',
                    entity_key: 'company',
                    title: 'Dolphy Enterprise · Company Profile',
                    visibility: 'buyer_facing',
                  },
                ],
              };
            }
            return { rows: [] };
          }),
        }),
      ),
    };
    const wf = new ConversationWorkflowService(
      dbStub as never,
      {} as never,
      {} as never,
      {} as never,
      { createReview: vi.fn() } as never,
    );

    await expect(
      wf.startQuoteFromSelection(
        'ws-1',
        { userId: 'user-1', capabilities: ['knowledge.read', 'quotes.review'] },
        't-1',
        {
          idempotencyKey: 'sel-company-01',
          audience: 'buyer',
          items: [{ entityId: '11111111-1111-4111-8111-111111111111', code: 'company', title: 'Company Profile' }],
        },
      ),
    ).rejects.toMatchObject({ status: 422 });

    const h = createConversationHarness();
    await expect(
      h.service.submitTurn(
        { ...h.scope, capabilities: ['workspace.read', 'knowledge.read'] }, // lacks knowledge.read_internal
        {
          requestId: 'req-sec-internal',
          message: 'show prices',
          attachmentIds: [],
          requestedAudience: 'internal',
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('Section 7.6: validates OpenAI provider doubles, rejects forbidden Markdown tables during synthesis, and measures zero unnecessary calls', async () => {
    const generateStructuredSpy = vi.fn(async ({ schemaName }: { schemaName: string }) => {
      if (schemaName === 'grounded_email_draft') {
        // Simulate first attempt complying cleanly without [ev:] inside copy body
        return {
          model: 'gpt-test',
          output: {
            recipient: 'Rishi Raj',
            subject: 'Introducing Our Commercial Solutions',
            toneLabel: 'Professional',
            greeting: 'Dear Rishi Raj,',
            paragraphs: [
              'Thank you for connecting with us regarding solutions for your facility.',
              'Share your preferred specifications or volume and we will prepare a verified quotation.',
            ],
            inlineTable: null,
            closing: 'Best regards,',
            signOff: 'Sales Team',
            citedEvidenceIds: [],
          },
        };
      }
      // grounded_chat_answer returning a forbidden Markdown table on purpose
      return {
        model: 'gpt-test',
        output: {
          answerText: '| # | Item | Price |\n| --- | --- | ---: |\n| 1 | Jet Air Dryer 100 | ₹8,500 [ev:1111aaaa-1111-4111-8111-111111111111] |',
          citedEvidenceIds: ['1111aaaa-1111-4111-8111-111111111111'],
        },
      };
    });

    const parser = createParser({ provider: 'openai', generateStructured: generateStructuredSpy });
    const helpPlan = await parser.parseTurn(
      'What can proxipilot do across company Q&A, product lookup in spreadsheets, formatted emails, quotes, and schedules?',
      [],
      {},
    );
    expect(helpPlan.task).toBe('platform_help');
    // Fast-path platform_help must incur ZERO planner LLM calls
    expect(generateStructuredSpy).not.toHaveBeenCalled();

    const renderer = new AnswerRendererService({ provider: 'openai', generateStructured: generateStructuredSpy } as never);
    const emailOut = await renderer.render({
      userMessage: 'generate a email for my client rishi raj to buy our products.',
      language: 'en',
      effectiveAudience: 'buyer',
      task: 'compose_email',
      responseFormat: { format: 'email_draft', forbidTables: true, namesOnly: false, recipientName: 'Rishi Raj' },
      supportedClaims: [],
      conditionalClaims: [],
      gaps: [],
      clarification: null,
    });
    expect(emailOut.usedSynthesis).toBe(true);
    expect(emailOut.presentation?.blocks[0]?.type).toBe('email_draft');

    // Now test synthesis attempting a Markdown table when forbidTables=true -> validator rejects both attempts & deterministic non-table fallback activates!
    generateStructuredSpy.mockClear();
    const ev1 = '1111aaaa-1111-4111-8111-111111111111';
    const noTableFallback = await renderer.render({
      userMessage: 'show hand dryers without any table',
      language: 'en',
      effectiveAudience: 'buyer',
      task: 'catalog_browse',
      forbidTables: true,
      requirements: [
        {
          id: 'r1',
          originalSpans: [{ start: 0, end: 15, text: 'show hand dryers' }],
          rawText: 'show hand dryers',
          intent: 'general_lookup',
          queryMode: 'discovery',
          requestedFields: ['price'],
          entityRefs: [],
          hardPredicates: [],
          preferences: [],
          alternatives: [],
          exclusions: [],
          dependencies: [],
        },
      ],
      supportedClaims: [
        {
          requirementId: 'r1',
          subjectId: 'e1',
          subjectCode: 'HD-100',
          subjectTitle: 'Jet Air Dryer 100',
          entityKind: 'product_variant',
          field: 'price',
          typedValue: '₹8,500 (per unit)',
          currency: 'INR',
          unit: 'per unit',
          verdict: 'supported',
          evidenceRefs: [{ evidenceId: ev1, sourceId: null, sourceVersionId: null, entityId: 'e1', factId: null, locator: null, observedAt: null, visibility: 'buyer_facing' }],
        },
        {
          requirementId: 'r1',
          subjectId: 'e2',
          subjectCode: 'HD-200',
          subjectTitle: 'Compact Dryer 200',
          entityKind: 'product_variant',
          field: 'price',
          typedValue: '₹12,400 (per unit)',
          currency: 'INR',
          unit: 'per unit',
          verdict: 'supported',
          evidenceRefs: [{ evidenceId: ev1, sourceId: null, sourceVersionId: null, entityId: 'e2', factId: null, locator: null, observedAt: null, visibility: 'buyer_facing' }],
        },
      ],
      conditionalClaims: [],
      gaps: [],
      clarification: null,
    });
    expect(noTableFallback.usedSynthesis).toBe(false);
    expect(noTableFallback.validationViolations.length).toBeGreaterThan(0);
    expect(noTableFallback.answerText).not.toMatch(/\|[^\n]+\|/);
    expect(noTableFallback.presentation?.catalogMode).toBe('none');
  });
});
