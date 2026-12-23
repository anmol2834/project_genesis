/**
 * Reproduction & regression suite for conversational sales/support routing,
 * deferral & presentation objection handling, capacity/volume unit conversion,
 * address No.XXX non-theft, multi-offering plain-name quoting, cardinality
 * control (1/2/3/10/100), RFQ multi-demand & shared-total safety, and
 * 105-line batch selection/pagination/deselection invariants.
 */
import { describe, expect, it, vi } from 'vitest';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import {
  RequestParserService,
  extractMeasurePredicates,
  extractStructuredLineItems,
  extractWholeMessageCommercialFacts,
} from './services/request-parser.service.js';
import { convertUnit } from '../knowledge/domain/measure-registry.js';
import { RfqParserService } from '../rfq/services/rfq-parser.service.js';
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

interface CatalogItem {
  id: string;
  entityKind: 'product_variant' | 'service_offering';
  code: string;
  title: string;
  price: string;
  basis: string;
  currency: string;
  capacityMl?: number;
  evidenceId: string;
}

const DEFAULT_CATALOG: CatalogItem[] = [
  {
    id: '10000000-0000-4000-8000-000000000100',
    entityKind: 'product_variant',
    code: 'DSDR0100',
    title: 'Silver Rectangle Soap Dispenser 1100ml',
    price: '2350',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 1100,
    evidenceId: 'ev-dsdr0100',
  },
  {
    id: '10000000-0000-4000-8000-000000000101',
    entityKind: 'product_variant',
    code: 'DSDR0101',
    title: 'Silver Rectangle Soap Dispenser 500ml',
    price: '1250',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 500,
    evidenceId: 'ev-dsdr0101',
  },
  {
    id: '10000000-0000-4000-8000-000000000102',
    entityKind: 'product_variant',
    code: 'DSDR0102',
    title: 'Silver Rectangle Soap Dispenser 1000ml',
    price: '1950',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 1000,
    evidenceId: 'ev-dsdr0102',
  },
  {
    id: '10000000-0000-4000-8000-000000000103',
    entityKind: 'product_variant',
    code: 'DSDR0103',
    title: 'White Oval Soap Dispenser 500ml',
    price: '980',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 500,
    evidenceId: 'ev-dsdr0103',
  },
  {
    id: '10000000-0000-4000-8000-000000000104',
    entityKind: 'product_variant',
    code: 'DSDR0104',
    title: 'Black Wall Mount Soap Dispenser 1000ml',
    price: '1890',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 1000,
    evidenceId: 'ev-dsdr0104',
  },
  {
    id: '10000000-0000-4000-8000-000000000105',
    entityKind: 'product_variant',
    code: 'DSDR0105',
    title: 'Matte Steel Soap Dispenser 500ml',
    price: '1490',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 500,
    evidenceId: 'ev-dsdr0105',
  },
  {
    id: '10000000-0000-4000-8000-000000000106',
    entityKind: 'product_variant',
    code: 'DSDR0106',
    title: 'Chrome Soap Dispenser 800ml',
    price: '1650',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 800,
    evidenceId: 'ev-dsdr0106',
  },
  {
    id: '10000000-0000-4000-8000-000000000201',
    entityKind: 'product_variant',
    code: 'LIQ-SOAP-01',
    title: 'Liquid Soap 5L Refill',
    price: '450',
    basis: 'per_unit',
    currency: 'INR',
    capacityMl: 5000,
    evidenceId: 'ev-liqsoap',
  },
  {
    id: '10000000-0000-4000-8000-000000000301',
    entityKind: 'service_offering',
    code: 'SVC-CLEAN-01',
    title: 'Deep Cleaning Visit',
    price: '1500',
    basis: 'per_visit',
    currency: 'INR',
    evidenceId: 'ev-clean',
  },
];

function createHarness(catalog: CatalogItem[] = DEFAULT_CATALOG) {
  let turnOrdinal = 0;
  let reviewSeq = 0;
  let actionSeq = 0;
  const threadMetaById = new Map<string, { id: string; title: string; created_by: string; active_revision: number }>();
  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const turnsById = new Map<string, Record<string, unknown>>();
  const turnsByReq = new Map<string, { turnId: string; requestHash: string }>();
  const workflowActionsById = new Map<string, Record<string, unknown>>();
  const reviewsById = new Map<string, Record<string, unknown>>();

  const recomputeReview = (rev: Record<string, unknown>) => {
    const lines = rev.lines as Array<Record<string, unknown>>;
    const unresolved: Array<{ lineId: string; ordinal: number; code: string; severity: 'blocking' | 'warning'; message: string }> = [];
    let subtotal = 0;
    for (const l of lines) {
      if (l.excluded) continue;
      if (!l.entityId) {
        unresolved.push({
          lineId: String(l.id),
          ordinal: Number(l.ordinal),
          code: 'offering_unmatched',
          severity: 'blocking',
          message: `Line #${String(l.ordinal)} could not be matched.`,
        });
        continue;
      }
      if (!l.quotedQuantity || Number(l.quotedQuantity) <= 0) {
        unresolved.push({
          lineId: String(l.id),
          ordinal: Number(l.ordinal),
          code: 'quantity_missing',
          severity: 'blocking',
          message: `Quantity missing for ${String(l.itemCode ?? l.requirementText)}.`,
        });
        continue;
      }
      if (l.unitPrice) {
        const lineSub = Number(l.unitPrice) * Number(l.quotedQuantity);
        l.lineSubtotal = String(lineSub);
        subtotal += lineSub;
      }
    }
    rev.unresolvedDecisions = unresolved;
    rev.totals = {
      currency: 'INR',
      subtotal: String(subtotal),
      grossSubtotal: String(subtotal),
      discountTotal: '0',
      freightMode: 'inapplicable',
      freightAmount: null,
      freightCurrency: 'INR',
      freightTaxable: false,
      taxConfirmed: false,
      taxAmount: null,
      taxLabel: 'Tax',
      taxInclusive: false,
      grandTotal: String(subtotal),
      mixedCurrencies: [],
      refundableDepositTotal: null,
    };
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
        if (qLow.includes('idempotency_key =')) {
          const idem = params.find(
            (p): p is string => typeof p === 'string' && [...workflowActionsById.values()].some((a) => a.idempotency_key === p),
          );
          return { rows: idem ? [...workflowActionsById.values()].filter((a) => a.idempotency_key === idem) : [] };
        }
        const aid = params.find((p): p is string => typeof p === 'string' && workflowActionsById.has(p));
        if (aid) return { rows: [workflowActionsById.get(aid)!] };
        if (qLow.includes('and id =')) return { rows: [] };
        return { rows: [...workflowActionsById.values()].reverse() };
      }
      if (qLow.startsWith('select') && qLow.includes('from conversation_threads')) {
        const tid = params.find((p): p is string => typeof p === 'string' && threadMetaById.has(p));
        if (tid) {
          return { rows: [{ ...threadMetaById.get(tid)!, memory_state: threadMemoryById.get(tid) ?? {} }] };
        }
        return { rows: [] };
      }
      if (qLow.includes('insert into conversation_idempotency_keys')) {
        const reqKey = String(params[2] ?? params[1] ?? 'req');
        const reqHash = String(params[3] ?? params[2] ?? '');
        if (turnsByReq.has(reqKey)) return { rows: [] };
        turnsByReq.set(reqKey, { turnId: '', requestHash: reqHash });
        return { rows: [{ request_id: reqKey }] };
      }
      if (qLow.includes('from conversation_idempotency_keys')) {
        const reqKey = params.find((p): p is string => typeof p === 'string' && turnsByReq.has(p));
        if (reqKey) {
          const e = turnsByReq.get(reqKey)!;
          return { rows: [{ turn_id: e.turnId, request_hash: e.requestHash }] };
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
        const existing = turnsByReq.get(reqId);
        if (existing) existing.turnId = turnId;
        else turnsByReq.set(reqId, { turnId, requestHash: '' });
        return { rows: [row] };
      }
      if (qLow.includes('update conversation_turns')) {
        const turnId = params.find((p): p is string => typeof p === 'string' && turnsById.has(p));
        const cur = turnId ? turnsById.get(turnId)! : [...turnsById.values()].at(-1)!;
        const payloadStr = params.find((p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('"answerText"'));
        const parsedPayload = payloadStr ? (JSON.parse(payloadStr) as Record<string, unknown>) : null;
        const updated = {
          ...cur,
          status: 'completed',
          answer_text: (parsedPayload?.answerText as string | undefined) ?? cur.answer_text,
          result_payload: parsedPayload ?? cur.result_payload,
          completed_at: new Date().toISOString(),
        };
        turnsById.set(String(updated.id), updated);
        return { rows: [updated] };
      }
      if (qLow.includes('from conversation_turns')) {
        if (qLow.includes('request_id =')) {
          const matchedReq = params.find((p): p is string => typeof p === 'string' && turnsByReq.has(p));
          if (!matchedReq) return { rows: [] };
          const tid = turnsByReq.get(matchedReq)!.turnId;
          const row = turnsById.get(tid);
          return row ? { rows: [{ ...row, request_hash: turnsByReq.get(matchedReq)!.requestHash, thread_created_by: 'user-1' }] } : { rows: [] };
        }
        const turnId = params.find((p): p is string => typeof p === 'string' && turnsById.has(p));
        if (turnId) return { rows: [{ ...turnsById.get(turnId)!, thread_created_by: 'user-1' }] };
        return { rows: [...turnsById.values()] };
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
        const payloadRaw = params.find((p): p is string => typeof p === 'string' && p.startsWith('{'));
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
        const detectedKind = params.find((p): p is string => typeof p === 'string' && ALL_KINDS.has(p)) ?? 'select_items';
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
          dependency_version: 'v1',
          payload_json: payload,
          receipt_json: null,
          idempotency_key: null,
          settled_at: null,
          created_at: new Date().toISOString(),
        });
        return { rows: [{ id }] };
      }
      if (qLow.includes('update conversation_workflow_actions') && qLow.includes('set state =')) {
        const aid = params.find((p): p is string => typeof p === 'string' && workflowActionsById.has(p));
        if (aid) {
          const cur = workflowActionsById.get(aid)!;
          if (qLow.includes("and state = 'proposed'") && cur.state !== 'proposed') {
            return { rows: [] };
          }
          cur.state = qLow.includes("'skipped'") ? 'skipped' : qLow.includes("'superseded'") ? 'superseded' : 'committed';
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
    generateStructured: vi.fn(async () => ({ ok: false, data: null })),
  };

  const fakeRetrieval = {
    priceOf: vi.fn(async (_ws: string, query: string, _proj?: string, opts?: { quantity?: string }) => {
      const qNorm = query.toLowerCase().trim();
      const hit = catalog.find((c) => c.code.toLowerCase() === qNorm || c.id === query || c.title.toLowerCase() === qNorm);
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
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
          lineTotal: opts?.quantity ? String(Number(hit.price) * Number(opts.quantity)) : null,
          requestedQuantity: opts?.quantity ?? null,
        },
        observations: [],
      };
    }),
    availability: vi.fn(async (_ws: string, input: { entityId: string }) => {
      const hit = catalog.find((c) => c.id === input.entityId);
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
      return {
        status: 'stale' as const,
        entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
        observations: [],
      };
    }),
    evaluateMeasure: vi.fn(async (_ws: string, input: { predicate: { measureKey: string; value: string | number; unit: string; operator: string } }) => {
      const targetMl = convertUnit(input.predicate.value, input.predicate.unit, 'volume')?.value.toNumber() ?? Number(input.predicate.value);
      const considered = catalog
        .filter((c) => c.capacityMl !== undefined)
        .map((c) => {
          const ok = input.predicate.operator === '=' ? c.capacityMl === targetMl : (c.capacityMl ?? 0) >= targetMl;
          return {
            entityId: c.id,
            code: c.code,
            title: c.title,
            fieldKey: 'capacity',
            verdict: ok ? ('verified' as const) : ('below_threshold' as const),
            canonicalValue: String(c.capacityMl),
            canonicalRangeMin: null,
            canonicalRangeMax: null,
            canonicalUnit: 'ml',
            qualifier: null,
            rawValue: `${c.capacityMl} ml`,
            reason: ok ? `Verified ${c.capacityMl} ml` : `${c.capacityMl} ml does not match ${targetMl} ml`,
            evidenceId: c.evidenceId,
          };
        });
      return { verified: considered.filter((x) => x.verdict === 'verified'), considered };
    }),
    getEntitySnapshot: vi.fn(async (_ws: string, entityId: string) => {
      const c = catalog.find((x) => x.id === entityId);
      if (!c) return null;
      return {
        entity: { id: c.id, entity_key: c.code, title: c.title, entity_kind: c.entityKind, source_version_id: 'sv-1' },
        observations: [
          {
            kind: 'price',
            valueState: 'value',
            amount: c.price,
            currency: c.currency,
            basis: c.basis,
            evidenceId: c.evidenceId,
            observedAt: new Date().toISOString(),
          },
        ],
      };
    }),
    discover: vi.fn(async (_ws: string, input: { query: string }) => {
      const low = input.query.toLowerCase();
      const hits = catalog.filter((c) => {
        const t = c.title.toLowerCase();
        if (low.includes('soap dispenser') && t.includes('soap dispenser')) return true;
        if (low.includes('liquid soap') && t.includes('liquid soap')) return true;
        if (low.includes('cleaning') && t.includes('cleaning')) return true;
        return t.includes(low) || low.includes(c.code.toLowerCase());
      });
      // Simulate real-world broad retrieval returning all soap dispensers if query mentions soap dispenser
      const effectiveHits = hits.length > 0 ? hits : catalog.slice(0, 7);
      return {
        model: 'mock',
        queryVariants: [input.query],
        routes: [{ route: 'lexical', status: 'ok', hitCount: effectiveHits.length, durationMs: 2, safeError: null }],
        recoveryApplied: false,
        recoveryReason: null,
        capabilityStatus: 'skipped',
        matchedConcepts: [],
        candidates: effectiveHits.map((h, idx) => ({
          entityId: h.id,
          entityKind: h.entityKind,
          code: h.code,
          title: h.title,
          categorySlug: 'products-services',
          sourceId: 'src-1',
          sourceVersionId: 'sv-1',
          visibility: 'buyer_facing',
          score: h.title.toLowerCase() === low ? 1.0 : 0.9 - idx * 0.02,
          routes: { lexical: 1 },
          contentSnippets: [h.title],
          evidenceIds: [h.evidenceId],
          chunkIds: ['chk-1'],
          indexLag: false,
          capabilities: [],
          facts: h.capacityMl
            ? [
                {
                  factId: `fact-cap-${h.code}`,
                  fieldKey: 'capacity',
                  valueState: 'known',
                  valueText: `${h.capacityMl} ml`,
                  valueNumeric: String(h.capacityMl),
                  rangeMin: null,
                  rangeMax: null,
                  qualifier: null,
                  unit: 'ml',
                  currency: null,
                  basis: null,
                  conditions: {},
                  visibility: 'buyer_facing',
                  evidenceId: h.evidenceId,
                  sourceVersionId: 'sv-1',
                },
              ]
            : [],
          observations: [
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
          ],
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
      const lines = rawLines.map((l, idx) => {
        const hit = catalog.find((c) => c.id === l.entityId || c.code.toLowerCase() === String(l.itemCode ?? '').toLowerCase());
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
      const rev: Record<string, unknown> = {
        id,
        revision: 1,
        status: 'DRAFT_REVIEW',
        buyerName: (input.buyerName as string | null) ?? null,
        buyerDetails: { ...((input.buyerDetails as Record<string, string | null | undefined>) ?? {}) },
        terms: { ...((input.terms as Record<string, unknown>) ?? {}) },
        lines,
        unresolvedDecisions: [],
        totals: {},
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
      rev.revision = Number(rev.revision) + 1;
      if (patch.buyerName !== undefined) rev.buyerName = patch.buyerName;
      if (patch.buyerDetails && typeof patch.buyerDetails === 'object') {
        rev.buyerDetails = {
          ...(rev.buyerDetails as Record<string, unknown>),
          ...(patch.buyerDetails as Record<string, unknown>),
        };
      }
      const linePatches = (Array.isArray(patch.lineUpdates) ? patch.lineUpdates : []) as Array<Record<string, unknown>>;
      const lines = rev.lines as Array<Record<string, unknown>>;
      for (const lp of linePatches) {
        const line = lines.find((l) => l.id === lp.lineId);
        if (line && lp.quotedQuantity !== undefined) line.quotedQuantity = lp.quotedQuantity;
        if (line && lp.excluded !== undefined) line.excluded = Boolean(lp.excluded);
      }
      recomputeReview(rev);
      return rev;
    }),
  };

  const workflows = new ConversationWorkflowService(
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
    {
      createSession: vi.fn(async (_ws: string, inp: { candidates: unknown[]; pageSize?: number }) => ({
        sessionId: 'sess-1',
        pageNumber: 1,
        totalEligible: inp.candidates.length,
        shownCount: Math.min(inp.pageSize ?? 10, inp.candidates.length),
        remainingCount: Math.max(0, inp.candidates.length - (inp.pageSize ?? 10)),
        exhausted: inp.candidates.length <= (inp.pageSize ?? 10),
        nextCursor: null,
        revision: 1,
      })),
    } as never,
    fakeQuotations as never,
    workflows,
  );

  const scope: TrustedScope = {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    actorId: 'user-1',
    effectiveAudience: 'buyer',
    capabilities: ['knowledge.read', 'quotes.review', 'quotes.create', 'quotes.generate_draft', 'stock.verify'],
    currentTime: new Date().toISOString(),
    channel: 'workspace_chat',
  };

  return { conv, scope, parser, workflows, fakeRetrieval, fakeQuotations, reviewsById, threadMemoryById, workflowActionsById };
}

describe('Conversational Sales Flow & Evidence-First Matching Regressions', () => {
  it('Incident 1–6: Hiii -> quote opener (incl. typo qoute) -> deferral -> 1-model named quote (1100ml, 200 units, KKK Infrastructure No.176...) -> phone -> Quote the selected items', async () => {
    const h = createHarness();

    // 1. "Hiii" -> greeting, zero catalog calls, no workflow
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t1',
      message: 'Hiii',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t1.result?.task).toBe('greeting');
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(t1.result?.workflow ?? null).toBeNull();

    // 2a. "I need to make a quote" -> no_retrieval, zero catalog calls, pendingQuoteStart recorded
    const t2a = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t2a',
      threadId: t1.threadId,
      message: 'I need to make a quote',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2a.result?.requirements[0]?.queryMode).toBe('no_retrieval');
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(h.fakeQuotations.createReview).not.toHaveBeenCalled();
    expect(t2a.answerText).toMatch(/which products|what would you like to quote|attach an rfq/i);

    // 2b. Misspelled opener "i need to make qoute" -> same zero-search path
    const t2b = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t2b',
      threadId: t1.threadId,
      message: 'i need to make qoute',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2b.result?.requirements[0]?.queryMode).toBe('no_retrieval');
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();

    // 3. Deferral: "no this i'll tell you the product to make quotation of" -> wait, zero search, zero selection
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t3',
      threadId: t1.threadId,
      message: "no this i'll tell you the product to make quotation of",
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(t3.result?.workflow ?? null).toBeNull();

    // 4. Uniquely matching named product + 1100ml + 200 units + buyer without corp suffix + address starting at No.176
    const t4 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t4',
      threadId: t1.threadId,
      message:
        'Make a quotation of Silver Rectangle Soap Dispenser 1100ml the quantity would be 200 units for KKK Infrastructure No.176, 1st Floor, 6th street, Assisi nagar, Madhavaram, Chennai, Tamil Nadu - 600060',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);
    const revId = t4.result?.workflow?.reviewId;
    expect(revId).toBeTruthy();
    const rev = h.reviewsById.get(revId!)!;
    const lines = rev.lines as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(1);
    expect(lines[0].itemCode).toBe('DSDR0100');
    expect(lines[0].quotedQuantity).toBe('200');
    expect(rev.buyerName).toBe('KKK Infrastructure');
    const bd = rev.buyerDetails as Record<string, string | null>;
    expect(bd.address).toContain('No.176');
    expect(bd.address).toContain('600060');
    expect((rev.totals as Record<string, string>).subtotal).toBe('470000');
    // Only missing field is client phone
    expect(t4.result?.workflow?.nextAction?.kind).toBe('provide_quote_details');
    expect(t4.result?.workflow?.nextAction?.payload?.missingFields).toEqual(['phone']);
    expect(t4.answerText).toContain('4,70,000');
    // Buyer/address PII must NOT leak into catalog search query
    const discoverQuery = String(h.fakeRetrieval.discover.mock.calls[0]?.[1]?.query ?? '');
    expect(discoverQuery).not.toMatch(/KKK Infrastructure|Madhavaram|600060/i);

    // 6. Supply phone in chat -> updates same review in place -> ready; then "Quote the selected items" -> shows current review, NO duplicate!
    const t6a = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t6a',
      threadId: t1.threadId,
      message: '+91 9876543210',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);
    expect(t6a.result?.workflow?.state).toBe('review_ready');

    const discoverBefore = h.fakeRetrieval.discover.mock.calls.length;
    const t6b = await h.conv.submitTurn(h.scope, {
      requestId: 'inc-t6b',
      threadId: t1.threadId,
      message: 'Quote the selected items',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBefore);
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);
    expect(t6b.result?.workflow?.reviewId).toBe(revId);
    expect(t6b.result?.workflow?.state).toBe('review_ready');
  });

  it('Address No.501 / No.176 NEVER steals quantity from explicit "200 units" & 1100ml === 1.1 L capacity conversion', () => {
    const skuMsg = 'Quote DSDR0100 200 units for Example Warehousing No.501, 3rd Street, City - 600060';
    const lines = extractStructuredLineItems(skuMsg);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ sku: 'DSDR0100', quantity: '200', unit: 'units' });
    const facts = extractWholeMessageCommercialFacts(skuMsg);
    expect(facts.buyerName).toBe('Example Warehousing');
    expect(facts.buyerAddress).toContain('No.501');

    // Capacity / volume conversion: 1100 ml === 1.1 L
    const ml = convertUnit(1100, 'ml', 'volume');
    const liter = convertUnit(1.1, 'L', 'volume');
    expect(ml?.value.toNumber()).toBe(1100);
    expect(liter?.value.toNumber()).toBe(1100);
    const preds = extractMeasurePredicates('Silver Rectangle Soap Dispenser 1100ml');
    expect(preds.some((p) => p.field === 'capacity' && p.value === '1100')).toBe(true);
  });

  it('Presentation objection ("but i onlt asked for 1 model to add why are you showing 6 models?") recovers earlier named 1-model intent without new discovery or qty=1', async () => {
    const h = createHarness();
    // Seed a faulty prior 6-option presentation in thread memory & recentTurns
    const t0 = await h.conv.submitTurn(h.scope, {
      requestId: 'obj-t0',
      message: 'Hiii',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const mem = h.threadMemoryById.get(t0.threadId)!;
    mem.recentTurns = [
      {
        turnId: 'prev-1',
        task: 'start_or_resume_quote',
        messageText:
          'Make a quotation of Silver Rectangle Soap Dispenser 1100ml the quantity would be 200 units for KKK Infrastructure No.176, 1st Floor, 6th street, Assisi nagar, Madhavaram, Chennai, Tamil Nadu - 600060',
        answerSummary: 'Found 6 verified options...',
        language: 'en',
      },
    ];
    const nowIso = new Date().toISOString();
    mem.recentTurns = (mem.recentTurns ?? []).map((rt) => ({ ...rt, sourceAt: nowIso }));
    mem.displayedLists = [
      {
        turnId: 'prev-1',
        label: 'soap dispenser',
        sourceAt: nowIso,
        items: DEFAULT_CATALOG.slice(0, 6).map((c, i) => ({
          ordinal: i + 1,
          entityId: c.id,
          entityKind: c.entityKind,
          code: c.code,
          title: c.title,
          priceAmount: c.price,
          currency: c.currency,
          basis: c.basis,
          turnId: 'prev-1',
          sourceAt: nowIso,
        })),
      },
    ];
    mem.activeConstraints = { quantity: '200', sourceAt: nowIso };

    const tObj = await h.conv.submitTurn(h.scope, {
      requestId: 'obj-t1',
      threadId: t0.threadId,
      message: 'but i onlt asked for 1 model to add why are you showing 6 models?',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    // Must NOT launch another discovery session or treat 1 / 6 as quantity!
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();
    expect(tObj.result?.workflow?.reviewId).toBeTruthy();
    const rev = h.reviewsById.get(tObj.result!.workflow!.reviewId!)!;
    const lines = rev.lines as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(1);
    expect(lines[0].itemCode).toBe('DSDR0100');
    expect(lines[0].quotedQuantity).toBe('200');
  });

  it('Multi-offering plain names ("20 units of liquid soap and 10 cleaning visits") + name-only follow-up after pendingQuoteStart', async () => {
    const h = createHarness();
    // 1) Two plain-name offerings (product + service) -> 2 independent lines with qty 20 and 10
    const tMulti = await h.conv.submitTurn(h.scope, {
      requestId: 'multi-t1',
      message: 'Make a quotation for 20 units of liquid soap and 10 cleaning visits',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tMulti.result?.requirements).toHaveLength(2);
    expect(tMulti.result?.requirements[0].quantity).toBe('20');
    expect(tMulti.result?.requirements[1].quantity).toBe('10');
    const rev = h.reviewsById.get(tMulti.result!.workflow!.reviewId!)!;
    const lines = rev.lines as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.itemCode, l.quotedQuantity])).toEqual([
      ['LIQ-SOAP-01', '20'],
      ['SVC-CLEAN-01', '10'],
    ]);

    // 2) Name-only follow-up after pendingQuoteStart stays in start_or_resume_quote!
    const h2 = createHarness();
    const open = await h2.conv.submitTurn(h2.scope, {
      requestId: 'nameonly-t1',
      message: 'I need to make a quote',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const follow = await h2.conv.submitTurn(h2.scope, {
      requestId: 'nameonly-t2',
      threadId: open.threadId,
      message: 'Silver Rectangle Soap Dispenser 1100ml',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(follow.result?.task).toBe('start_or_resume_quote');
    expect(follow.result?.workflow?.reviewId).toBeTruthy();
    const rev2 = h2.reviewsById.get(follow.result!.workflow!.reviewId!)!;
    expect((rev2.lines as Array<Record<string, unknown>>)[0].itemCode).toBe('DSDR0100');
  });

  it('RFQ multi-demand cell ("AX-01 and BX-02 each 10 quantities") & shared row qty ("AX-01 + BX-02" with Qty 20 NEVER copied to both)', async () => {
    const rfqParser = new RfqParserService();
    const csv1 = Buffer.from('Description\nAX-01 and BX-02 each 10 quantities\n', 'utf8');
    const parsed1 = await rfqParser.parseAttachment('each10.csv', 'csv', csv1);
    expect(parsed1.lines.map((l) => [l.extractedCode, l.quantity])).toEqual([
      ['AX-01', '10'],
      ['BX-02', '10'],
    ]);

    const csv2 = Buffer.from('Description,Qty\nAX-01 + BX-02,20\n', 'utf8');
    const parsed2 = await rfqParser.parseAttachment('shared20.csv', 'csv', csv2);
    expect(parsed2.lines).toHaveLength(2);
    // Shared row total 20 must NEVER be blindly duplicated onto both AX-01 and BX-02!
    expect(parsed2.lines[0].quantity).toBeNull();
    expect(parsed2.lines[1].quantity).toBeNull();
    expect(parsed2.lines[0].conditions.sharedRowQuantity).toBe('20');
  });

  it('Cardinality control: requested counts 1, 2, 3, 10, 100 and open-ended 10-row page + price-only budget', async () => {
    const h = createHarness();
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'card-t2',
      message: 'Show me 2 soap dispensers under ₹1,500',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2.result?.displayedEntityIds).toHaveLength(2);
    for (const item of t2.result?.browseItems ?? []) {
      expect(item.unitPriceNumeric ?? 0).toBeLessThanOrEqual(1500);
    }

    // 105-item synthetic catalog for exact count control (1, 3, 10, 100) and open-ended default 10
    const largeCatalog: CatalogItem[] = Array.from({ length: 105 }, (_, i) => {
      const n = i + 1;
      return {
        id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        entityKind: 'product_variant',
        code: `SD-${String(n).padStart(3, '0')}`,
        title: `Industrial Soap Dispenser Model ${n}`,
        price: String(1000 + n * 10),
        basis: 'per_unit',
        currency: 'INR',
        capacityMl: 500 + (n % 5) * 100,
        evidenceId: `ev-sd-${n}`,
      };
    });
    const hLarge = createHarness(largeCatalog);
    // Override discover to return full slice up to requested k
    hLarge.fakeRetrieval.discover.mockImplementation(async (_ws: string, input: { query: string; k?: number }) => {
      const lim = Math.min(largeCatalog.length, input.k ?? 120);
      const slice = largeCatalog.slice(0, lim);
      return {
        model: 'mock',
        queryVariants: [input.query],
        routes: [{ route: 'lexical', status: 'ok', hitCount: slice.length, durationMs: 2, safeError: null }],
        recoveryApplied: false,
        recoveryReason: null,
        capabilityStatus: 'skipped',
        matchedConcepts: [],
        candidates: slice.map((c, idx) => ({
          entityId: c.id,
          entityKind: c.entityKind,
          code: c.code,
          title: c.title,
          categorySlug: 'products-services',
          sourceId: 'src-1',
          sourceVersionId: 'sv-1',
          visibility: 'buyer_facing',
          score: 1 - idx * 0.001,
          routes: { lexical: 1 },
          contentSnippets: [c.title],
          evidenceIds: [c.evidenceId],
          chunkIds: ['chk-1'],
          indexLag: false,
          capabilities: [],
          facts: [],
          observations: [
            {
              id: c.evidenceId,
              kind: 'price',
              valueState: 'known',
              amount: c.price,
              currency: c.currency,
              quantity: null,
              unit: null,
              basis: c.basis,
              scope: 'public',
              location: 'default',
              minQuantity: null,
              reservationsDeducted: null,
              validFrom: null,
              validTo: null,
              observedAt: new Date().toISOString(),
              visibility: 'buyer_facing',
              evidenceId: c.evidenceId,
              sourceVersionId: 'sv-1',
            },
          ],
        })),
        sourceVersions: ['sv-1'],
        degraded: false,
      };
    });

    for (const [reqId, msg, expected] of [
      ['card-1', 'Show me 1 soap dispenser', 1],
      ['card-3', 'Show me 3 soap dispensers', 3],
      ['card-10', 'Show me 10 soap dispensers', 10],
      ['card-100', 'Show me 100 soap dispensers', 100],
      ['card-open', 'Show me soap dispensers', 10],
    ] as const) {
      const res = await hLarge.conv.submitTurn(hLarge.scope, {
        requestId: reqId,
        message: msg,
        attachmentIds: [],
        requestedAudience: 'buyer',
      });
      const ids = res.result?.displayedEntityIds ?? [];
      expect(ids).toHaveLength(expected);
      expect(new Set(ids).size).toBe(expected);
    }
  });

  it('Mixed quote + cover email ("Quote these three, add ₹500 shipping and write a short cover email") creates 3-line review with shipping AND copyable email draft without sending', async () => {
    const h = createHarness();
    const tBrowse = await h.conv.submitTurn(h.scope, {
      requestId: 'mix-t1',
      message: 'Show me 3 soap dispensers',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tBrowse.result?.displayedEntityIds).toHaveLength(3);

    const tMixed = await h.conv.submitTurn(h.scope, {
      requestId: 'mix-t2',
      threadId: tBrowse.threadId,
      message: 'Quote these three, add ₹500 shipping and write a short cover email',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tMixed.result?.workflow?.reviewId).toBeTruthy();
    const rev = h.reviewsById.get(tMixed.result!.workflow!.reviewId!)!;
    expect((rev.lines as Array<Record<string, unknown>>)).toHaveLength(3);
    expect(tMixed.result?.answerText).toMatch(/Draft Cover Email/i);
    expect(tMixed.result?.answerText).toMatch(/\*\*Subject:\*\*/);
    expect(tMixed.result?.answerText).toMatch(/not sent/i);
  });

  it('Security & Concurrency: out-of-scope entityId injection rejected (422) and competing select_items claim rejected (409) with exactly 1 review', async () => {
    const h = createHarness();
    const seedTurn = await h.conv.submitTurn(h.scope, {
      requestId: 'sec-seed',
      message: 'Hiii',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const threadId = seedTurn.threadId;
    const actor = { userId: h.scope.actorId!, capabilities: h.scope.capabilities };
    const proposed = await h.workflows.proposeAction(h.scope.workspaceId, {
      threadId,
      turnId: null,
      reviewId: null,
      workflowId: h.workflows.newWorkflowId(),
      kind: 'select_items',
      effectiveAudience: 'buyer',
      revision: 1,
      dependencyVersion: 'v1',
      payload: {
        items: [
          {
            entityId: DEFAULT_CATALOG[0].id,
            code: DEFAULT_CATALOG[0].code,
            title: DEFAULT_CATALOG[0].title,
            defaultQuantity: '200',
          },
        ],
      },
    });

    // 1) Injecting an entityId NOT in the select_items action allowlist must fail with 422!
    await expect(
      h.workflows.startQuoteFromSelection(h.scope.workspaceId, actor, threadId, {
        audience: 'buyer',
        actionId: proposed.id,
        expectedRevision: 1,
        idempotencyKey: 'sec-inject-1',
        items: [
          {
            entityId: DEFAULT_CATALOG[2].id,
            code: DEFAULT_CATALOG[2].code,
            title: DEFAULT_CATALOG[2].title,
            quantity: '5',
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(h.fakeQuotations.createReview).not.toHaveBeenCalled();

    // 2) Legitimate first submission succeeds; competing second tab submission gets 409 without creating a 2nd review!
    const first = await h.workflows.startQuoteFromSelection(h.scope.workspaceId, actor, threadId, {
      audience: 'buyer',
      actionId: proposed.id,
      expectedRevision: 1,
      idempotencyKey: 'sec-claim-1',
      items: [
        {
          entityId: DEFAULT_CATALOG[0].id,
          code: DEFAULT_CATALOG[0].code,
          title: DEFAULT_CATALOG[0].title,
          quantity: '200',
        },
      ],
    });
    expect(first.review.id).toBeTruthy();
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);

    await expect(
      h.workflows.startQuoteFromSelection(h.scope.workspaceId, actor, threadId, {
        audience: 'buyer',
        actionId: proposed.id,
        expectedRevision: 1,
        idempotencyKey: 'sec-claim-2',
        items: [
          {
            entityId: DEFAULT_CATALOG[0].id,
            code: DEFAULT_CATALOG[0].code,
            title: DEFAULT_CATALOG[0].title,
            quantity: '200',
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(h.fakeQuotations.createReview).toHaveBeenCalledTimes(1);
  });

  it('Task switching & quote continuity: remove_item, unrelated email draft, then continue my quote preserves active review', async () => {
    const h = createHarness();
    const tQuote = await h.conv.submitTurn(h.scope, {
      requestId: 'sw-t1',
      message: 'Create quotation of DSDR0100 5 qty and DSDR0101 3 qty for Acme Corp',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revId = tQuote.result?.workflow?.reviewId!;
    expect(revId).toBeTruthy();

    // Remove line 2
    const tRemove = await h.conv.submitTurn(h.scope, {
      requestId: 'sw-t2',
      threadId: tQuote.threadId,
      message: 'Remove DSDR0101 from the quote',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tRemove.result?.answerText).toMatch(/Removed/i);
    const afterRemove = h.reviewsById.get(revId)!;
    const activeLines = (afterRemove.lines as Array<Record<string, unknown>>).filter((l) => !l.excluded);
    expect(activeLines).toHaveLength(1);
    expect(activeLines[0].itemCode).toBe('DSDR0100');

    // Switch to greeting (zero workflow mutation)
    const tHi = await h.conv.submitTurn(h.scope, {
      requestId: 'sw-t3',
      threadId: tQuote.threadId,
      message: 'Hiii',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tHi.result?.workflow).toBeNull();
    expect(h.fakeRetrieval.discover).not.toHaveBeenCalled();

    // Resume original quote -> resumes exact same revId!
    const tResume = await h.conv.submitTurn(h.scope, {
      requestId: 'sw-t4',
      threadId: tQuote.threadId,
      message: 'continue my quote',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(tResume.result?.workflow?.reviewId).toBe(revId);
  });
});
