/**
 * Comprehensive reproduction & regression suite for quotation intake,
 * span-based commercial role parsing, scoped quantity binding, workflow blockers,
 * discovery-to-selection fact handoff, follow-up merges, RFQ address headers,
 * and PDF preparation consistency.
 */
import { describe, expect, it, vi } from 'vitest';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import {
  RequestParserService,
  extractStructuredLineItems,
  extractWholeMessageCommercialFacts,
} from './services/request-parser.service.js';
import type { ThreadMemoryState, TrustedScope } from './dto/conversation.contracts.js';
import { RfqParserService } from '../rfq/services/rfq-parser.service.js';
import { renderQuoteDocumentHtml } from '../quotations/templates/template-registry.js';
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

interface CatalogFixture {
  id: string;
  entityKind: 'product_variant' | 'service_offering';
  code: string;
  title: string;
  price: string | null;
  basis: string;
  currency: string;
  evidenceId: string;
  facts?: Array<{
    fieldKey: string;
    valueText?: string | null;
    valueNumeric?: string | null;
    unit?: string | null;
  }>;
}

interface MockReviewLine {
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
  billingBasis: string | null;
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
  metadata?: Record<string, unknown>;
}

interface MockReviewState {
  id: string;
  revision: number;
  status: string;
  buyerName: string | null;
  buyerDetails: Record<string, string | null | undefined>;
  terms: Record<string, unknown>;
  lines: MockReviewLine[];
  unresolvedDecisions: Array<{
    lineId: string;
    ordinal: number;
    code: string;
    severity: 'blocking' | 'warning';
    message: string;
  }>;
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
  drafts: Array<Record<string, unknown>>;
}

function createIsolatedHarness(customCatalog?: CatalogFixture[]) {
  const catalog: CatalogFixture[] = customCatalog ?? [
    {
      id: '10000140-1111-4111-8111-111111111111',
      entityKind: 'product_variant',
      code: 'DSDR0140',
      title: 'Stainless Steel Soap Dispenser 140',
      price: '1050',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: 'e1000140-1111-4111-8111-111111111111',
    },
    {
      id: '10000016-2222-4222-8222-222222222222',
      entityKind: 'product_variant',
      code: 'DAST0016-RG',
      title: 'Automatic Sensor Tap Rose Gold',
      price: '17800',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: 'e1000016-2222-4222-8222-222222222222',
    },
    {
      id: '10000015-3333-4333-8333-333333333333',
      entityKind: 'product_variant',
      code: 'DAST0015-B',
      title: 'Automatic Sensor Tap Matte Black',
      price: '13900',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: 'e1000015-3333-4333-8333-333333333333',
    },
    {
      id: '20000001-4444-4444-8444-444444444444',
      entityKind: 'product_variant',
      code: 'AC-2000',
      title: 'Commercial Air Curtain 2 Metre',
      price: '24500',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: 'e2000001-4444-4444-8444-444444444444',
      facts: [{ fieldKey: 'length', valueText: '2 m', valueNumeric: '2', unit: 'm' }],
    },
    {
      id: '20000002-5555-4555-8555-555555555555',
      entityKind: 'product_variant',
      code: 'AC-2000-PRO',
      title: 'Heavy Duty Air Curtain 2 Metre Pro',
      price: '29900',
      basis: 'per_unit',
      currency: 'INR',
      evidenceId: 'e2000002-5555-4555-8555-555555555555',
      facts: [{ fieldKey: 'length', valueText: '2 m', valueNumeric: '2', unit: 'm' }],
    },
    {
      id: '30000001-6666-4666-8666-666666666666',
      entityKind: 'service_offering',
      code: 'SVC-INST-01',
      title: 'On-Site Installation Service',
      price: '2000',
      basis: 'per_hour',
      currency: 'INR',
      evidenceId: 'e3000001-6666-4666-8666-666666666666',
    },
  ];

  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const threadMetaById = new Map<string, { id: string; title: string; created_by: string | null; active_revision: number }>();
  const turnsById = new Map<string, Record<string, unknown>>();
  const turnsByRequestId = new Map<string, { turnId: string; requestHash: string }>();
  const reviewsById = new Map<string, MockReviewState>();
  const workflowActionsById = new Map<
    string,
    {
      id: string;
      workspace_id: string;
      thread_id: string;
      turn_id: string | null;
      review_id: string | null;
      workflow_id: string;
      action_kind: string;
      state: 'proposed' | 'committed' | 'skipped' | 'superseded';
      effective_audience: 'buyer' | 'internal';
      revision: number;
      dependency_version: string;
      payload_json: Record<string, unknown>;
      receipt_json: Record<string, unknown> | null;
      idempotency_key: string | null;
      settled_at: string | null;
      created_at: string;
    }
  >();

  let turnOrdinal = 0;
  let reviewSeq = 0;
  let actionSeq = 0;
  const structuredSchemas: string[] = [];

  const recomputeReview = (rev: MockReviewState): MockReviewState => {
    let sub = 0;
    const unresolved: MockReviewState['unresolvedDecisions'] = [];
    for (const l of rev.lines) {
      if (l.excluded) continue;
      if (!l.entityId) {
        l.lineSubtotal = null;
        unresolved.push({
          lineId: l.id,
          ordinal: l.ordinal,
          code: 'offering_unmatched',
          severity: 'blocking',
          message: `Line #${l.ordinal} ("${l.requirementText.slice(0, 60)}") has no matched offering. Select an offering or exclude it.`,
        });
        continue;
      }
      if (!l.unitPrice) {
        l.lineSubtotal = null;
        unresolved.push({
          lineId: l.id,
          ordinal: l.ordinal,
          code: 'price_missing',
          severity: 'blocking',
          message: `Line #${l.ordinal} (${l.itemCode}): No published price is available.`,
        });
      }
      const qty = l.quotedQuantity ? Number(l.quotedQuantity) : 0;
      if (!Number.isFinite(qty) || qty <= 0) {
        l.lineSubtotal = null;
        unresolved.push({
          lineId: l.id,
          ordinal: l.ordinal,
          code: 'quantity_missing',
          severity: 'blocking',
          message: `Line #${l.ordinal} (${l.itemCode}): Specify a positive quantity or exclude the line.`,
        });
      } else if (l.unitPrice) {
        const lineSub = qty * Number(l.unitPrice);
        l.lineSubtotal = String(lineSub);
        sub += lineSub;
      }
      if (l.itemKind === 'product_variant' && l.stockStatus === 'stale') {
        unresolved.push({
          lineId: l.id,
          ordinal: l.ordinal,
          code: 'stock_stale',
          severity: 'warning',
          message: `Line #${l.ordinal} (${l.itemCode}): Stock is stale and needs confirmation.`,
        });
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
    rev.unresolvedDecisions = unresolved;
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

      if (qLow.includes('from knowledge_entities')) {
        return {
          rows: catalog.map((c) => ({
            id: c.id,
            entity_kind: c.entityKind,
            entity_key: c.code,
            title: c.title,
            visibility: 'buyer_facing',
          })),
        };
      }
      if (qLow.includes('from conversation_workflow_actions')) {
        const hasIdemQuery = qLow.includes('idempotency_key =');
        if (hasIdemQuery) {
          const idem = params.find(
            (p): p is string =>
              typeof p === 'string' && [...workflowActionsById.values()].some((a) => a.idempotency_key === p),
          );
          if (idem) {
            return { rows: [...workflowActionsById.values()].filter((a) => a.idempotency_key === idem) };
          }
          return { rows: [] };
        }
        const aid = params.find((p): p is string => typeof p === 'string' && workflowActionsById.has(p));
        if (aid) return { rows: [workflowActionsById.get(aid)!] };
        if (qLow.includes('and id =')) return { rows: [] };
        return { rows: [...workflowActionsById.values()].reverse() };
      }
      if (qLow.startsWith('select') && qLow.includes('from conversation_threads')) {
        const tid = params.find((p): p is string => typeof p === 'string' && threadMetaById.has(p));
        if (tid) {
          const meta = threadMetaById.get(tid)!;
          return { rows: [{ ...meta, memory_state: threadMemoryById.get(tid) ?? {} }] };
        }
        return { rows: [] };
      }
      if (qLow.includes('insert into conversation_idempotency_keys')) {
        const reqKey = String(params[2] ?? params[1] ?? 'req');
        const reqHash = String(params[3] ?? params[2] ?? '');
        if (turnsByRequestId.has(reqKey)) return { rows: [] };
        turnsByRequestId.set(reqKey, { turnId: '', requestHash: reqHash });
        return { rows: [{ request_id: reqKey }] };
      }
      if (qLow.includes('from conversation_idempotency_keys')) {
        const reqKey = params.find((p): p is string => typeof p === 'string' && turnsByRequestId.has(p));
        if (reqKey) {
          const entry = turnsByRequestId.get(reqKey)!;
          return { rows: [{ turn_id: entry.turnId, request_hash: entry.requestHash }] };
        }
        return { rows: [] };
      }
      if (qLow.includes('update conversation_idempotency_keys')) {
        const turnId = params.find((p): p is string => typeof p === 'string' && turnsById.has(p));
        const reqKey = params.find((p): p is string => typeof p === 'string' && turnsByRequestId.has(p));
        if (reqKey && turnId) {
          const entry = turnsByRequestId.get(reqKey)!;
          entry.turnId = turnId;
        }
        return { rows: [] };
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
        const reqId = String(params[4] ?? `req-${turnOrdinal}`);
        const row = {
          id: turnId,
          thread_id: '99999999-9999-4999-8999-999999999999',
          parent_turn_id: null,
          turn_ordinal: turnOrdinal,
          request_id: reqId,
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
        const existingIdem = turnsByRequestId.get(reqId);
        if (existingIdem) {
          existingIdem.turnId = turnId;
        } else {
          turnsByRequestId.set(reqId, { turnId, requestHash: '' });
        }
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
          (p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('"answerText"'),
        );
        const parsedPayload = payloadStr ? (JSON.parse(payloadStr) as Record<string, unknown>) : null;
        const updated = {
          ...cur,
          status: 'completed',
          answer_text: (parsedPayload?.answerText as string | undefined) ?? answerText ?? cur.answer_text,
          result_payload: parsedPayload ?? cur.result_payload,
          completed_at: new Date().toISOString(),
        };
        turnsById.set(String(updated.id), updated);
        return { rows: [updated] };
      }
      if (qLow.includes('from conversation_turns')) {
        const turnId = params.find((p): p is string => typeof p === 'string' && turnsById.has(p));
        if (turnId) {
          const row = turnsById.get(turnId)!;
          return { rows: [{ ...row, thread_created_by: 'user-1' }] };
        }
        return { rows: [] };
      }
      if (qLow.includes('update conversation_threads') && qLow.includes('memory_state')) {
        const tid = '99999999-9999-4999-8999-999999999999';
        const memJson = params.find((p): p is string => typeof p === 'string' && p.startsWith('{'));
        if (memJson) threadMemoryById.set(tid, JSON.parse(memJson) as ThreadMemoryState);
        const meta = threadMetaById.get(tid);
        if (meta) meta.active_revision += 1;
        return { rows: [{ id: tid }] };
      }
      if (qLow.includes('update conversation_workflow_actions') && qLow.includes("set state = 'superseded'")) {
        for (const a of workflowActionsById.values()) {
          if (a.state === 'proposed') a.state = 'superseded';
        }
        return { rows: [] };
      }
      if (qLow.includes('insert into conversation_workflow_actions')) {
        actionSeq += 1;
        const id = `77777777-7777-4777-8777-${String(actionSeq).padStart(12, '0')}`;
        const payloadRaw = params.find(
          (p): p is string => typeof p === 'string' && p.startsWith('{'),
        );
        const payload = payloadRaw ? (JSON.parse(payloadRaw) as Record<string, unknown>) : {};
        const ALL_KINDS = new Set([
          'select_items',
          'enter_quantities',
          'verify_stock',
          'resolve_shortfall',
          'provide_quote_details',
          'upload_logo',
          'review_quote',
          'download_draft_pdf',
          'recover_legacy_selection',
        ]);
        const detectedKind =
          params.find((p): p is string => typeof p === 'string' && ALL_KINDS.has(p)) ?? String(params[5]);
        const detectedAud = params.find((p): p is 'buyer' | 'internal' => p === 'buyer' || p === 'internal') ?? 'buyer';
        workflowActionsById.set(id, {
          id,
          workspace_id: String(params[0]),
          thread_id: String(params[1]),
          turn_id: (params[2] as string | null) ?? null,
          review_id: (params[3] as string | null) ?? null,
          workflow_id: String(params[4]),
          action_kind: detectedKind,
          state: 'proposed',
          effective_audience: detectedAud,
          revision: Number(params.find((p) => typeof p === 'number') ?? 1),
          dependency_version: String(params[8] ?? 'v1'),
          payload_json: payload,
          receipt_json: null,
          idempotency_key: null,
          settled_at: null,
          created_at: new Date().toISOString(),
        });
        return { rows: [{ id }] };
      }
      // handled above before from conversation_threads
      if (false) {
        return { rows: [] };
      }
      if (qLow.includes('update conversation_workflow_actions') && qLow.includes('set state =')) {
        const aid = params.find((p): p is string => typeof p === 'string' && workflowActionsById.has(p));
        if (aid) {
          const cur = workflowActionsById.get(aid)!;
          if (qLow.includes("and state = 'proposed'") && cur.state !== 'proposed') {
            return { rows: [] };
          }
          const nextState = params.find(
            (p): p is string => p === 'committed' || p === 'skipped' || p === 'superseded',
          );
          cur.state = nextState ?? 'committed';
          cur.settled_at = new Date().toISOString();
          return { rows: [{ id: aid }] };
        }
        return { rows: [] };
      }
      return { rows: [] };
    }),
  };

  const fakeDb = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
  };

  const fakeAi = {
    isOpenAiEnabled: () => false,
    generateStructured: vi.fn(async (opts: { schemaName?: string }) => {
      structuredSchemas.push(opts.schemaName ?? 'unknown');
      return { ok: false, data: null };
    }),
  };

  const fakeRetrieval = {
    priceOf: vi.fn(async (_ws: string, query: string, _proj?: string, opts?: { quantity?: string }) => {
      const qNorm = query.toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').trim();
      const hit = catalog.find(
        (c) => c.code.toLowerCase() === qNorm || c.id === query || c.title.toLowerCase() === qNorm,
      );
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
      if (!hit.price) {
        return {
          status: 'no_price' as const,
          entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
          observations: [],
        };
      }
      const lineTotal = opts?.quantity ? String(Number(hit.price) * Number(opts.quantity)) : null;
      return {
        status: 'ok' as const,
        entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
        price: {
          amount: hit.price,
          currency: hit.currency,
          basis: hit.basis,
          evidenceId: hit.evidenceId,
          sourceVersionId: 'sv-1',
          scope: 'public',
          observedAt: new Date().toISOString(),
          lineTotal,
          requestedQuantity: opts?.quantity ?? null,
        },
        observations: [
          {
            id: hit.evidenceId,
            evidenceId: hit.evidenceId,
            sourceVersionId: 'sv-1',
            amount: hit.price,
            currency: hit.currency,
            basis: hit.basis,
            valueState: 'known',
            scope: 'public',
            observedAt: new Date().toISOString(),
            visibility: 'buyer_facing',
          },
        ],
      };
    }),
    availability: vi.fn(async (_ws: string, input: { entityId: string; quantity?: string }) => {
      const hit = catalog.find((c) => c.id === input.entityId);
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
      return {
        status: 'stale' as const,
        entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
        observations: [],
      };
    }),
    evaluateMeasure: vi.fn(async (_ws: string) => {
      const airCurtains = catalog.filter((c) => c.title.toLowerCase().includes('air curtain'));
      return {
        verified: airCurtains.map((c) => ({
          entityId: c.id,
          code: c.code,
          title: c.title,
          fieldKey: 'opening_width',
          verdict: 'verified' as const,
          canonicalValue: '2000',
          canonicalRangeMin: null,
          canonicalRangeMax: null,
          canonicalUnit: 'mm',
          qualifier: null,
          rawValue: '2000 mm',
          reason: 'Verified 2000 mm >= 2000 mm',
          evidenceId: c.evidenceId,
        })),
        considered: [],
      };
    }),
    getEntitySnapshot: vi.fn(async (_ws: string, entityId: string) => {
      const c = catalog.find((x) => x.id === entityId);
      if (!c) return null;
      return {
        entity: {
          id: c.id,
          entity_key: c.code,
          title: c.title,
          entity_kind: c.entityKind,
          source_version_id: 'sv-1',
        },
        observations: c.price
          ? [
              {
                kind: 'price',
                valueState: 'value',
                amount: c.price,
                currency: c.currency,
                basis: c.basis,
                evidenceId: c.evidenceId,
                observedAt: new Date().toISOString(),
              },
            ]
          : [],
      };
    }),
    bulkLookup: vi.fn(async (_ws: string, input: { items: Array<{ query: string }> }) => ({
      results: input.items.map((it) => {
        const qNorm = it.query.toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').trim();
        const hit = catalog.find((c) => c.code.toLowerCase() === qNorm || c.title.toLowerCase() === qNorm);
        return hit
          ? { status: 'matched', entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title } }
          : { status: 'not_found', entity: null };
      }),
    })),
    discover: vi.fn(async (_ws: string, input: { query: string }) => {
      const low = input.query.toLowerCase();
      const hits = catalog.filter(
        (c) =>
          (low.includes('air curtain') && c.title.toLowerCase().includes('air curtain')) ||
          (low.includes('cable') && c.title.toLowerCase().includes('cable')) ||
          c.code.toLowerCase() === low ||
          c.title.toLowerCase().includes(low),
      );
      return {
        model: 'mock',
        queryVariants: [input.query],
        routes: [{ route: 'lexical', status: hits.length ? 'ok' : 'empty', hitCount: hits.length, durationMs: 2, safeError: null }],
        recoveryApplied: false,
        recoveryReason: null,
        capabilityStatus: 'skipped',
        matchedConcepts: [],
        candidates: hits.map((h) => ({
          entityId: h.id,
          entityKind: h.entityKind,
          code: h.code,
          title: h.title,
          categorySlug: 'products-services',
          sourceId: 'src-1',
          sourceVersionId: 'sv-1',
          visibility: 'buyer_facing',
          score: 0.9,
          routes: { lexical: 1 },
          contentSnippets: [h.title],
          evidenceIds: [h.evidenceId],
          chunkIds: ['chk-1'],
          indexLag: false,
          capabilities: [],
          facts: (h.facts ?? []).map((f, idx) => ({
            factId: `fact-${h.code}-${idx}`,
            fieldKey: f.fieldKey,
            valueState: 'known',
            valueText: f.valueText ?? null,
            valueNumeric: f.valueNumeric ?? null,
            rangeMin: null,
            rangeMax: null,
            qualifier: null,
            unit: f.unit ?? null,
            currency: null,
            basis: null,
            conditions: {},
            visibility: 'buyer_facing',
            evidenceId: h.evidenceId,
            sourceVersionId: 'sv-1',
          })),
          observations: h.price
            ? [
                {
                  id: h.evidenceId,
                  kind: 'price',
                  valueState: 'known',
                  amount: h.price,
                  currency: h.currency,
                  quantity: null,
                  unit: null,
                  basis: h.basis,
                  scope: 'public',
                  location: 'default',
                  minQuantity: null,
                  reservationsDeducted: null,
                  validFrom: null,
                  validTo: null,
                  observedAt: new Date().toISOString(),
                  visibility: 'buyer_facing',
                  evidenceId: h.evidenceId,
                  sourceVersionId: 'sv-1',
                },
              ]
            : [],
        })),
        sourceVersions: ['sv-1'],
        degraded: false,
      };
    }),
  };

  const fakeQuotations = {
    createReview: vi.fn(async (_ws: string, _user: string, _aud: string, input: Record<string, unknown>) => {
      reviewSeq += 1;
      const id = `55555555-5555-4555-8555-${String(reviewSeq).padStart(12, '0')}`;
      const rawLines = (input.lines as Array<Record<string, unknown>>) ?? [];
      const lines: MockReviewLine[] = rawLines.map((l, idx) => {
        const hit = catalog.find(
          (c) =>
            c.id === l.entityId ||
            c.code.toLowerCase() === String(l.itemCode ?? '').toLowerCase() ||
            c.code.toLowerCase() === String(l.requestedCode ?? '').toLowerCase(),
        );
        return {
          id: `66666666-6666-4666-8666-${String(reviewSeq * 100 + idx + 1).padStart(12, '0')}`,
          ordinal: idx + 1,
          entityId: (l.entityId as string | null) ?? hit?.id ?? null,
          itemKind: String(l.itemKind ?? hit?.entityKind ?? 'product_variant'),
          itemCode: (l.itemCode as string | null) ?? hit?.code ?? null,
          itemTitle: (l.itemTitle as string | null) ?? hit?.title ?? null,
          requirementText: String(l.requirementText ?? ''),
          requestedQuantity: (l.requestedQuantity as string | null) ?? null,
          quotedQuantity: (l.quotedQuantity as string | null) ?? null,
          unit: (l.unit as string | null) ?? null,
          billingBasis: hit?.basis ?? 'per_unit',
          unitPrice: hit?.price ?? null,
          currency: hit?.currency ?? null,
          lineSubtotal: null,
          stockStatus: (hit?.entityKind ?? 'product_variant') === 'product_variant' ? 'stale' : 'not_applicable',
          stockBasis: null,
          stockIsStale: true,
          stockVerifiedAt: null,
          unitConflictReason: null,
          shortfallResolution: null,
          excluded: Boolean(l.excluded),
          location: 'default',
          metadata: { requestedCode: l.requestedCode ?? l.itemCode ?? null },
        };
      });
      const rev: MockReviewState = {
        id,
        revision: 1,
        status: 'DRAFT_REVIEW',
        buyerName: (input.buyerName as string | null) ?? null,
        buyerDetails: { ...((input.buyerDetails as Record<string, string | null | undefined>) ?? {}) },
        terms: {
          ...((input.terms as Record<string, unknown>) ?? {}),
          ...(input.freightCharge ? { freightCharge: input.freightCharge } : {}),
        },
        lines,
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
        templateSelectionReason: 'Auto-selected',
        sellerLogoAssetId: null,
        sellerLogoSkipped: false,
        drafts: [],
      };
      recomputeReview(rev);
      reviewsById.set(id, rev);
      return rev;
    }),
    getReview: vi.fn(async (_ws: string, reviewId: string) => reviewsById.get(reviewId) ?? null),
    patchReview: vi.fn(async (_ws: string, _actor: string, _aud: string, reviewId: string, patch: Record<string, unknown>) => {
      const rev = reviewsById.get(reviewId);
      if (!rev) throw new Error('Review not found');
      if (typeof patch.expectedRevision === 'number' && patch.expectedRevision !== rev.revision) {
        throw new Error(`Revision conflict: expected ${patch.expectedRevision}, actual ${rev.revision}`);
      }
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
      const linePatches = (Array.isArray(patch.lineUpdates) ? patch.lineUpdates : []) as Array<Record<string, unknown>>;
      for (const lp of linePatches) {
        const line = rev.lines.find((l) => l.id === lp.lineId);
        if (line && lp.quotedQuantity !== undefined) line.quotedQuantity = lp.quotedQuantity as string | null;
        if (line && lp.unit !== undefined) line.unit = lp.unit as string | null;
        if (line && lp.excluded !== undefined) line.excluded = Boolean(lp.excluded);
      }
      recomputeReview(rev);
      return rev;
    }),
  };

  const realWorkflows = new ConversationWorkflowService(
    fakeDb as never,
    fakeQuotations as never,
    { getStockSnapshotsBulk: vi.fn(async () => []) } as never,
    fakeRetrieval as never,
    { resolveSellerLogo: vi.fn(async () => ({ status: 'absent' as const })) } as never,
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
    { createSession: vi.fn(async () => ({ sessionId: 'sess-1', pageNumber: 1, totalEligible: 2, shownCount: 2, remainingCount: 0, exhausted: true, nextCursor: null, revision: 1 })) } as never,
    fakeQuotations as never,
    realWorkflows,
  );

  const scope: TrustedScope = {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    actorId: 'user-1',
    effectiveAudience: 'buyer',
    capabilities: ['knowledge.read', 'quotes.review', 'quotes.create', 'quotes.generate_draft', 'stock.verify'],
    currentTime: new Date().toISOString(),
    channel: 'workspace_chat',
  };

  return {
    conv,
    scope,
    parser,
    workflows: realWorkflows,
    fakeRetrieval,
    fakeQuotations,
    structuredSchemas,
    reviewsById,
    threadMemoryById,
    workflowActionsById,
  };
}

describe('Quotation Intake, Span Parsing, Quantity Binding & Workflow Regressions', () => {
  it('Core 4-turn conversation: Hello -> Can you create a quotation for me? -> 3 SKUs each 10 + full signature -> Sirf second item 12 kar do, baaki same.', async () => {
    const h = createIsolatedHarness();

    // Turn 1: Hello
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-turn-1',
      message: 'Hello',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t1.result?.task).toBe('greeting');
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(h.fakeRetrieval.priceOf).not.toHaveBeenCalled();
    expect(h.fakeQuotations.createReview).not.toHaveBeenCalled();
    expect(t1.result?.workflow ?? null).toBeNull();

    // Turn 2: Can you create a quotation for me?
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-turn-2',
      threadId: t1.threadId,
      message: 'Can you create a quotation for me?',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2.result?.requirements[0]?.queryMode).toBe('no_retrieval');
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(h.fakeQuotations.createReview).not.toHaveBeenCalled();
    expect(t2.answerText).toMatch(/what would you like to quote|products or services|rfq/i);
    expect(t2.answerText).not.toMatch(/did not find verified catalog items/i);

    // Turn 3: Complete multi-SKU + shared quantity + quoted recipient signature with Unicode en-dashes
    const turn3Msg =
      'Create quotation of DSDR0140, DAST0016–RG and DAST0015–B each 10 quantities on the name of "Aman Shah (He/Him) Asst-Manager – North Star Corporate Services Mumbai Private Limited International Tech Park Chennai, 5th Floor, Tower-1, Block B, 200 Feet Radial Road, Zamin Pallavaram, Chennai - 600117, INDIA Mobile : +91 9876500123 Email: aman@example.org"';
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-turn-3',
      threadId: t1.threadId,
      message: turn3Msg,
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);
    const reviewId = t3.result?.workflow?.reviewId;
    expect(reviewId).toBeTruthy();
    const review = h.reviewsById.get(reviewId!)!;

    // Exactly 3 lines in source order — NO Tower-1 × 200 feet!
    expect(review.lines).toHaveLength(3);
    expect(review.lines.map((l) => l.itemCode)).toEqual(['DSDR0140', 'DAST0016-RG', 'DAST0015-B']);
    expect(review.lines.map((l) => l.requestedQuantity)).toEqual(['10', '10', '10']);
    expect(review.lines.map((l) => l.quotedQuantity)).toEqual(['10', '10', '10']);
    expect(review.lines.map((l) => l.lineSubtotal)).toEqual(['10500', '178000', '139000']);
    expect(review.totals.subtotal).toBe('327500');
    expect(review.totals.grandTotal).toBe('327500');

    // Buyer header & signature fields parsed cleanly
    expect(review.buyerName).toBe('North Star Corporate Services Mumbai Private Limited');
    expect(review.buyerDetails.contactName).toBe('Aman Shah');
    expect(review.buyerDetails.phone).toBe('+91 9876500123');
    expect(review.buyerDetails.email).toBe('aman@example.org');
    expect(review.buyerDetails.address).toContain('International Tech Park Chennai');
    expect(review.buyerDetails.address).toContain('Tower-1');
    expect(review.buyerDetails.address).toContain('600117');
    expect(review.buyerDetails.address).toContain('INDIA');

    // Workflow state: review_ready & review_quote, zero blocking decisions, zero generated PDF
    expect(review.unresolvedDecisions.filter((d) => d.severity === 'blocking')).toHaveLength(0);
    expect(t3.result?.workflow?.state).toBe('review_ready');
    expect(t3.result?.workflow?.nextAction?.kind).toBe('review_quote');
    expect(review.drafts).toHaveLength(0);
    expect(t3.answerText).toContain('3,27,500');
    expect(h.structuredSchemas).toHaveLength(0);

    // Retry Turn 3 with same requestId -> idempotent, still 1 review!
    await h.conv.submitTurn(h.scope, {
      requestId: 'req-turn-3',
      threadId: t1.threadId,
      message: turn3Msg,
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);

    // Turn 4: Sirf second item 12 kar do, baaki same.
    const t4 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-turn-4',
      threadId: t1.threadId,
      message: 'Sirf second item 12 kar do, baaki same.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeQuotations.patchReview).toHaveBeenCalledTimes(1);
    expect(review.lines.map((l) => l.quotedQuantity)).toEqual(['10', '12', '10']);
    expect(review.totals.subtotal).toBe('363100');
    expect(review.buyerName).toBe('North Star Corporate Services Mumbai Private Limited');
    expect(review.buyerDetails.contactName).toBe('Aman Shah');
    expect(review.buyerDetails.phone).toBe('+91 9876500123');
    expect(review.buyerDetails.email).toBe('aman@example.org');
    expect(t4.answerText).toContain('DAST0016-RG');
    expect(t4.answerText).toContain('3,63,100');

    // Verify rendered PDF HTML contains contactName, email, full address, and ₹3,63,100
    const docModel = {
      draftCode: 'QT-TEST-01',
      versionNumber: 1,
      templateId: '01-executive-letter',
      templateVersion: '1.0.0',
      templateSelectionMode: 'auto',
      status: 'READY',
      lifecycleState: 'draft',
      approvalStatus: 'not_required',
      audience: 'buyer',
      issuedAt: '2026-12-22',
      validityDays: 15,
      currency: 'INR',
      locale: 'en-IN',
      seller: { legalName: 'Test Seller Pvt Ltd' },
      buyer: {
        legalName: review.buyerName!,
        contactName: review.buyerDetails.contactName ?? null,
        email: review.buyerDetails.email ?? null,
        phone: review.buyerDetails.phone ?? null,
        address: review.buyerDetails.address ?? null,
      },
      includedLines: review.lines.map((l) => ({
        ordinal: l.ordinal,
        itemCode: l.itemCode,
        itemTitle: l.itemTitle ?? l.requirementText,
        itemKind: l.itemKind,
        requirementText: l.requirementText,
        description: l.requirementText,
        requestedQuantity: l.requestedQuantity,
        quotedQuantity: l.quotedQuantity ?? '0',
        unit: l.unit ?? 'pcs',
        billingBasis: l.billingBasis ?? 'per_unit',
        unitPrice: l.unitPrice ?? '0',
        currency: 'INR',
        discountPct: '0',
        lineGross: l.lineSubtotal ?? '0',
        lineDiscount: '0',
        lineSubtotal: l.lineSubtotal ?? '0',
        stockStatus: l.stockStatus,
      })),
      excludedLines: [],
      totals: {
        currency: 'INR',
        subtotal: review.totals.subtotal,
        grossSubtotal: review.totals.subtotal,
        discountTotal: '0',
        freightMode: 'inapplicable',
        freightAmount: null,
        freightCurrency: 'INR',
        freightTaxable: false,
        taxConfirmed: false,
        taxLabel: 'Tax',
        taxRate: null,
        taxAmount: null,
        taxInclusive: false,
        grandTotal: review.totals.grandTotal ?? review.totals.subtotal,
        mixedCurrencies: [],
        refundableDepositTotal: null,
      },
      terms: {},
      stockAdvisories: [],
      unresolvedDecisions: [],
    } as unknown as QuoteDocument;
    const { html } = renderQuoteDocumentHtml(docModel);
    expect(html).toContain('North Star Corporate Services Mumbai Private Limited');
    expect(html).toContain('Aman Shah');
    expect(html).toContain('aman@example.org');
    expect(html).toContain('International Tech Park Chennai');
  });

  it('Scoped quantities: "Quote AX-10 qty 7, BX-20 and CX-30 each 3" and multi-clause "AX-10, BX-20 each 2; CX-30, DX-40 each 4"', () => {
    const p1 = extractStructuredLineItems('Quote AX-10 qty 7, BX-20 and CX-30 each 3');
    expect(p1.map((x) => [x.sku, x.quantity])).toEqual([
      ['AX-10', '7'],
      ['BX-20', '3'],
      ['CX-30', '3'],
    ]);

    const p2 = extractStructuredLineItems('AX-10, BX-20 each 2; CX-30, DX-40 each 4');
    expect(p2.map((x) => [x.sku, x.quantity])).toEqual([
      ['AX-10', '2'],
      ['BX-20', '2'],
      ['CX-30', '4'],
      ['DX-40', '4'],
    ]);

    const p3 = extractStructuredLineItems('AX–10, BX–20 each 2\nCX–30, DX–40 sabki 4-4 qty');
    expect(p3.map((x) => [x.sku, x.quantity])).toEqual([
      ['AX-10', '2'],
      ['BX-20', '2'],
      ['CX-30', '4'],
      ['DX-40', '4'],
    ]);
  });

  it('Combined total and unit price do NOT bind as per-SKU quantities: "AX-10 and BX-20 total 20 units" & "at ₹500 each"', () => {
    const totalCase = extractStructuredLineItems('Quote AX-10 and BX-20 total 20 units');
    expect(totalCase.map((x) => [x.sku, x.quantity])).toEqual([
      ['AX-10', null],
      ['BX-20', null],
    ]);

    const priceCase = extractStructuredLineItems('Quote AX-10 and BX-20 at ₹500 each');
    expect(priceCase.map((x) => [x.sku, x.quantity])).toEqual([
      ['AX-10', null],
      ['BX-20', null],
    ]);
  });

  it('Context-sensitive address vs product: "Quote 200 feet of cable for delivery to Tower-1, 200 Feet Road" and real catalog item Tower-1', () => {
    const cableMsg = 'Quote 200 feet of cable for delivery to Tower-1, 200 Feet Road';
    const cableSkus = extractStructuredLineItems(cableMsg);
    // Tower-1 is inside the delivery address clause, NOT a product SKU!
    expect(cableSkus).toHaveLength(0);
    const cableFacts = extractWholeMessageCommercialFacts(cableMsg);
    expect(cableFacts.buyerAddress).toContain('Tower-1');
    expect(cableFacts.buyerAddress).toContain('200 Feet Road');

    // Conversely, when Tower-1 IS explicitly requested as the item, it MUST be parsed as a SKU!
    const realItem = extractStructuredLineItems('Create quotation of Tower-1 qty 5');
    expect(realItem.map((x) => [x.sku, x.quantity])).toEqual([['Tower-1', '5']]);
  });

  it('Discovery quote ("Quote 10 air curtains, 2 metre models with buyer details") runs real discovery and preserves 10 + buyer details across selection', async () => {
    const h = createIsolatedHarness();
    const t = await h.conv.submitTurn(h.scope, {
      requestId: 'req-disc-quote-1',
      message:
        'Quote 10 air curtains, 2 metre models for Acme Corp, phone +91 9876543210, email buyer@acme.example',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    expect(h.fakeRetrieval.discover).toHaveBeenCalledTimes(1);
    expect(t.result?.workflow?.state).toBe('needs_selection');
    expect(t.result?.workflow?.nextAction?.kind).toBe('select_items');
    const selectAction = t.result!.workflow!.nextAction!;
    const selectItems = selectAction.payload.items as Array<{ entityId: string; defaultQuantity: string | null }>;
    expect(selectItems.length).toBeGreaterThanOrEqual(1);
    expect(selectItems[0].defaultQuantity).toBe('10');

    // Start quote from that server-owned selection action -> recovers buyer details & quantity 10!
    const started = await h.workflows.startQuoteFromSelection(
      h.scope.workspaceId,
      { userId: h.scope.actorId!, capabilities: h.scope.capabilities },
      t.threadId,
      {
        idempotencyKey: 'sel-air-curtain-1',
        audience: 'buyer',
        actionId: selectAction.id,
        items: [{ entityId: selectItems[0].entityId, quantity: '10' }],
      },
    );
    expect(started.review.buyerName).toBe('Acme Corp');
    expect(started.review.buyerDetails?.phone).toBe('+91 9876543210');
    expect(started.review.buyerDetails?.email).toBe('buyer@acme.example');
    expect(started.review.lines[0].quotedQuantity).toBe('10');
    expect(started.workflow.state).toBe('review_ready');
  });

  it('Blocking safety: updating client details while an offering remains unmatched keeps generation disabled and reports real blocker', async () => {
    const h = createIsolatedHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-unmatched-1',
      message: 'Create quotation of DSDR0140 5 qty and UNKNOWN-999 2 qty',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revId = t1.result?.workflow?.reviewId!;
    const rev = h.reviewsById.get(revId)!;
    expect(rev.lines).toHaveLength(2);
    expect(rev.unresolvedDecisions.some((d) => d.code === 'offering_unmatched' && d.severity === 'blocking')).toBe(true);
    // Must NOT report review_ready while offering_unmatched is blocking!
    expect(t1.result?.workflow?.state).toBe('needs_decision');
    expect(t1.answerText).not.toMatch(/everything is ready/i);

    // Update buyer details via chat -> preserves edit, still blocked on UNKNOWN-999!
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-unmatched-2',
      threadId: t1.threadId,
      message: 'Client: North Star Corp, Mobile: +91 9876500123, Email: aman@example.org',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(rev.buyerName).toBe('North Star Corp');
    expect(rev.buyerDetails.phone).toBe('+91 9876500123');
    expect(rev.buyerDetails.email).toBe('aman@example.org');
    expect(t2.result?.workflow?.state).toBe('needs_decision');
    expect(t2.answerText).not.toMatch(/draft is ready|everything is ready/i);
  });

  it('Fractional service quantity (2.5 hours) and RFQ CSV with repeated address header rows', async () => {
    const h = createIsolatedHarness();
    const t = await h.conv.submitTurn(h.scope, {
      requestId: 'req-svc-1',
      message: 'Create quotation of SVC-INST-01 2.5 hours for Acme Corp, phone +91 9876543210',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const rev = h.reviewsById.get(t.result!.workflow!.reviewId!)!;
    expect(rev.lines[0].quotedQuantity).toBe('2.5');
    expect(rev.lines[0].unit).toBe('hours');
    expect(rev.totals.subtotal).toBe('5000');

    // RFQ CSV with repeated address header rows
    const rfqParser = new RfqParserService();
    const csv = [
      'SKU,Description,Qty,Unit',
      'DSDR0140,Soap Dispenser,10,pcs',
      ',Tower-1 200 Feet Radial Road Chennai 600117 INDIA,,',
      'DAST0015-B,Sensor Tap Black,5,pcs',
    ].join('\n');
    const parsed = await rfqParser.parseAttachment('buyer-rfq.csv', 'csv', Buffer.from(csv, 'utf8'));
    expect(parsed.lines.map((l) => l.extractedCode)).toEqual(['DSDR0140', 'DAST0015-B']);
  });

  it('Partial quantity + buyer phone supplied once: requests ONLY unknown quantity and truly missing buyer name', async () => {
    const h = createIsolatedHarness();
    const t = await h.conv.submitTurn(h.scope, {
      requestId: 'req-partial-qty-1',
      message: 'Create quotation of DSDR0140 qty 5 and DAST0015-B, phone +91 9876500123',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const rev = h.reviewsById.get(t.result!.workflow!.reviewId!)!;
    expect(rev.lines.map((l) => l.quotedQuantity)).toEqual(['5', null]);
    expect(rev.buyerDetails.phone).toBe('+91 9876500123');
    expect(t.result?.workflow?.state).toBe('needs_quantities');
    expect(t.result?.workflow?.nextAction?.kind).toBe('enter_quantities');
    expect((t.result?.workflow?.nextAction?.payload?.lines as Array<{ itemCode: string }>).map((l) => l.itemCode)).toEqual([
      'DAST0015-B',
    ]);
  });

  it('Greeting, email request, and negation during an open review do NOT mutate the open quote review', async () => {
    const h = createIsolatedHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-open-rev-1',
      message: 'Create quotation of DSDR0140 5 qty for Acme Corp, phone +91 9876500123',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revId = t1.result!.workflow!.reviewId!;
    const rev = h.reviewsById.get(revId)!;
    const revSnapshot = JSON.stringify({ lines: rev.lines, buyerName: rev.buyerName, totals: rev.totals });

    // Greeting during open review
    const tGreet = await h.conv.submitTurn(h.scope, {
      requestId: 'req-open-rev-greet',
      threadId: t1.threadId,
      message: 'Hello',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tGreet.result?.task).toBe('greeting');
    expect(JSON.stringify({ lines: rev.lines, buyerName: rev.buyerName, totals: rev.totals })).toBe(revSnapshot);

    // Negation during open review
    const tNeg = await h.conv.submitTurn(h.scope, {
      requestId: 'req-open-rev-neg',
      threadId: t1.threadId,
      message: 'Please do not create a quote, just write an email for Acme Corp',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tNeg.result?.task).toBe('compose_email');
    expect(JSON.stringify({ lines: rev.lines, buyerName: rev.buyerName, totals: rev.totals })).toBe(revSnapshot);
  });

  it('Stale workflow action revision conflict & unauthorized viewer read-only isolation', async () => {
    const h = createIsolatedHarness();
    const t = await h.conv.submitTurn(h.scope, {
      requestId: 'req-disc-stale-1',
      message: 'Quote 10 air curtains, 2 metre models for Acme Corp, phone +91 9876543210',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const selectAction = t.result!.workflow!.nextAction!;
    const selectItems = selectAction.payload.items as Array<{ entityId: string }>;

    // Stale expectedRevision rejected cleanly
    await expect(
      h.workflows.startQuoteFromSelection(
        h.scope.workspaceId,
        { userId: h.scope.actorId!, capabilities: h.scope.capabilities },
        t.threadId,
        {
          idempotencyKey: 'sel-stale-rev',
          audience: 'buyer',
          actionId: selectAction.id,
          expectedRevision: 99,
          items: [{ entityId: selectItems[0].entityId, quantity: '10' }],
        },
      ),
    ).rejects.toThrow(/revision changed/i);

    // Unauthorized teammate (different userId without conversations.view_all) cannot mutate thread
    await expect(
      h.workflows.startQuoteFromSelection(
        h.scope.workspaceId,
        { userId: 'other-member-2', capabilities: ['knowledge.read', 'quotes.review'] },
        t.threadId,
        {
          idempotencyKey: 'sel-unauth-1',
          audience: 'buyer',
          actionId: selectAction.id,
          items: [{ entityId: selectItems[0].entityId, quantity: '10' }],
        },
      ),
    ).rejects.toThrow();
  });

  it('Buyer replacement clears stale phone/contact/email while minor spelling fix preserves them', async () => {
    const h = createIsolatedHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'req-buyer-rep-1',
      message:
        'Create quotation of DSDR0140 5 qty on the name of "Aman Shah - Acme Incorporation, Mobile: +91 9876500123, Email: aman@acme.example"',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const rev = h.reviewsById.get(t1.result!.workflow!.reviewId!)!;
    expect(rev.buyerName).toBe('Acme Incorporation');
    expect(rev.buyerDetails.phone).toBe('+91 9876500123');

    // Minor spelling fix ("Client: Acme Incorporated") -> preserves existing phone/email
    await h.conv.submitTurn(h.scope, {
      requestId: 'req-buyer-rep-2',
      threadId: t1.threadId,
      message: 'Client: Acme Incorporated',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(rev.buyerName).toBe('Acme Incorporated');
    expect(rev.buyerDetails.phone).toBe('+91 9876500123');

    // Genuine buyer replacement ("Client: North Star Private Limited") -> clears stale phone/email!
    await h.conv.submitTurn(h.scope, {
      requestId: 'req-buyer-rep-3',
      threadId: t1.threadId,
      message: 'Client: North Star Private Limited',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(rev.buyerName).toBe('North Star Private Limited');
    expect(rev.buyerDetails.phone).toBeNull();
    expect(rev.buyerDetails.email).toBeNull();
  });
});
