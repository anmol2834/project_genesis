/**
 * Reproduction & regression suite for:
 *  - 5-turn Quote A (dahd0079, 3 qty, ₹1,500 shipping) + Quote B (10 hand dryers, 10 each = 100 units, ₹18,10,550 before tax)
 *  - Zero discovery calls on list-directed bulk quantity turns (with adversarial unrelated fallback catalog)
 *  - Highest-priority bug: "10 each" with Quote A open + Quote B pending MUST create Quote B, NEVER mutate Quote A from 3 -> 10
 *  - Scope matrix: "All 10 listed, 3 each", "10 total across these models", "All except 2 and 4, five each, last one eight",
 *    "Set the rest to 10" vs "change every line to 10", "Only the selected ones, 5 each"
 *  - Workflow receipt scoping (Quote A's PDF receipt must not appear above Quote B's selector)
 *  - Lineage recovery when a prior superseded option list is referenced after an unrelated turn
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

interface FixtureItem {
  id: string;
  entityKind: 'product_variant' | 'service_offering';
  code: string;
  title: string;
  price: string | null;
  basis: string;
  currency: string;
  evidenceId: string;
  categoryTag: 'hand_dryer' | 'unrelated';
}

const QUOTE_A_ITEM: FixtureItem = {
  id: '10000000-0000-4000-8000-000000000079',
  entityKind: 'product_variant',
  code: 'DAHD0079',
  title: 'Stainless Steel Hand Dryer - 1800W',
  price: '18590',
  basis: 'per_unit',
  currency: 'INR',
  evidenceId: 'ev-dahd0079',
  categoryTag: 'unrelated',
};

const HAND_DRYER_10: FixtureItem[] = [
  { id: '10000000-0000-4000-8000-000000000001', entityKind: 'product_variant', code: 'DAHD0032', title: 'Hand Dryer', price: '10900', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-01', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000002', entityKind: 'product_variant', code: 'DAHD0063-B', title: 'Air Purifier Hand Dryer Black', price: '29790', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-02', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000003', entityKind: 'product_variant', code: 'DAHD0063-G', title: 'Air Purifier Hand Dryer Gold', price: '29990', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-03', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000004', entityKind: 'product_variant', code: 'DAHD0063', title: 'Air Purifier Hand Dryer Silver', price: '24045', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-04', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000005', entityKind: 'product_variant', code: 'DAHD0047', title: 'Automatic Mini Jet Hand Dryer', price: '13545', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-05', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000006', entityKind: 'product_variant', code: 'DAHD0061', title: 'Slimmest High Speed Hand Dryer SS304', price: '11855', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-06', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000007', entityKind: 'product_variant', code: 'DAHD0061-B', title: 'Slimmest High Speed Hand Dryer SS304 Black', price: '15990', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-07', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000008', entityKind: 'product_variant', code: 'DAHD0080', title: '304 Stainless Steel High Speed Hand Dryer', price: '12640', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-08', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000009', entityKind: 'product_variant', code: 'DAHD0061-RG', title: 'Slimmest High Speed Hand Dryer SS304 Rose Gold', price: '16150', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-09', categoryTag: 'hand_dryer' },
  { id: '10000000-0000-4000-8000-000000000010', entityKind: 'product_variant', code: 'DAHD0061-G', title: 'Slimmest High Speed Hand Dryer SS304 Gold', price: '16150', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-10', categoryTag: 'hand_dryer' },
];

// Adversarial unrelated catalog returned if discover() is erroneously called for a quantity phrase!
const ADVERSARIAL_UNRELATED: FixtureItem[] = [
  { id: '10000000-0000-4000-8000-000000000901', entityKind: 'product_variant', code: 'Discount', title: 'Discount', price: null, basis: 'per_unit', currency: 'INR', evidenceId: 'ev-901', categoryTag: 'unrelated' },
  { id: '10000000-0000-4000-8000-000000000902', entityKind: 'product_variant', code: 'DDMBL0007-10', title: '10Kg Rubber Coated Dumbbells', price: '1170', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-902', categoryTag: 'unrelated' },
  { id: '10000000-0000-4000-8000-000000000903', entityKind: 'product_variant', code: 'DQMG0019', title: 'Silver Queue Manager A4', price: '2025', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-903', categoryTag: 'unrelated' },
  { id: '10000000-0000-4000-8000-000000000904', entityKind: 'product_variant', code: 'DCTL0003', title: '10 Feet Trampoline', price: '9700', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-904', categoryTag: 'unrelated' },
];

const ALL_FIXTURE_ITEMS = [QUOTE_A_ITEM, ...HAND_DRYER_10, ...ADVERSARIAL_UNRELATED];

function createHarness() {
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
        unresolved.push({ lineId: String(l.id), ordinal: Number(l.ordinal), code: 'unresolved_product', severity: 'blocking', message: `Line #${l.ordinal} unresolved` });
        continue;
      }
      if (!l.quotedQuantity || Number(l.quotedQuantity) <= 0) {
        unresolved.push({ lineId: String(l.id), ordinal: Number(l.ordinal), code: 'quantity_missing', severity: 'blocking', message: `Line #${l.ordinal} missing quantity` });
        continue;
      }
      const amt = Number(l.unitPrice ?? 0) * Number(l.quotedQuantity);
      l.lineSubtotal = String(amt);
      subtotal += amt;
    }
    const freight = (rev.terms as Record<string, unknown>)?.freightCharge as { mode?: string; amount?: string; currency?: string } | undefined;
    const freightNum = freight?.mode === 'chargeable' && freight.amount ? Number(freight.amount) : 0;
    rev.unresolvedDecisions = unresolved;
    rev.totals = {
      currency: 'INR',
      subtotal: String(subtotal),
      grossSubtotal: String(subtotal),
      discountTotal: '0',
      freightMode: freight?.mode ?? 'inapplicable',
      freightAmount: freight?.mode === 'chargeable' ? String(freightNum) : null,
      freightTaxable: false,
      taxConfirmed: false,
      taxAmount: null,
      taxLabel: 'Tax',
      taxInclusive: false,
      grandTotal: String(subtotal + freightNum),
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
          rows: ALL_FIXTURE_ITEMS.map((c) => ({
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
          const idem = params.find((p): p is string => typeof p === 'string' && [...workflowActionsById.values()].some((a) => a.idempotency_key === p));
          return { rows: idem ? [...workflowActionsById.values()].filter((a) => a.idempotency_key === idem) : [] };
        }
        const aid = params.find((p): p is string => typeof p === 'string' && workflowActionsById.has(p));
        if (aid) return { rows: [workflowActionsById.get(aid)!] };
        if (qLow.includes('and id =')) return { rows: [] };
        return { rows: [...workflowActionsById.values()].reverse() };
      }
      if (qLow.startsWith('select') && qLow.includes('from conversation_threads')) {
        const tid = params.find((p): p is string => typeof p === 'string' && threadMetaById.has(p));
        if (tid) return { rows: [{ ...threadMetaById.get(tid)!, memory_state: threadMemoryById.get(tid) ?? {} }] };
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
          'select_items', 'enter_quantities', 'verify_stock', 'resolve_shortfall',
          'provide_quote_details', 'upload_logo', 'review_quote', 'download_draft_pdf', 'recover_legacy_selection',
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
          if (qLow.includes("and state = 'proposed'") && cur.state !== 'proposed') return { rows: [] };
          cur.state = qLow.includes("'skipped'") ? 'skipped' : qLow.includes("'superseded'") ? 'superseded' : 'committed';
          const receiptStr = params.find((p): p is string => typeof p === 'string' && p.startsWith('{') && p.includes('summary'));
          if (receiptStr) cur.receipt_json = JSON.parse(receiptStr);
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
      const hit = ALL_FIXTURE_ITEMS.find((c) => c.code.toLowerCase() === qNorm || c.id === query || c.title.toLowerCase() === qNorm);
      if (!hit || !hit.price) return { status: 'not_found' as const, entity: null, observations: [] };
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
      const hit = ALL_FIXTURE_ITEMS.find((c) => c.id === input.entityId);
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
      return {
        status: 'stale' as const,
        entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title },
        observations: [],
      };
    }),
    discover: vi.fn(async (_ws: string, input: { query: string }) => {
      const low = input.query.toLowerCase();
      // Return the 10 hand dryers ONLY for genuine hand-dryer queries;
      // return adversarial unrelated products ("Discount", "10Kg Dumbbells", "Queue Manager") for anything else!
      const hits = low.includes('hand dryer') ? HAND_DRYER_10 : ADVERSARIAL_UNRELATED;
      return {
        model: 'mock',
        queryVariants: [input.query],
        routes: [{ route: 'lexical', status: 'ok', hitCount: hits.length, durationMs: 2, safeError: null }],
        recoveryApplied: false,
        recoveryReason: null,
        capabilityStatus: 'skipped',
        matchedConcepts: [],
        candidates: hits.map((h, idx) => ({
          entityId: h.id,
          entityKind: h.entityKind,
          code: h.code,
          title: h.title,
          categorySlug: 'products-services',
          sourceId: 'src-1',
          sourceVersionId: 'sv-1',
          visibility: 'buyer_facing',
          score: 0.95 - idx * 0.01,
          routes: { lexical: 1 },
          contentSnippets: [h.title],
          evidenceIds: [h.evidenceId],
          chunkIds: ['chk-1'],
          indexLag: false,
          capabilities: [],
          facts: [],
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
      const lines = rawLines.map((l, idx) => {
        const hit = ALL_FIXTURE_ITEMS.find((c) => c.id === l.entityId || c.code.toLowerCase() === String(l.itemCode ?? '').toLowerCase());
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
          currency: hit?.currency ?? 'INR',
          lineSubtotal: null,
          stockStatus: 'stale',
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
        terms: {
          ...((input.terms as Record<string, unknown>) ?? {}),
          ...(input.freightCharge ? { freightCharge: input.freightCharge } : {}),
        },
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
    getReview: vi.fn(async (_ws: string, reviewId: string) => {
      const r = reviewsById.get(reviewId);
      if (!r) throw new Error('review_not_found');
      return r;
    }),
    patchReview: vi.fn(async (_ws: string, _user: string, _aud: string, reviewId: string, patch: Record<string, unknown>) => {
      const r = reviewsById.get(reviewId)!;
      if (patch.buyerName !== undefined) r.buyerName = patch.buyerName;
      if (patch.buyerDetails) {
        r.buyerDetails = { ...(r.buyerDetails as Record<string, unknown>), ...(patch.buyerDetails as Record<string, unknown>) };
      }
      if (Array.isArray(patch.lineUpdates)) {
        const lines = r.lines as Array<Record<string, unknown>>;
        for (const lu of patch.lineUpdates as Array<Record<string, unknown>>) {
          const t = lines.find((x) => x.id === lu.lineId);
          if (!t) continue;
          if (lu.quotedQuantity !== undefined) t.quotedQuantity = lu.quotedQuantity;
          if (lu.excluded !== undefined) t.excluded = lu.excluded;
        }
      }
      r.revision = Number(r.revision) + 1;
      recomputeReview(r);
      return r;
    }),
    listDrafts: vi.fn(async () => []),
    listReviews: vi.fn(async () => [...reviewsById.values()]),
  };

  const fakePricing = {
    getStockSnapshotsBulk: vi.fn(async (_ws: string, input: { items: Array<{ entityId: string; location: string }> }) =>
      input.items.map((it) => ({
        entityId: it.entityId,
        location: it.location,
        status: 'stale',
        availableQuantity: null,
        unit: 'units',
        observedAt: null,
      })),
    ),
  };

  const fakeResultSessions = {
    createSession: vi.fn(async (_ws: string, input: { candidates: unknown[]; pageSize?: number }) => {
      const ps = input.pageSize ?? 10;
      const shown = Math.min(input.candidates.length, ps);
      return {
        sessionId: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        pageNumber: 1,
        totalEligible: input.candidates.length,
        shownCount: shown,
        remainingCount: Math.max(0, input.candidates.length - shown),
        exhausted: shown >= input.candidates.length,
        nextCursor: null,
        revision: 1,
      };
    }),
  };

  const parser = new RequestParserService(fakeAi as never);
  const verifier = new ClaimVerifierService(fakeRetrieval as never, fakePricing as never);
  const renderer = new AnswerRendererService(fakeAi as never, { get: () => true } as never);
  const workflows = new ConversationWorkflowService(
    fakeDb as never,
    fakeQuotations as never,
    fakePricing as never,
    fakeRetrieval as never,
    { resolveSellerLogo: vi.fn(async () => ({ status: 'absent' as const })) } as never,
  );
  const conv = new ConversationService(
    fakeDb as never,
    parser,
    verifier,
    renderer,
    fakeRetrieval as never,
    {} as never,
    fakeResultSessions as never,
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

  return {
    scope,
    conv,
    workflows,
    fakeRetrieval,
    fakeQuotations,
    fakeResultSessions,
    reviewsById,
    workflowActionsById,
    threadMemoryById,
  };
}

describe('Bulk Selection, Multi-Quote Isolation & Scope Matrix Regressions', () => {
  it('5-turn incident: Quote A (dahd0079 3 qty + ₹1,500) -> Quote B (10 hand dryers) -> "quantity of all products must be 10. now create the qoutation." -> reconciliation -> restatement', async () => {
    const h = createHarness();

    // Turn 1: Quote A
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc5-t1',
      message: 'Create quotation for dahd0079 3 qty and 1500 shipping charges',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revAId = t1.result?.workflow?.reviewId;
    expect(revAId).toBeTruthy();
    const revA = h.reviewsById.get(revAId!)!;
    expect((revA.lines as Array<Record<string, unknown>>)[0]).toMatchObject({
      itemCode: 'DAHD0079',
      quotedQuantity: '3',
    });
    expect((revA.totals as Record<string, unknown>).freightAmount).toBe('1500');

    // Turn 2: Fresh category request -> Quote B option set (10 hand dryers)
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc5-t2',
      threadId: t1.threadId,
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2.result?.workflow?.state).toBe('needs_selection');
    expect(t2.result?.workflow?.nextAction?.kind).toBe('select_items');
    const proposedItems = (t2.result?.workflow?.nextAction?.payload?.items as Array<{ code: string }>) ?? [];
    expect(proposedItems.map((i) => i.code)).toEqual(HAND_DRYER_10.map((d) => d.code));

    // Turn 3: Bulk quantity + create quotation -> MUST use those exact 10 hand dryers at qty 10 each!
    const discoverBeforeT3 = h.fakeRetrieval.discover.mock.calls.length;
    const sessionsBeforeT3 = h.fakeResultSessions.createSession.mock.calls.length;
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc5-t3',
      threadId: t1.threadId,
      message: 'quantity of all products must be 10. now create the qoutation.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    // ZERO catalog discovery calls, ZERO replacement result sessions!
    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBeforeT3);
    expect(h.fakeResultSessions.createSession.mock.calls.length).toBe(sessionsBeforeT3);

    const revBId = t3.result?.workflow?.reviewId;
    expect(revBId).toBeTruthy();
    expect(revBId).not.toBe(revAId);
    const revB = h.reviewsById.get(revBId!)!;
    const bLines = revB.lines as Array<Record<string, unknown>>;
    expect(bLines).toHaveLength(10);
    expect(bLines.map((l) => l.itemCode)).toEqual(HAND_DRYER_10.map((d) => d.code));
    expect(bLines.every((l) => l.quotedQuantity === '10')).toBe(true);
    expect((revB.totals as Record<string, unknown>).subtotal).toBe('1810550');
    expect((revB.totals as Record<string, unknown>).grandTotal).toBe('1810550');
    expect(t3.result?.workflow?.nextAction?.kind).toBe('provide_quote_details');

    // Quote A must be 100% untouched!
    expect((revA.lines as Array<Record<string, unknown>>)[0].quotedQuantity).toBe('3');
    expect((revA.totals as Record<string, unknown>).freightAmount).toBe('1500');
    expect(revA.revision).toBe(1);

    // Turn 4: "why are you asking for quantity? i have already mentioned above the quantity of all products."
    const revBRevBeforeT4 = revB.revision;
    const t4 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc5-t4',
      threadId: t1.threadId,
      message: 'why are you asking for quantity? i have already mentioned above the quantity of all products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBeforeT3);
    expect(revB.revision).toBe(revBRevBeforeT4);
    expect(t4.result?.answerText).not.toMatch(/enter stock to browse/i);
    expect(t4.result?.answerText).toMatch(/10|100/);

    // Turn 5: Restatement of same 10 products @ 10 each -> NO new search, NO duplicate review!
    const t5 = await h.conv.submitTurn(h.scope, {
      requestId: 'inc5-t5',
      threadId: t1.threadId,
      message: 'the all 10 products which you listed, i want the all products must have 10 quantity, now do not ask me again for qty enter.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBeforeT3);
    expect(h.reviewsById.size).toBe(2); // ONLY Quote A and Quote B!
    expect(t5.result?.workflow?.reviewId).toBe(revBId);
  });

  it('Highest-priority defect: short "10 each" with Quote A open AND Quote B pending creates Quote B and NEVER mutates Quote A from 3 to 10', async () => {
    const h = createHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'short-t1',
      message: 'Create quotation for dahd0079 3 qty and 1500 shipping charges',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revAId = t1.result!.workflow!.reviewId!;
    const revA = h.reviewsById.get(revAId)!;

    await h.conv.submitTurn(h.scope, {
      requestId: 'short-t2',
      threadId: t1.threadId,
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    const discoverBefore = h.fakeRetrieval.discover.mock.calls.length;
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'short-t3',
      threadId: t1.threadId,
      message: '10 each',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBefore);
    // Quote A MUST still have qty 3 (NEVER mutated to 10!)
    expect((revA.lines as Array<Record<string, unknown>>)[0].quotedQuantity).toBe('3');
    expect(revA.revision).toBe(1);
    // Quote B MUST be created with all 10 hand dryers at qty 10 each!
    const revBId = t3.result?.workflow?.reviewId;
    expect(revBId).toBeTruthy();
    expect(revBId).not.toBe(revAId);
    const revB = h.reviewsById.get(revBId!)!;
    expect((revB.lines as Array<Record<string, unknown>>)).toHaveLength(10);
    expect((revB.totals as Record<string, unknown>).subtotal).toBe('1810550');
  });

  it('Short "10 each" with ONLY Quote B pending (no Quote A) creates Quote B directly instead of looping to quote opener', async () => {
    const h = createHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'onlyb-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const discoverBefore = h.fakeRetrieval.discover.mock.calls.length;
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'onlyb-t2',
      threadId: t1.threadId,
      message: '10 each',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h.fakeRetrieval.discover.mock.calls.length).toBe(discoverBefore);
    const revB = h.reviewsById.get(t2.result!.workflow!.reviewId!)!;
    expect((revB.lines as Array<Record<string, unknown>>)).toHaveLength(10);
    expect((revB.totals as Record<string, unknown>).subtotal).toBe('1810550');
  });

  it('Scope matrix: "All except 2 and 4, five each, last one eight", "10 total across these models", and "Set the rest to 10" vs "change every line to 10"', async () => {
    // 1) "All except 2 and 4, five each, last one eight" on 10 hand dryers -> 8 lines (1,3,5,6,7,8,9 @ 5; 10 @ 8)
    const h1 = createHarness();
    const b1 = await h1.conv.submitTurn(h1.scope, {
      requestId: 'mat1-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const discoverBefore1 = h1.fakeRetrieval.discover.mock.calls.length;
    const m1 = await h1.conv.submitTurn(h1.scope, {
      requestId: 'mat1-t2',
      threadId: b1.threadId,
      message: 'All except 2 and 4, five each, last one eight',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h1.fakeRetrieval.discover.mock.calls.length).toBe(discoverBefore1);
    const rev1 = h1.reviewsById.get(m1.result!.workflow!.reviewId!)!;
    const lines1 = rev1.lines as Array<Record<string, unknown>>;
    expect(lines1.map((l) => [l.itemCode, l.quotedQuantity])).toEqual([
      ['DAHD0032', '5'],
      ['DAHD0063-G', '5'],
      ['DAHD0047', '5'],
      ['DAHD0061', '5'],
      ['DAHD0061-B', '5'],
      ['DAHD0080', '5'],
      ['DAHD0061-RG', '5'],
      ['DAHD0061-G', '8'],
    ]);

    // 2) "10 total across these models" -> asks how to split, NEVER multiplies 10 x 10 = 100!
    const h2 = createHarness();
    const b2 = await h2.conv.submitTurn(h2.scope, {
      requestId: 'mat2-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const m2 = await h2.conv.submitTurn(h2.scope, {
      requestId: 'mat2-t2',
      threadId: b2.threadId,
      message: '10 total across these models',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h2.reviewsById.size).toBe(0);
    expect(m2.result?.answerText).toMatch(/split|allocat|how many/i);

    // 3) "Set the rest to 10" fills ONLY missing lines; "change every line to 10" overwrites all included lines!
    const h3 = createHarness();
    const q3 = await h3.conv.submitTurn(h3.scope, {
      requestId: 'mat3-t1',
      message: 'Create quotation of DAHD0032 3 qty, DAHD0063-B, DAHD0063-G',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const rev3 = h3.reviewsById.get(q3.result!.workflow!.reviewId!)!;
    await h3.conv.submitTurn(h3.scope, {
      requestId: 'mat3-t2',
      threadId: q3.threadId,
      message: 'Set the rest to 10',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect((rev3.lines as Array<Record<string, unknown>>).map((l) => l.quotedQuantity)).toEqual(['3', '10', '10']);

    await h3.conv.submitTurn(h3.scope, {
      requestId: 'mat3-t3',
      threadId: q3.threadId,
      message: 'change every line to 10',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect((rev3.lines as Array<Record<string, unknown>>).map((l) => l.quotedQuantity)).toEqual(['10', '10', '10']);
  });

  it('Receipt scoping: Quote A committed PDF receipt must NOT bleed into Quote B active select_items workflow', async () => {
    const h = createHarness();
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'rec-t1',
      message: 'Create quotation for dahd0079 3 qty and 1500 shipping charges',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    // Simulate a committed PDF receipt on Quote A's workflow
    const wfA = t1.result!.workflow!.workflowId;
    h.workflowActionsById.set('77777777-7777-4777-8777-999999999991', {
      id: '77777777-7777-4777-8777-999999999991',
      workspace_id: h.scope.workspaceId,
      thread_id: t1.threadId,
      turn_id: t1.id,
      review_id: t1.result!.workflow!.reviewId,
      workflow_id: wfA,
      action_kind: 'review_quote',
      state: 'committed',
      effective_audience: 'buyer',
      revision: 2,
      dependency_version: 'v1',
      payload_json: {},
      receipt_json: { summary: 'Confirmed and generated Quotation PDF QT-452537-V1 (v1).' },
      idempotency_key: 'pdf-a',
      settled_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    });

    await h.conv.submitTurn(h.scope, {
      requestId: 'rec-t2',
      threadId: t1.threadId,
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });

    const wfView = await h.workflows.getThreadWorkflow(h.scope.workspaceId, t1.threadId, 'buyer', h.scope.capabilities, {
      userId: h.scope.actorId!,
      canViewAll: false,
    });
    expect(wfView.workflow?.nextAction?.kind).toBe('select_items');
    // Quote A's PDF receipt must NOT appear on Quote B's pending selection!
    expect(wfView.settledReceipts.some((r) => r.summary.includes('QT-452537-V1'))).toBe(false);
  });

  it('Additional scope & recovery cases: "All 10 listed, 3 each", "Only the selected ones, 5 each", lineage recovery after superseded list, and 0 AI calls on clear bulk commands', async () => {
    // 1) "All 10 listed, 3 each" -> 10 lines, 30 units, ₹5,43,165 before tax, 0 discovery calls
    const h1 = createHarness();
    const t1 = await h1.conv.submitTurn(h1.scope, {
      requestId: 'sc1-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const discBefore1 = h1.fakeRetrieval.discover.mock.calls.length;
    const t2 = await h1.conv.submitTurn(h1.scope, {
      requestId: 'sc1-t2',
      threadId: t1.threadId,
      message: 'All 10 listed, 3 each',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h1.fakeRetrieval.discover.mock.calls.length).toBe(discBefore1);
    const rev1 = h1.reviewsById.get(t2.result!.workflow!.reviewId!)!;
    const lines1 = rev1.lines as Array<Record<string, unknown>>;
    expect(lines1).toHaveLength(10);
    expect(lines1.every((l) => l.quotedQuantity === '3')).toBe(true);
    expect((rev1.totals as Record<string, unknown>).subtotal).toBe('543165');

    // 2) "Only the selected ones, 5 each" -> empty checked asks which rows; 3 checked quotes those 3 at 5 each
    const h2 = createHarness();
    const s1 = await h2.conv.submitTurn(h2.scope, {
      requestId: 'sc2-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const sEmpty = await h2.conv.submitTurn(h2.scope, {
      requestId: 'sc2-t2',
      threadId: s1.threadId,
      message: 'Only the selected ones, 5 each',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h2.reviewsById.size).toBe(0);
    expect(sEmpty.result?.answerText).toMatch(/No rows are currently checked|which rows/i);

    // Populate checked subset (3 items) in thread memory and repeat
    const mem2 = h2.threadMemoryById.get(s1.threadId)!;
    const nowIso = new Date().toISOString();
    mem2.explicitSelectedItems = HAND_DRYER_10.slice(0, 3).map((d) => ({
      entityId: d.id,
      entityKind: d.entityKind,
      code: d.code,
      title: d.title,
      quantity: null,
      unit: null,
      sourceAt: nowIso,
    }));
    const sChecked = await h2.conv.submitTurn(h2.scope, {
      requestId: 'sc2-t3',
      threadId: s1.threadId,
      message: 'Only the selected ones, 5 each',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revChecked = h2.reviewsById.get(sChecked.result!.workflow!.reviewId!)!;
    const checkedLines = revChecked.lines as Array<Record<string, unknown>>;
    expect(checkedLines.map((l) => [l.itemCode, l.quotedQuantity])).toEqual([
      ['DAHD0032', '5'],
      ['DAHD0063-B', '5'],
      ['DAHD0063-G', '5'],
    ]);

    // 3) Lineage recovery: activeSelection cleared/superseded after an unrelated browse, user refers to "the all 10 products which you listed, i want all must have 10 quantity"
    const h3 = createHarness();
    const l1 = await h3.conv.submitTurn(h3.scope, {
      requestId: 'lin-t1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const mem3 = h3.threadMemoryById.get(l1.threadId)!;
    // Simulate activeSelection superseded & displayedLists polluted with unrelated items
    mem3.activeSelection = null;
    mem3.displayedLists = [
      ...(mem3.displayedLists ?? []),
      {
        turnId: 'polluted-turn',
        label: 'polluted',
        items: ADVERSARIAL_UNRELATED.map((u, idx) => ({
          ordinal: idx + 1,
          entityId: u.id,
          entityKind: u.entityKind,
          code: u.code,
          title: u.title,
          priceAmount: u.price,
          currency: u.currency,
          basis: u.basis,
          turnId: 'polluted-turn',
        })),
      },
    ];
    const discBefore3 = h3.fakeRetrieval.discover.mock.calls.length;
    const l2 = await h3.conv.submitTurn(h3.scope, {
      requestId: 'lin-t2',
      threadId: l1.threadId,
      message: 'the all 10 products which you listed, i want the all products must have 10 quantity, now do not ask me again for qty enter.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h3.fakeRetrieval.discover.mock.calls.length).toBe(discBefore3);
    const revRec = h3.reviewsById.get(l2.result!.workflow!.reviewId!)!;
    expect((revRec.lines as Array<Record<string, unknown>>).map((l) => l.itemCode)).toEqual(
      HAND_DRYER_10.map((d) => d.code),
    );
    expect((revRec.totals as Record<string, unknown>).subtotal).toBe('1810550');

    // 4) Pre-existing thread hydration: memory_state has NO activeSelection and NO displayedLists,
    //    ONLY a live proposed select_items row in conversation_workflow_actions, and user says
    //    "quantity must be 10 of all products which you listed above."
    const h4 = createHarness();
    const p1 = await h4.conv.submitTurn(h4.scope, {
      requestId: 'legacy-hyd-1',
      message: 'create a qoutation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const mem4 = h4.threadMemoryById.get(p1.threadId)!;
    // Strip activeSelection, selectionHistory, and displayedLists to simulate a thread created before this patch!
    mem4.activeSelection = null;
    mem4.selectionHistory = [];
    mem4.displayedLists = [];
    const discBefore4 = h4.fakeRetrieval.discover.mock.calls.length;
    const p2 = await h4.conv.submitTurn(h4.scope, {
      requestId: 'legacy-hyd-2',
      threadId: p1.threadId,
      message: 'quantity must be 10 of all products which you listed above.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(h4.fakeRetrieval.discover.mock.calls.length).toBe(discBefore4);
    expect(p2.result?.workflow?.nextAction?.kind).toBe('provide_quote_details');
    const rev4 = h4.reviewsById.get(p2.result!.workflow!.reviewId!)!;
    const lines4 = rev4.lines as Array<Record<string, unknown>>;
    expect(lines4).toHaveLength(10);
    expect(lines4.every((l) => l.quotedQuantity === '10')).toBe(true);
    expect((rev4.totals as Record<string, unknown>).subtotal).toBe('1810550');
  });
});
