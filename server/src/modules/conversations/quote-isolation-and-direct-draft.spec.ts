/**
 * End-to-End Regression Suite for Sections 1, 4, 5, 6, 7 & 9:
 *  - Section 1 Primary Outcome: 10-item Quote A -> completed PDF -> single-item Quote B
 *    ("create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is <test phone>.")
 *    with direct draft PDF generation, independent case/workflow/review/artifact ownership, and follow-up price lookup.
 *  - Section 5.1 Intent Typos, Multilingual Hinglish/Hindi split-verb commands, and "only"/"just"/"sirf" scope isolation.
 *  - Section 5.2 Recipient extraction ("client name is rishi and his number is <phone>", "client ka naam Rishi hai", "Rishi ke naam par").
 *  - Section 5.3 Authoritative Gap Model: 10 lines with [2,3,null,4,5,null,6,7,8,null] -> [3,6,10] -> "#6 is 8" -> "5 each for remaining"
 *    -> [2,3,5,4,5,8,6,7,8,5] + "first two 5 each, last one 12".
 *  - Section 4 Pure read-only getThreadWorkflow (zero DB writes on GET/refresh).
 *  - Section 7 Rolling 24-hour memory boundary at 23:59:59, exactly 24:00:00, non-extending follow-ups, and derived-fact expiry clamping.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseCommercialMessage } from './domain/commercial-source-parser.js';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService, deriveQuoteGapModel } from './services/conversation-workflow.service.js';
import { RequestParserService } from './services/request-parser.service.js';
import {
  computeWorkingFactExpiry,
  isWithinRolling24Hours,
  pruneExpiredMemoryState,
} from './services/working-context.service.js';
import type { ThreadMemoryState, TrustedScope } from './dto/conversation.contracts.js';

const SYNTHETIC_PHONE_B = '9800001234';
const SYNTHETIC_PHONE_A = '9800005678';

function createParser() {
  return new RequestParserService({ isOpenAiEnabled: () => false, generateStructured: vi.fn() } as never);
}

const HAND_DRYER_10 = [
  { id: '10000000-0000-4000-8000-000000000001', entityKind: 'product_variant', code: 'DAHD0032', title: 'Hand Dryer', price: '10900', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-01' },
  { id: '10000000-0000-4000-8000-000000000002', entityKind: 'product_variant', code: 'DAHD0063-B', title: 'Air Purifier Hand Dryer Black', price: '29790', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-02' },
  { id: '10000000-0000-4000-8000-000000000003', entityKind: 'product_variant', code: 'DAHD0063-G', title: 'Air Purifier Hand Dryer Gold', price: '29990', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-03' },
  { id: '10000000-0000-4000-8000-000000000004', entityKind: 'product_variant', code: 'DAHD0063', title: 'Air Purifier Hand Dryer Silver', price: '24045', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-04' },
  { id: '10000000-0000-4000-8000-000000000005', entityKind: 'product_variant', code: 'DAHD0047', title: 'Automatic Mini Jet Hand Dryer', price: '13545', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-05' },
  { id: '10000000-0000-4000-8000-000000000006', entityKind: 'product_variant', code: 'DAHD0061', title: 'Slimmest High Speed Hand Dryer SS304', price: '11855', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-06' },
  { id: '10000000-0000-4000-8000-000000000007', entityKind: 'product_variant', code: 'DAHD0061-B', title: 'Slimmest High Speed Hand Dryer SS304 Black', price: '15990', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-07' },
  { id: '10000000-0000-4000-8000-000000000008', entityKind: 'product_variant', code: 'DAHD0080', title: '304 Stainless Steel High Speed Hand Dryer', price: '12640', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-08' },
  { id: '10000000-0000-4000-8000-000000000009', entityKind: 'product_variant', code: 'DAHD0061-RG', title: 'Slimmest High Speed Hand Dryer SS304 Rose Gold', price: '16150', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-09' },
  { id: '10000000-0000-4000-8000-000000000010', entityKind: 'product_variant', code: 'DAHD0061-G', title: 'Slimmest High Speed Hand Dryer SS304 Gold', price: '16150', basis: 'per_unit', currency: 'INR', evidenceId: 'ev-10' },
];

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

function createEndToEndHarness() {
  let turnOrdinal = 0;
  let reviewSeq = 0;
  let actionSeq = 0;
  let draftSeq = 0;
  const sqlWriteLog: string[] = [];

  const threadMetaById = new Map<string, { id: string; title: string; created_by: string; active_revision: number }>();
  const threadMemoryById = new Map<string, ThreadMemoryState>();
  const turnsById = new Map<string, Record<string, unknown>>();
  const turnsByReq = new Map<string, { turnId: string; requestHash: string }>();
  const workflowActionsById = new Map<string, Record<string, unknown>>();
  const reviewsById = new Map<string, Record<string, unknown>>();
  const draftsById = new Map<string, Record<string, unknown>>();

  const recomputeReview = (rev: Record<string, unknown>) => {
    const lines = rev.lines as Array<Record<string, unknown>>;
    const unresolved: Array<{ lineId: string; ordinal: number; code: string; severity: 'blocking' | 'warning'; message: string }> = [];
    let subtotal = 0;
    for (const l of lines) {
      if (l.excluded) continue;
      if (!l.entityId) {
        unresolved.push({ lineId: String(l.id), ordinal: Number(l.ordinal), code: 'offering_unmatched', severity: 'blocking', message: `Line #${l.ordinal} unresolved` });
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
    const freight = (rev.terms as Record<string, unknown>)?.freightCharge as { mode?: string; amount?: string } | undefined;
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
      if (/^\s*(?:insert|update|delete)\b/.test(qLow)) {
        sqlWriteLog.push(qLow.slice(0, 80));
      }

      if (qLow.includes('from knowledge_entities')) {
        return {
          rows: HAND_DRYER_10.map((c) => ({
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
        const turnId =
          typeof params[0] === 'string' && /^[0-9a-f-]{36}$/i.test(params[0])
            ? params[0]
            : `88888888-8888-4888-8888-${String(turnOrdinal).padStart(12, '0')}`;
        const reqId = String(params[5] ?? params[4] ?? `req-${turnOrdinal}`);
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
          status: 'running',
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
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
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

  const fakeRetrieval = {
    priceOf: vi.fn(async (_ws: string, query: string, _proj?: string, opts?: { quantity?: string }) => {
      const qNorm = query.toLowerCase().trim();
      const hit = HAND_DRYER_10.find((c) => c.code.toLowerCase() === qNorm || c.id === query || c.title.toLowerCase() === qNorm);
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
      const hit = HAND_DRYER_10.find((c) => c.id === input.entityId);
      if (!hit) return { status: 'not_found' as const, entity: null, observations: [] };
      return { status: 'stale' as const, entity: { entityId: hit.id, entityKind: hit.entityKind, code: hit.code, title: hit.title }, observations: [] };
    }),
    discover: vi.fn(async () => ({
      model: 'mock',
      queryVariants: ['hand dryer'],
      routes: [{ route: 'lexical', status: 'ok', hitCount: HAND_DRYER_10.length, durationMs: 2, safeError: null }],
      recoveryApplied: false,
      recoveryReason: null,
      capabilityStatus: 'skipped',
      matchedConcepts: [],
      candidates: HAND_DRYER_10.map((h, idx) => ({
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
    })),
  };

  const fakeQuotations = {
    createReview: vi.fn(async (_ws: string, _user: string, _aud: string, input: Record<string, unknown>) => {
      reviewSeq += 1;
      const id = `55555555-5555-4555-8555-${String(reviewSeq).padStart(12, '0')}`;
      const rawLines = (input.lines as Array<Record<string, unknown>>) ?? [];
      const lines = rawLines.map((l, idx) => {
        const hit = HAND_DRYER_10.find((c) => c.id === l.entityId || c.code.toLowerCase() === String(l.itemCode ?? '').toLowerCase());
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
        terms: { ...((input.terms as Record<string, unknown>) ?? {}), ...(input.freightCharge ? { freightCharge: input.freightCharge } : {}) },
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
    authorizeAndGenerateDirectDraft: vi.fn(async (_ws: string, _user: string, _aud: string, reviewId: string, input: Record<string, unknown>) => {
      const r = reviewsById.get(reviewId)!;
      draftSeq += 1;
      const draftId = `44444444-4444-4444-8444-${String(draftSeq).padStart(12, '0')}`;
      const draft = {
        id: draftId,
        reviewId,
        versionNumber: 1,
        draftCode: `QT-${reviewId.slice(-6).toUpperCase()}-V1`,
        templateId: '01-executive-letter',
        templateVersion: '1.0.0',
        approvalStatus: 'not_required',
        snapshotDigest: `digest-${draftSeq}`,
        snapshot: { buyerName: r.buyerName, lines: r.lines },
        totals: r.totals,
        pdfStatus: 'ready' as const,
        pdfPageCount: 1,
        pdfSizeBytes: 24576,
        pdfRenderMs: 120,
        pdfError: null,
        authorizationMethod: input.authorizationMethod,
        ownerTurnId: input.ownerTurnId,
        createdAt: new Date().toISOString(),
      };
      r.status = 'DRAFT_CREATED';
      (r.drafts as unknown[]).unshift(draft);
      draftsById.set(draftId, draft);
      return { idempotentReplay: false, authorizationMethod: input.authorizationMethod, draft };
    }),
    listDrafts: vi.fn(async () => [...draftsById.values()]),
    listReviews: vi.fn(async () => [...reviewsById.values()]),
  };

  const fakePricing = {
    getStockSnapshotsBulk: vi.fn(async (_ws: string, input: { items: Array<{ entityId: string; location: string }> }) =>
      input.items.map((it) => ({ entityId: it.entityId, location: it.location, status: 'stale', availableQuantity: null, unit: 'units', observedAt: null })),
    ),
  };

  const fakeResultSessions = {
    createSession: vi.fn(async (_ws: string, input: { candidates: unknown[]; pageSize?: number }) => {
      const ps = input.pageSize ?? 10;
      const shown = Math.min(input.candidates.length, ps);
      return { sessionId: `sess-${Date.now()}`, pageNumber: 1, totalEligible: input.candidates.length, shownCount: shown, remainingCount: Math.max(0, input.candidates.length - shown), exhausted: shown >= input.candidates.length, nextCursor: null, revision: 1 };
    }),
  };

  const parser = createParser();
  const verifier = new ClaimVerifierService(fakeRetrieval as never, fakePricing as never);
  const renderer = new AnswerRendererService({ isOpenAiEnabled: () => false } as never, { get: () => true } as never);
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

  return { scope, conv, workflows, fakeQuotations, reviewsById, draftsById, sqlWriteLog };
}

describe('Section 1 & 5: Intent Typos, Hinglish Split-Verbs, Only-Scope & Recipient Extraction', () => {
  it('parses "create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is <test phone>." cleanly', async () => {
    const parser = createParser();
    const msg = `create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is ${SYNTHETIC_PHONE_B}.`;
    const parsed = await parser.parseTurn(msg, [], {} as ThreadMemoryState);

    expect(parsed.task).toBe('start_or_resume_quote');
    expect(parsed.responseFormat?.onlyFields).toBeUndefined();
    expect(parsed.requirements).toHaveLength(1);
    expect(parsed.requirements[0].entityRefs[0]?.raw).toBe('DAHD0032');
    expect(parsed.requirements[0].quantity).toBe('20');
    expect(parsed.requirements[0].buyerName?.toLowerCase()).toBe('rishi');
    expect(parsed.requirements[0].buyerPhone?.replace(/\D/g, '')).toBe(SYNTHETIC_PHONE_B);
  });

  it('supports every required quote spelling and Hinglish/Hindi split-verb command while protecting negations & lookups', async () => {
    const parser = createParser();
    const spellings = ['quation', 'qutation', 'quatation', 'qoutation', 'qutaion', 'quotation', 'quote'];
    for (const sp of spellings) {
      const res = await parser.parseTurn(
        `create the ${sp} of only DAHD0032 of 20 quantity and client name is rishi and his number is ${SYNTHETIC_PHONE_B}.`,
        [],
        {} as ThreadMemoryState,
      );
      expect(res.task, `spelling "${sp}"`).toBe('start_or_resume_quote');
      expect(res.requirements[0].quantity, `qty for "${sp}"`).toBe('20');
      expect(res.requirements[0].buyerName?.toLowerCase(), `buyer for "${sp}"`).toBe('rishi');
    }

    const hinglish = await parser.parseTurn(
      'mujhe DAHD0032 ka 20 quantity ka quotation bana ke do, client ka name Rishi hai',
      [],
      {} as ThreadMemoryState,
    );
    expect(hinglish.task).toBe('start_or_resume_quote');
    expect(hinglish.requirements[0].entityRefs[0]?.raw).toBe('DAHD0032');
    expect(hinglish.requirements[0].quantity).toBe('20');
    expect(hinglish.requirements[0].buyerName?.toLowerCase()).toBe('rishi');

    const hindi = await parser.parseTurn(
      `DAHD0032 20 qty ka कोटेशन बना दो Rishi ke naam par phone ${SYNTHETIC_PHONE_B}`,
      [],
      {} as ThreadMemoryState,
    );
    expect(hindi.task).toBe('start_or_resume_quote');
    expect(hindi.requirements[0].buyerName?.toLowerCase()).toBe('rishi');

    const negated = await parser.parseTurn('Please do not create a quotation for DAHD0032', [], {} as ThreadMemoryState);
    expect(negated.task).not.toBe('start_or_resume_quote');

    const help = await parser.parseTurn('quotation kaise banate hain?', [], {} as ThreadMemoryState);
    expect(help.task).not.toBe('start_or_resume_quote');

    const lookup = await parser.parseTurn("What's the price of DAHD0032?", [], {} as ThreadMemoryState);
    expect(lookup.task).toBe('exact_lookup');
  });

  it('scopes "only", "just", and "sirf" locally without misreading client name or qty as display columns', async () => {
    const parser = createParser();

    const p1 = await parser.parseTurn(
      `create the quation of only DAHD0032 of 20 qty and client name is rishi and his number is ${SYNTHETIC_PHONE_B}`,
      [],
      {} as ThreadMemoryState,
    );
    expect(p1.responseFormat?.onlyFields).toBeUndefined();

    const p2 = await parser.parseTurn('make quote for just DAHD0032 20 qty client name is rishi', [], {} as ThreadMemoryState);
    expect(p2.responseFormat?.onlyFields).toBeUndefined();

    const p3 = await parser.parseTurn('sirf DAHD0032 ka 20 qty quotation bana do client ka naam Rishi hai', [], {} as ThreadMemoryState);
    expect(p3.responseFormat?.onlyFields).toBeUndefined();

    const p4 = await parser.parseTurn('only show price and unit for DAHD0032', [], {} as ThreadMemoryState);
    expect(p4.responseFormat?.onlyFields).toEqual(['price', 'unit']);

    const p5 = await parser.parseTurn('show names only for hand dryers', [], {} as ThreadMemoryState);
    expect(p5.responseFormat?.namesOnly).toBe(true);
  });

  it('extracts recipient cleanly across unquoted "client name is ...", Hinglish, and "Rishi ke naam par" without absorbing phone phrase', () => {
    const r1 = parseCommercialMessage(
      `create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is ${SYNTHETIC_PHONE_B}.`,
    );
    expect(r1.facts.buyerName?.toLowerCase()).toBe('rishi');
    expect(r1.facts.buyerPhone?.replace(/\D/g, '')).toBe(SYNTHETIC_PHONE_B);
    expect(r1.lines).toHaveLength(1);
    expect(r1.lines[0].sku).toBe('DAHD0032');
    expect(r1.lines[0].quantity).toBe('20');

    const r2 = parseCommercialMessage('client name is rishi');
    expect(r2.facts.buyerName?.toLowerCase()).toBe('rishi');
    expect(r2.facts.buyerPhone ?? null).toBeNull();

    const r3 = parseCommercialMessage(
      `mujhe DAHD0032 ka 20 quantity ka quotation bana ke do, client ka naam Rishi hai aur phone ${SYNTHETIC_PHONE_A}`,
    );
    expect(r3.facts.buyerName?.toLowerCase()).toBe('rishi');
    expect(r3.facts.buyerPhone?.replace(/\D/g, '')).toBe(SYNTHETIC_PHONE_A);

    const r4 = parseCommercialMessage(`DAHD0032 20 qty Rishi ke naam par, number ${SYNTHETIC_PHONE_B}`);
    expect(r4.facts.buyerName?.toLowerCase()).toBe('rishi');
    expect(r4.facts.buyerPhone?.replace(/\D/g, '')).toBe(SYNTHETIC_PHONE_B);
  });
});

describe('Section 1, 4 & 6.2: Primary A -> B -> Lookup Journey with Direct Draft Authorization & Pure GET', () => {
  it('generates independent Quote A (10 items), then direct Quote B (DAHD0032 x 20 for Rishi), then pure price lookup with zero bleed & zero GET writes', async () => {
    const h = createEndToEndHarness();

    // Turn 1: Ask for hand dryer quote -> 10 choices in stable order
    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'journey-t1',
      message: 'create a quotation for hand dryer products.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t1.result?.workflow?.state).toBe('needs_selection');

    // Turn 2: 10 each across all 10 listed -> Quote A (100 units, ₹18,10,550 before tax)
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'journey-t2',
      threadId: t1.threadId,
      message: 'quantity must be 10 of all products which you listed above.',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const revAId = t2.result?.workflow?.reviewId!;
    expect(revAId).toBeTruthy();
    const revA = h.reviewsById.get(revAId)!;
    expect((revA.totals as Record<string, unknown>).subtotal).toBe('1810550');

    // Turn 3: Supply synthetic buyer for A in chat -> directly generates Quote A PDF owned by t3!
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'journey-t3',
      threadId: t1.threadId,
      message: `Client: Horizon Hotels, phone ${SYNTHETIC_PHONE_A}`,
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t3.artifacts).toHaveLength(1);
    const artA = t3.artifacts![0];
    expect(artA.ownerTurnId).toBe(t3.id);
    expect(artA.reviewId).toBe(revAId);
    expect(artA.pdfStatus).toBe('ready');
    expect(artA.generationSource).toBe('chat_requested_draft');

    // Turn 4: Same thread -> Quote B with typo "quation", "only DAHD0032", "client name is rishi and his number is ..."
    const t4 = await h.conv.submitTurn(h.scope, {
      requestId: 'journey-t4',
      threadId: t1.threadId,
      message: `create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is ${SYNTHETIC_PHONE_B}.`,
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t4.artifacts).toHaveLength(1);
    const artB = t4.artifacts![0];
    expect(artB.ownerTurnId).toBe(t4.id);
    expect(artB.reviewId).not.toBe(revAId);
    expect(artB.draftVersionId).not.toBe(artA.draftVersionId);
    expect(artB.pdfStatus).toBe('ready');

    const revB = h.reviewsById.get(artB.reviewId)!;
    const bLines = revB.lines as Array<Record<string, unknown>>;
    expect(bLines).toHaveLength(1);
    expect(bLines[0]).toMatchObject({ itemCode: 'DAHD0032', quotedQuantity: '20' });
    expect(String(revB.buyerName).toLowerCase()).toBe('rishi');
    expect((revB.totals as Record<string, unknown>).subtotal).toBe('218000');
    // Clean single-column answer: shows Rishi, DAHD0032, ₹2,18,000; NO phone number, NO template slug, NO A's code!
    expect(t4.answerText).toMatch(/rishi/i);
    expect(t4.answerText).toContain('DAHD0032');
    expect(t4.answerText).toContain('2,18,000');
    expect(t4.answerText).not.toContain(SYNTHETIC_PHONE_B);
    expect(t4.answerText).not.toContain('01-executive-letter');
    expect(t4.answerText).not.toContain(artA.draftCode);

    // Quote A must remain 100% untouched!
    expect((revA.lines as Array<Record<string, unknown>>)).toHaveLength(10);
    expect((revA.totals as Record<string, unknown>).subtotal).toBe('1810550');

    // Turn 5: Price lookup ONLY -> zero workflow mutation, zero extra drafts!
    const t5 = await h.conv.submitTurn(h.scope, {
      requestId: 'journey-t5',
      threadId: t1.threadId,
      message: "What's the price of DAHD0032?",
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t5.result?.task).toBe('exact_lookup');
    expect(t5.artifacts).toBeUndefined();
    expect(h.reviewsById.size).toBe(2);
    expect(h.draftsById.size).toBe(2);

    // Pure read-only GET workflow check: calling getThreadWorkflow MUST perform ZERO DB writes!
    const writesBeforeGet = h.sqlWriteLog.length;
    await h.workflows.getThreadWorkflow(h.scope.workspaceId, t1.threadId, 'buyer', h.scope.capabilities);
    await h.workflows.getThreadWorkflow(h.scope.workspaceId, t1.threadId, 'buyer', h.scope.capabilities);
    expect(h.sqlWriteLog.length).toBe(writesBeforeGet);
  });
});

describe('Section 5.3: 10/7 Partial Quantity Sequence & Authoritative Gap Model', () => {
  it('asks ONLY for missing rows [3, 6, 10], accepts "#6 is 8" -> asks [3, 10], then "5 each for remaining" -> [2,3,5,4,5,8,6,7,8,5]', async () => {
    const h = createEndToEndHarness();

    // 10 lines with quantities [2, 3, null, 4, 5, null, 6, 7, 8, null] and buyer already supplied
    const tenLineMsg =
      `Create quotation for client name is Rishi and his number is ${SYNTHETIC_PHONE_B}:\n` +
      'DAHD0032 2 qty\n' +
      'DAHD0063-B 3 qty\n' +
      'DAHD0063-G\n' +
      'DAHD0063 4 qty\n' +
      'DAHD0047 5 qty\n' +
      'DAHD0061\n' +
      'DAHD0061-B 6 qty\n' +
      'DAHD0080 7 qty\n' +
      'DAHD0061-RG 8 qty\n' +
      'DAHD0061-G';

    const t1 = await h.conv.submitTurn(h.scope, {
      requestId: 'gap10-t1',
      message: tenLineMsg,
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t1.result?.workflow?.state).toBe('needs_quantities');
    expect(t1.result?.workflow?.nextAction?.kind).toBe('enter_quantities');
    const actionLines = (t1.result?.workflow?.nextAction?.payload?.lines as Array<{ ordinal: number }>) ?? [];
    expect(actionLines.map((l) => l.ordinal)).toEqual([3, 6, 10]);

    // Prose MUST say 7 of 10 saved and list ONLY #3, #6, #10 (never repeating #1 DAHD0032 or #2 DAHD0063-B!)
    expect(t1.answerText).toContain('7 of 10');
    expect(t1.answerText).toContain('#3');
    expect(t1.answerText).toContain('#6');
    expect(t1.answerText).toContain('#10');
    expect(t1.answerText).not.toContain('DAHD0032');

    // Turn 2: partial reply "#6 is 8" -> asks ONLY for [3, 10]!
    const t2 = await h.conv.submitTurn(h.scope, {
      requestId: 'gap10-t2',
      threadId: t1.threadId,
      message: '#6 is 8',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    expect(t2.result?.workflow?.state).toBe('needs_quantities');
    const remainingLines = (t2.result?.workflow?.nextAction?.payload?.lines as Array<{ ordinal: number }>) ?? [];
    expect(remainingLines.map((l) => l.ordinal)).toEqual([3, 10]);
    expect(t2.answerText).toContain('8 of 10');
    expect(t2.answerText).toContain('#3');
    expect(t2.answerText).toContain('#10');

    // Turn 3: "5 each for remaining" -> final vector [2,3,5,4,5,8,6,7,8,5] & generates draft ONCE!
    const t3 = await h.conv.submitTurn(h.scope, {
      requestId: 'gap10-t3',
      threadId: t1.threadId,
      message: '5 each for remaining',
      attachmentIds: [],
      requestedAudience: 'buyer',
    });
    const rev = h.reviewsById.get(t1.result!.workflow!.reviewId!)!;
    expect((rev.lines as Array<Record<string, unknown>>).map((l) => Number(l.quotedQuantity))).toEqual([
      2, 3, 5, 4, 5, 8, 6, 7, 8, 5,
    ]);
    expect(h.draftsById.size).toBe(1);
    expect(t3.artifacts).toHaveLength(1);
    expect(t3.artifacts![0].ownerTurnId).toBe(t3.id);
  });

  it('derives authoritative gap model cleanly for single missing buyer field vs complete review', () => {
    const gap = deriveQuoteGapModel({
      revision: 1,
      buyerName: 'Rishi',
      buyerDetails: {},
      lines: [
        { id: 'l1', ordinal: 1, entityId: 'e1', itemCode: 'DAHD0032', itemTitle: 'Hand Dryer', quotedQuantity: '20' },
      ],
      unresolvedDecisions: [],
    });
    expect(gap.missingBuyerFields).toEqual(['phone']);
    expect(gap.missingQuantityRows).toEqual([]);
    expect(gap.canGenerate).toBe(false);
  });
});

describe('Section 7: Rolling 24-Hour Memory Boundary (23:59:59 vs 24:00:00)', () => {
  it('keeps 09:00 fact live at 08:59:59 next day, expires at exact 09:00:00, never extends on follow-up, and preserves 20:00 fact independently', () => {
    const t0900 = new Date('2026-12-23T09:00:00.000Z');
    const t2000 = new Date('2026-12-23T20:00:00.000Z');
    const next085959 = new Date('2026-12-24T08:59:59.000Z');
    const next090000 = new Date('2026-12-24T09:00:00.000Z');
    const next195959 = new Date('2026-12-24T19:59:59.000Z');
    const next200000 = new Date('2026-12-24T20:00:00.000Z');

    // Exact boundary predicate checks
    expect(isWithinRolling24Hours(t0900, next085959)).toBe(true);
    expect(isWithinRolling24Hours(t0900, next090000)).toBe(false);
    expect(isWithinRolling24Hours(undefined, next085959)).toBe(false); // missing timestamps fail closed

    // Derived fact expiry clamps to earliest dependency expiry (t0900 + 24h, NOT t2000 + 24h!)
    const derivedExp = computeWorkingFactExpiry(t2000, [new Date(t0900.getTime() + 24 * 60 * 60 * 1000)]);
    expect(derivedExp.toISOString()).toBe('2026-12-24T09:00:00.000Z');

    const memory: ThreadMemoryState = {
      activeReviewId: 'rev-rishi',
      activeReviewSourceAt: t0900.toISOString(),
      recentTurns: [
        { turnId: 'turn-0900', messageText: 'Quote for Rishi', answerSummary: 'Created for Rishi', language: 'en', sourceAt: t0900.toISOString() },
        { turnId: 'turn-2000', messageText: 'Change qty to 15', answerSummary: 'Updated qty to 15', language: 'en', sourceAt: t2000.toISOString() },
      ],
      displayedLists: [
        { turnId: 'turn-0900', label: 'hand dryers', sourceAt: t0900.toISOString(), items: [] },
      ],
    };

    // At 08:59:59 next day: BOTH 09:00 and 20:00 entries are live
    const at235959 = pruneExpiredMemoryState(memory, next085959);
    expect(at235959.pruned.activeReviewId).toBe('rev-rishi');
    expect(at235959.pruned.recentTurns).toHaveLength(2);
    expect(at235959.pruned.displayedLists).toHaveLength(1);

    // At exact 09:00:00 next day: 09:00 entries are UNAVAILABLE; 20:00 turn remains live on its own clock!
    const at240000 = pruneExpiredMemoryState(memory, next090000);
    expect(at240000.pruned.activeReviewId).toBeNull();
    expect(at240000.pruned.displayedLists).toBeUndefined();
    expect(at240000.pruned.recentTurns?.map((t) => t.turnId)).toEqual(['turn-2000']);

    // At 19:59:59 next day: 20:00 turn still live; at exact 20:00:00: purged completely
    expect(pruneExpiredMemoryState(memory, next195959).pruned.recentTurns).toHaveLength(1);
    expect(pruneExpiredMemoryState(memory, next200000).pruned.recentTurns).toBeUndefined();
  });
});
