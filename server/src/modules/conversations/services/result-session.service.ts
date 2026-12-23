/**
 * Server-owned paginated discovery result sessions (Section 5 & Gate A07).
 *
 * Guarantees:
 *  - Persists full ordered eligible candidate IDs, reasons, constraints,
 *    catalogue generation, shown IDs, rejected IDs, and page history.
 *  - Opaque, revision-bound cursors with atomic page advancement and
 *    `retrieval_page_idempotency` so concurrent "next" requests on the same
 *    cursor NEVER consume two pages or skip items.
 *  - Rechecks live entity visibility, active status, current price, and
 *    stock projections on EVERY page read (revoked/deleted items drop out).
 *  - Supports Back/Compare revisit without corrupting forward cursor,
 *    rejection suppression ("ye pasand nahi"), and honest exhaustion after
 *    showing e.g. 6 + 6 + 6 + 2 = 20 unique items.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { jsonb, one, q, uuidArray } from '../../knowledge/knowledge.db.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  type PriceObservationCandidate,
  selectEligiblePriceObservations,
} from '../../pricing/dto/pricing.contracts.js';
import type { ConversationActorScope } from '../dto/conversation.contracts.js';

export interface StoredResultCandidate {
  entityId: string;
  code: string;
  title: string;
  entityKind: string;
  verified: boolean;
  reason: string | null;
  score: number;
  priceAmount: string | null;
  currency: string | null;
  basis: string | null;
  evidenceId: string | null;
  sourceVersionId: string | null;
}

export interface ResultPageItem extends StoredResultCandidate {
  ordinalInPage: number;
  globalOrdinal: number;
  liveAvailable: boolean;
  stockQuantity: string | null;
  stockBasis: string | null;
  priceChanged: boolean;
}

export interface ResultPageResponse {
  sessionId: string;
  pageNumber: number;
  pageSize: number;
  items: ResultPageItem[];
  totalEligible: number;
  shownCount: number;
  remainingCount: number;
  exhausted: boolean;
  incomplete: boolean;
  catalogueChanged: boolean;
  nextCursor: string | null;
  revision: number;
}

interface CursorPayload {
  s: string;
  o: number;
  r: number;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(token: string): CursorPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Partial<CursorPayload>;
    if (typeof parsed.s === 'string' && typeof parsed.o === 'number' && typeof parsed.r === 'number') {
      return { s: parsed.s, o: parsed.o, r: parsed.r };
    }
    return null;
  } catch {
    return null;
  }
}

@Injectable()
export class ResultSessionService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async createSession(
    ws: string,
    input: {
      threadId: string;
      actorUserId: string | null;
      effectiveAudience: Projection;
      requirementKey: string;
      rfqLineId?: string | null;
      queryText: string;
      constraints: Record<string, unknown>;
      candidates: StoredResultCandidate[];
      pageSize?: number;
      incomplete?: boolean;
      frontier?: Record<string, unknown>;
    },
  ): Promise<ResultPageResponse> {
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 10));
    // Deduplicate strictly by entityId while preserving ranking order
    const seenIds = new Set<string>();
    const deduped: StoredResultCandidate[] = [];
    for (const c of input.candidates) {
      if (!c.entityId || seenIds.has(c.entityId)) continue;
      seenIds.add(c.entityId);
      deduped.push(c);
    }

    const queryFingerprint = createHash('sha256')
      .update(JSON.stringify([input.queryText.trim().toLowerCase(), input.constraints, input.effectiveAudience]))
      .digest('hex')
      .slice(0, 32);

    const firstSlice = deduped.slice(0, pageSize);
    const nextOffset = firstSlice.length;
    const exhausted = nextOffset >= deduped.length && !input.incomplete;
    const sessionId = randomUUID();

    const { catalogueGen, hydrated } = await this.database.withTenant(ws, async (tx) => {
      const revRow = await one<{ fp: string }>(
        tx,
        sql`SELECT concat_ws(':', count(*), COALESCE(max(active_generation), 0)) AS fp
            FROM knowledge_sources WHERE workspace_id = ${ws} AND deleted_at IS NULL`,
      );
      const catalogueGen = revRow?.fp ?? '0:0';
      const hydrated = await this.rehydrateLiveItems(tx, ws, firstSlice, input.effectiveAudience, 0);
      const shownIds = hydrated.map((i) => i.entityId);
      const pageEntry = { pageNumber: 1, offset: 0, entityIds: shownIds, shownAt: new Date().toISOString() };

      await tx.execute(sql`
        INSERT INTO retrieval_result_sessions (
          id, workspace_id, thread_id, actor_user_id, effective_audience, requirement_key, rfq_line_id,
          query_text, query_fingerprint, constraints_json, preference_version, catalogue_generation,
          ranking_version, ordered_results_json, shown_entity_ids, rejected_entity_ids, selected_entity_ids,
          next_offset, page_size, exhausted, incomplete, frontier_json, page_history_json, revision
        ) VALUES (
          ${sessionId}, ${ws}, ${input.threadId}, ${input.actorUserId}, ${input.effectiveAudience},
          ${input.requirementKey}, ${input.rfqLineId ?? null}, ${input.queryText.slice(0, 500)},
          ${queryFingerprint}, ${jsonb(input.constraints)}, 1, ${catalogueGen}, 'rrf-v2',
          ${jsonb(deduped)}, ${uuidArray(shownIds)}, '{}'::uuid[], '{}'::uuid[],
          ${nextOffset}, ${pageSize}, ${exhausted}, ${Boolean(input.incomplete)},
          ${jsonb(input.frontier ?? {})}, ${jsonb([pageEntry])}, 1
        )`);

      return { catalogueGen, hydrated };
    });

    const remainingCount = Math.max(0, deduped.length - nextOffset);
    return {
      sessionId,
      pageNumber: 1,
      pageSize,
      items: hydrated,
      totalEligible: deduped.length,
      shownCount: hydrated.length,
      remainingCount,
      exhausted,
      incomplete: Boolean(input.incomplete),
      catalogueChanged: false,
      nextCursor: !exhausted ? encodeCursor({ s: sessionId, o: nextOffset, r: 1 }) : null,
      revision: 1,
    };
  }

  /**
   * Advances a server-owned result session atomically.
   * Concurrent calls with the same cursor never skip pages or double-consume!
   */
  async nextPage(
    ws: string,
    input: {
      sessionId: string;
      cursorToken?: string | null;
      requestId: string;
      effectiveAudience: Projection;
    },
    actor?: ConversationActorScope,
  ): Promise<ResultPageResponse> {
    const decoded = input.cursorToken ? decodeCursor(input.cursorToken) : null;
    if (input.cursorToken && (!decoded || decoded.s !== input.sessionId)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_result_cursor', 'Result pagination cursor is invalid or belongs to another session.');
    }

    return this.database.withTenant(ws, async (tx) => {
      const session = await one<{
        id: string;
        actor_user_id: string | null;
        thread_created_by: string | null;
        effective_audience: Projection;
        catalogue_generation: string;
        ordered_results_json: StoredResultCandidate[];
        shown_entity_ids: string[];
        rejected_entity_ids: string[];
        next_offset: number;
        page_size: number;
        exhausted: boolean;
        incomplete: boolean;
        page_history_json: Array<{ pageNumber: number; offset: number; entityIds: string[]; shownAt: string }>;
        revision: number;
        expires_at: string;
      }>(
        tx,
        sql`SELECT s.id, s.actor_user_id, t.created_by AS thread_created_by,
                   s.effective_audience, s.catalogue_generation, s.ordered_results_json, s.shown_entity_ids,
                   s.rejected_entity_ids, s.next_offset, s.page_size, s.exhausted, s.incomplete, s.page_history_json,
                   s.revision, s.expires_at
            FROM retrieval_result_sessions s
            LEFT JOIN conversation_threads t ON t.workspace_id = s.workspace_id AND t.id = s.thread_id
            WHERE s.workspace_id = ${ws} AND s.id = ${input.sessionId}
            FOR UPDATE OF s`,
      );
      if (!session) {
        throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
      }
      if (actor) {
        const ownerId = session.thread_created_by ?? session.actor_user_id;
        if (ownerId !== actor.userId) {
          if (actor.canViewAll) {
            throw apiError(
              HttpStatus.FORBIDDEN,
              'thread_read_only',
              'You have read-only visibility into teammate conversations.',
            );
          }
          throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
        }
      }
      if (input.effectiveAudience === 'buyer' && session.effective_audience === 'internal') {
        throw apiError(HttpStatus.FORBIDDEN, 'internal_session_denied', 'Cannot read an internal result session in buyer view.');
      }
      if (new Date(session.expires_at).getTime() < Date.now()) {
        throw apiError(HttpStatus.GONE, 'result_session_expired', 'Search result session has expired; run a fresh search.');
      }

      const cursorKey = input.cursorToken ?? `offset:${session.next_offset}:r:${session.revision}`;

      // 1) Exact idempotency replay check
      const existingReplay = await one<{ response_json: ResultPageResponse }>(
        tx,
        sql`SELECT response_json FROM retrieval_page_idempotency
            WHERE workspace_id = ${ws} AND session_id = ${session.id}
              AND cursor_token = ${cursorKey} AND request_id = ${input.requestId}`,
      );
      if (existingReplay) {
        return existingReplay.response_json;
      }

      // Check current catalogue generation for drift
      const revRow = await one<{ fp: string }>(
        tx,
        sql`SELECT concat_ws(':', count(*), COALESCE(max(active_generation), 0)) AS fp
            FROM knowledge_sources WHERE workspace_id = ${ws} AND deleted_at IS NULL`,
      );
      const catalogueChanged = (revRow?.fp ?? '0:0') !== session.catalogue_generation;

      const allOrdered = session.ordered_results_json ?? [];
      const rejectedSet = new Set(session.rejected_entity_ids ?? []);
      const history = session.page_history_json ?? [];

      // 2) Concurrent second tab presenting an already-consumed cursor -> return THAT historical page
      //    instead of silently consuming another forward page!
      if (decoded && decoded.o < session.next_offset) {
        const matchedHist = history.find((h) => h.offset === decoded.o);
        if (matchedHist) {
          const histMap = new Map(allOrdered.map((c) => [c.entityId, c]));
          const slice = matchedHist.entityIds
            .filter((eid) => !rejectedSet.has(eid))
            .map((eid) => histMap.get(eid))
            .filter((c): c is StoredResultCandidate => Boolean(c));
          const hydrated = await this.rehydrateLiveItems(tx, ws, slice, input.effectiveAudience, matchedHist.offset);
          const remaining = allOrdered.filter((c) => !new Set(session.shown_entity_ids).has(c.entityId) && !rejectedSet.has(c.entityId)).length;
          return {
            sessionId: session.id,
            pageNumber: matchedHist.pageNumber,
            pageSize: session.page_size,
            items: hydrated,
            totalEligible: allOrdered.filter((c) => !rejectedSet.has(c.entityId)).length,
            shownCount: (session.shown_entity_ids ?? []).length,
            remainingCount: remaining,
            exhausted: session.exhausted,
            incomplete: session.incomplete,
            catalogueChanged,
            nextCursor: !session.exhausted ? encodeCursor({ s: session.id, o: session.next_offset, r: session.revision }) : null,
            revision: session.revision,
          };
        }
      }

      // 3) Advance forward through unseen, non-rejected, LIVE-permitted items!
      const shownSet = new Set(session.shown_entity_ids ?? []);
      const candidateBatch: StoredResultCandidate[] = [];
      let cursorIdx = session.next_offset;

      while (cursorIdx < allOrdered.length && candidateBatch.length < session.page_size) {
        const cand = allOrdered[cursorIdx];
        cursorIdx += 1;
        if (shownSet.has(cand.entityId) || rejectedSet.has(cand.entityId)) continue;
        candidateBatch.push(cand);
      }

      // Rehydrate live visibility/price/stock so revoked or deleted items are filtered out!
      let hydrated = await this.rehydrateLiveItems(tx, ws, candidateBatch, input.effectiveAudience, session.next_offset);

      // Batched stale-page top-up (Phase 4 & 7): if items in candidateBatch were deleted/revoked,
      // fetch unseen replacements in batches instead of serial 1-by-1 queries!
      while (hydrated.length < session.page_size && cursorIdx < allOrdered.length) {
        const needed = session.page_size - hydrated.length;
        const batchTarget = Math.max(needed * 2, session.page_size);
        const topUpBatch: Array<{ cand: StoredResultCandidate; endCursor: number }> = [];
        while (cursorIdx < allOrdered.length && topUpBatch.length < batchTarget) {
          const nextCand = allOrdered[cursorIdx];
          cursorIdx += 1;
          if (shownSet.has(nextCand.entityId) || rejectedSet.has(nextCand.entityId)) continue;
          topUpBatch.push({ cand: nextCand, endCursor: cursorIdx });
        }
        if (topUpBatch.length === 0) break;
        const extra = await this.rehydrateLiveItems(
          tx,
          ws,
          topUpBatch.map((b) => b.cand),
          input.effectiveAudience,
          session.next_offset + hydrated.length,
        );
        if (extra.length > needed) {
          const kept = extra.slice(0, needed);
          const lastKeptId = kept[kept.length - 1]?.entityId;
          const matchEntry = topUpBatch.find((b) => b.cand.entityId === lastKeptId);
          if (matchEntry) cursorIdx = matchEntry.endCursor;
          hydrated = [...hydrated, ...kept];
        } else {
          hydrated = [...hydrated, ...extra];
        }
      }

      // Re-number ordinals cleanly 1..pageSize
      hydrated = hydrated.map((item, idx) => ({
        ...item,
        ordinalInPage: idx + 1,
        globalOrdinal: (session.shown_entity_ids?.length ?? 0) + idx + 1,
      }));

      const newShownIds = [...(session.shown_entity_ids ?? []), ...hydrated.map((h) => h.entityId)];
      const newPageNum = history.length + 1;
      const newHistory = [
        ...history,
        {
          pageNumber: newPageNum,
          offset: session.next_offset,
          entityIds: hydrated.map((h) => h.entityId),
          shownAt: new Date().toISOString(),
        },
      ];
      const nextRev = session.revision + 1;
      const remainingEligible = allOrdered
        .slice(cursorIdx)
        .filter((c) => !shownSet.has(c.entityId) && !rejectedSet.has(c.entityId)).length;
      const exhausted = remainingEligible === 0 && !session.incomplete;

      await tx.execute(sql`
        UPDATE retrieval_result_sessions
        SET shown_entity_ids = ${uuidArray(newShownIds)},
            next_offset = ${cursorIdx},
            exhausted = ${exhausted},
            page_history_json = ${jsonb(newHistory)},
            revision = ${nextRev},
            updated_at = now()
        WHERE workspace_id = ${ws} AND id = ${session.id}`);

      const response: ResultPageResponse = {
        sessionId: session.id,
        pageNumber: newPageNum,
        pageSize: session.page_size,
        items: hydrated,
        totalEligible: allOrdered.filter((c) => !rejectedSet.has(c.entityId)).length,
        shownCount: newShownIds.length,
        remainingCount: remainingEligible,
        exhausted,
        incomplete: session.incomplete,
        catalogueChanged,
        nextCursor: !exhausted ? encodeCursor({ s: session.id, o: cursorIdx, r: nextRev }) : null,
        revision: nextRev,
      };

      await tx.execute(sql`
        INSERT INTO retrieval_page_idempotency (workspace_id, session_id, cursor_token, request_id, page_number, response_json)
        VALUES (${ws}, ${session.id}, ${cursorKey}, ${input.requestId}, ${newPageNum}, ${jsonb(response)})
        ON CONFLICT (workspace_id, session_id, cursor_token, request_id) DO NOTHING`);

      return response;
    });
  }

  /** Revisit a prior page (Back / Compare / Recap) without mutating the forward cursor. */
  async getPageByNumber(
    ws: string,
    sessionId: string,
    pageNumber: number,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ): Promise<ResultPageResponse> {
    return this.database.withTenant(ws, async (tx) => {
      const session = await one<{
        id: string;
        actor_user_id: string | null;
        thread_created_by: string | null;
        effective_audience: Projection;
        catalogue_generation: string;
        ordered_results_json: StoredResultCandidate[];
        shown_entity_ids: string[];
        rejected_entity_ids: string[];
        next_offset: number;
        page_size: number;
        exhausted: boolean;
        incomplete: boolean;
        page_history_json: Array<{ pageNumber: number; offset: number; entityIds: string[]; shownAt: string }>;
        revision: number;
      }>(
        tx,
        sql`SELECT s.id, s.actor_user_id, t.created_by AS thread_created_by,
                   s.effective_audience, s.catalogue_generation, s.ordered_results_json, s.shown_entity_ids,
                   s.rejected_entity_ids, s.next_offset, s.page_size, s.exhausted, s.incomplete, s.page_history_json, s.revision
            FROM retrieval_result_sessions s
            LEFT JOIN conversation_threads t ON t.workspace_id = s.workspace_id AND t.id = s.thread_id
            WHERE s.workspace_id = ${ws} AND s.id = ${sessionId}`,
      );
      if (!session) throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
      if (actor && !actor.canViewAll && (session.thread_created_by ?? session.actor_user_id) !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
      }
      if (effectiveAudience === 'buyer' && session.effective_audience === 'internal') {
        throw apiError(HttpStatus.FORBIDDEN, 'internal_session_denied', 'Cannot read an internal result session in buyer view.');
      }
      const hist = (session.page_history_json ?? []).find((h) => h.pageNumber === pageNumber);
      if (!hist) throw apiError(HttpStatus.NOT_FOUND, 'result_page_not_found', `Page ${pageNumber} has not been displayed in this session.`);

      const mapById = new Map((session.ordered_results_json ?? []).map((c) => [c.entityId, c]));
      const slice = hist.entityIds
        .map((eid) => mapById.get(eid))
        .filter((c): c is StoredResultCandidate => Boolean(c));
      const hydrated = await this.rehydrateLiveItems(tx, ws, slice, effectiveAudience, hist.offset);
      const revRow = await one<{ fp: string }>(
        tx,
        sql`SELECT concat_ws(':', count(*), COALESCE(max(active_generation), 0)) AS fp
            FROM knowledge_sources WHERE workspace_id = ${ws} AND deleted_at IS NULL`,
      );
      const rejectedSet = new Set(session.rejected_entity_ids ?? []);
      const remaining = (session.ordered_results_json ?? [])
        .slice(session.next_offset)
        .filter((c) => !rejectedSet.has(c.entityId)).length;

      return {
        sessionId: session.id,
        pageNumber: hist.pageNumber,
        pageSize: session.page_size,
        items: hydrated,
        totalEligible: (session.ordered_results_json ?? []).filter((c) => !rejectedSet.has(c.entityId)).length,
        shownCount: (session.shown_entity_ids ?? []).length,
        remainingCount: remaining,
        exhausted: session.exhausted,
        incomplete: session.incomplete,
        catalogueChanged: (revRow?.fp ?? '0:0') !== session.catalogue_generation,
        nextCursor: !session.exhausted ? encodeCursor({ s: session.id, o: session.next_offset, r: session.revision }) : null,
        revision: session.revision,
      };
    });
  }

  /** Suppresses rejected options ("ye pasand nahi") in this session. */
  async rejectEntities(
    ws: string,
    sessionId: string,
    entityIds: string[],
    actor?: ConversationActorScope,
  ): Promise<{ rejectedCount: number }> {
    if (entityIds.length === 0) return { rejectedCount: 0 };
    return this.database.withTenant(ws, async (tx) => {
      const row = await one<{
        actor_user_id: string | null;
        thread_created_by: string | null;
        rejected_entity_ids: string[];
      }>(
        tx,
        sql`SELECT s.actor_user_id, t.created_by AS thread_created_by, s.rejected_entity_ids
            FROM retrieval_result_sessions s
            LEFT JOIN conversation_threads t ON t.workspace_id = s.workspace_id AND t.id = s.thread_id
            WHERE s.workspace_id = ${ws} AND s.id = ${sessionId}
            FOR UPDATE OF s`,
      );
      if (!row) throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
      if (actor && (row.thread_created_by ?? row.actor_user_id) !== actor.userId) {
        if (actor.canViewAll) {
          throw apiError(
            HttpStatus.FORBIDDEN,
            'thread_read_only',
            'You have read-only visibility into teammate conversations.',
          );
        }
        throw apiError(HttpStatus.NOT_FOUND, 'result_session_not_found', 'Search result session not found.');
      }
      const merged = [...new Set([...(row.rejected_entity_ids ?? []), ...entityIds])];
      await tx.execute(sql`
        UPDATE retrieval_result_sessions
        SET rejected_entity_ids = ${uuidArray(merged)}, preference_version = preference_version + 1, revision = revision + 1, updated_at = now()
        WHERE workspace_id = ${ws} AND id = ${sessionId}`);
      return { rejectedCount: merged.length };
    });
  }

  async getLatestSessionForThread(ws: string, threadId: string, effectiveAudience: Projection) {
    return this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        next_offset: number;
        revision: number;
        exhausted: boolean;
        query_text: string;
      }>(
        tx,
        sql`SELECT id, next_offset, revision, exhausted, query_text
            FROM retrieval_result_sessions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId}
              AND expires_at > now()
              ${effectiveAudience === 'buyer' ? sql`AND effective_audience = 'buyer'` : sql``}
            ORDER BY updated_at DESC
            LIMIT 1`,
      ),
    );
  }

  /** Rechecks active visibility, live price, and current stock on every returned page. */
  private async rehydrateLiveItems(
    tx: Parameters<Parameters<DatabaseService['withTenant']>[1]>[0],
    ws: string,
    candidates: StoredResultCandidate[],
    projection: Projection,
    offsetBase: number,
  ): Promise<ResultPageItem[]> {
    if (candidates.length === 0) return [];
    const ids = candidates.map((c) => c.entityId);

    const liveEntities = await q<{ id: string; entity_key: string; title: string; entity_kind: string; source_version_id: string }>(
      tx,
      sql`SELECT e.id, e.entity_key, e.title, e.entity_kind, e.source_version_id
          FROM knowledge_entities e
          JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
          WHERE e.workspace_id = ${ws} AND e.id = ANY(${uuidArray(ids)})
            AND e.status = 'active' AND s.deleted_at IS NULL
            ${projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}`,
    );
    const liveMap = new Map(liveEntities.map((e) => [e.id, e]));
    const liveIds = liveEntities.map((e) => e.id);
    if (liveIds.length === 0) return [];

    const priceRows = await q<{
      entity_id: string;
      value_state: string;
      amount: string | null;
      currency: string | null;
      basis: string | null;
      price_list_scope: string | null;
      min_quantity: string | null;
      valid_from: string | null;
      valid_to: string | null;
      observed_at: string;
      evidence_id: string;
    }>(
      tx,
      sql`SELECT entity_id, value_state, amount::text, currency, basis, price_list_scope,
                 min_quantity::text, valid_from, valid_to, observed_at, evidence_id
          FROM knowledge_commercial_observations
          WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(liveIds)})
            AND observation_kind = 'price' AND is_current
            ${projection === 'buyer' ? sql`AND visibility <> 'internal_only'` : sql``}`,
    );
    const pricesByEntity = new Map<string, PriceObservationCandidate[]>();
    for (const p of priceRows) {
      const list = pricesByEntity.get(p.entity_id) ?? [];
      list.push({
        valueState: p.value_state,
        amount: p.amount,
        currency: p.currency,
        basis: p.basis,
        priceListScope: p.price_list_scope,
        minQuantity: p.min_quantity,
        validFrom: p.valid_from,
        validTo: p.valid_to,
        observedAt: p.observed_at,
        evidenceId: p.evidence_id,
      });
      pricesByEntity.set(p.entity_id, list);
    }

    const stockRows = await q<{ entity_id: string; quantity: string; basis: string }>(
      tx,
      sql`SELECT DISTINCT ON (entity_id) entity_id, quantity::text, basis
          FROM stock_current_projections
          WHERE workspace_id = ${ws} AND entity_id = ANY(${uuidArray(liveIds)})
          ORDER BY entity_id, (basis = 'available_to_sell') DESC, verified_at DESC`,
    );
    const stockMap = new Map(stockRows.map((s) => [s.entity_id, s]));

    const nowMs = Date.now();
    const out: ResultPageItem[] = [];
    for (const cand of candidates) {
      const live = liveMap.get(cand.entityId);
      if (!live) continue; // Revoked/deleted/internal-only dropped cleanly!
      const pOutcome = selectEligiblePriceObservations(pricesByEntity.get(live.id) ?? [], { asOfMs: nowMs });
      const livePriceAmount = pOutcome.status === 'resolved' ? pOutcome.effectiveAmount : cand.priceAmount;
      const liveCurrency = pOutcome.status === 'resolved' ? pOutcome.chosen.currency : cand.currency;
      const liveBasis = pOutcome.status === 'resolved' ? pOutcome.chosen.basis : cand.basis;
      const liveEvId = pOutcome.status === 'resolved' ? pOutcome.chosen.evidenceId : cand.evidenceId;
      const priceChanged = cand.priceAmount !== null && livePriceAmount !== null && cand.priceAmount !== livePriceAmount;
      const stock = stockMap.get(live.id);
      const ordinal = out.length + 1;
      out.push({
        ...cand,
        code: live.entity_key,
        title: live.title,
        entityKind: live.entity_kind,
        sourceVersionId: live.source_version_id,
        priceAmount: livePriceAmount,
        currency: liveCurrency,
        basis: liveBasis,
        evidenceId: liveEvId,
        ordinalInPage: ordinal,
        globalOrdinal: offsetBase + ordinal,
        liveAvailable: true,
        stockQuantity: stock?.quantity ?? null,
        stockBasis: stock?.basis ?? null,
        priceChanged,
      });
    }
    return out;
  }
}
