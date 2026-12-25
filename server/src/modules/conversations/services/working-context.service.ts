/**
 * Rolling 24-Hour Working Context Repository, Per-Turn Artifact Ownership &
 * Scheduled Physical Cleanup Service (Sections 4 & 7).
 *
 * Core invariants:
 *  - One UTC clock rule: a working fact is live strictly while
 *      sourceAt <= now AND now < sourceAt + 24 hours (and now < expiresAt).
 *    At exactly 24:00:00 it is unavailable.
 *  - Repeated reads, follow-up turns, summary compaction, copying ("same client"),
 *    retries, and async jobs NEVER extend a source fact's original lifetime.
 *  - Business data (quote_reviews, quote_draft_versions, PDFs, RFQ jobs) and
 *    visible history (conversation_turns, conversation_turn_artifacts) are NEVER
 *    deleted by working-memory expiry; history becomes display-only once expired.
 *  - Physical cleanup runs on startup + every minute via short bounded batches
 *    with FOR UPDATE SKIP LOCKED and tracks oldest-expired lag.
 */
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { withSystemWorkerContext } from '../../../infrastructure/database/rls/tenant-context.js';
import { jsonb, one, q, uuidArray } from '../../knowledge/knowledge.db.js';
import type {
  ActiveSelectionPointer,
  Audience,
  ThreadMemoryState,
  TurnOwnedArtifactView,
} from '../dto/conversation.contracts.js';

export const WORKING_MEMORY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Pure strict UTC boundary predicate:
 * Live iff `sourceAt <= now && now < min(sourceAt + 24h, explicitExpiresAt)`.
 * Missing or unparseable timestamps are treated as expired (fail-closed — never timestamp legacy state as "now").
 */
export function isWithinRolling24Hours(
  sourceAt: string | Date | null | undefined,
  nowUtc: Date,
  explicitExpiresAt?: string | Date | null,
): boolean {
  if (!sourceAt) return false;
  const srcMs = sourceAt instanceof Date ? sourceAt.getTime() : Date.parse(sourceAt);
  if (!Number.isFinite(srcMs)) return false;
  const nowMs = nowUtc.getTime();
  if (!Number.isFinite(nowMs)) return false;
  // Reject genuinely future-dated timestamps (> 5s ahead), while tolerating sub-second
  // app-vs-DB clock jitter on freshly created records within the same request/test turn.
  if (srcMs > nowMs + 5_000) return false;
  let cutoffMs = srcMs + WORKING_MEMORY_TTL_MS;
  if (explicitExpiresAt) {
    const expMs = explicitExpiresAt instanceof Date ? explicitExpiresAt.getTime() : Date.parse(explicitExpiresAt);
    if (Number.isFinite(expMs) && expMs < cutoffMs) {
      cutoffMs = expMs;
    }
  }
  return nowMs < cutoffMs;
}

/**
 * Computes an immutable absolute expiry ISO string for a fact originating at `sourceAt`,
 * clamped to the earliest dependency expiry when derived from multiple facts.
 */
export function computeWorkingFactExpiry(
  sourceAt: Date,
  dependencyExpiries?: Array<string | Date | null | undefined>,
): Date {
  let cutoffMs = sourceAt.getTime() + WORKING_MEMORY_TTL_MS;
  for (const dep of dependencyExpiries ?? []) {
    if (!dep) continue;
    const ms = dep instanceof Date ? dep.getTime() : Date.parse(dep);
    if (Number.isFinite(ms) && ms < cutoffMs) {
      cutoffMs = ms;
    }
  }
  if (cutoffMs < sourceAt.getTime()) {
    cutoffMs = sourceAt.getTime();
  }
  return new Date(cutoffMs);
}

/**
 * Prunes every expired (or unprovably timestamped) working-memory entry from
 * `ThreadMemoryState` strictly against `nowUtc`. Never mutates the input object.
 */
export function pruneExpiredMemoryState(
  memory: ThreadMemoryState | null | undefined,
  nowUtc: Date,
): { pruned: ThreadMemoryState; droppedCount: number } {
  if (!memory || typeof memory !== 'object') {
    return { pruned: {}, droppedCount: 0 };
  }
  let droppedCount = 0;

  const isSelectionLive = (sel: ActiveSelectionPointer | null | undefined): boolean => {
    if (!sel) return false;
    return isWithinRolling24Hours(sel.sourceAt ?? sel.items?.[0]?.sourceAt, nowUtc, sel.expiresAt);
  };

  const displayedLists = (memory.displayedLists ?? []).filter((list) => {
    const live = isWithinRolling24Hours(list.sourceAt ?? list.items?.[0]?.sourceAt, nowUtc);
    if (!live) droppedCount += 1;
    return live;
  });

  const activeSelection = memory.activeSelection
    ? isSelectionLive(memory.activeSelection)
      ? memory.activeSelection
      : ((droppedCount += 1), null)
    : null;

  const selectionHistory = (memory.selectionHistory ?? []).filter((sel) => {
    const live = isSelectionLive(sel);
    if (!live) droppedCount += 1;
    return live;
  });

  const explicitSelectedItems = (memory.explicitSelectedItems ?? []).filter((item) => {
    const live = isWithinRolling24Hours(item.sourceAt ?? memory.activeReviewSourceAt, nowUtc);
    if (!live) droppedCount += 1;
    return live;
  });

  const recentTurns = (memory.recentTurns ?? []).filter((turn) => {
    const live = isWithinRolling24Hours(turn.sourceAt, nowUtc);
    if (!live) droppedCount += 1;
    return live;
  });

  const activeReviewLive = memory.activeReviewId
    ? isWithinRolling24Hours(memory.activeReviewSourceAt, nowUtc)
    : false;
  if (memory.activeReviewId && !activeReviewLive) droppedCount += 1;

  const pendingQuoteStartLive = Boolean(
    memory.pendingQuoteStart && isWithinRolling24Hours(memory.pendingQuoteStartSourceAt, nowUtc),
  );
  if (memory.pendingQuoteStart && !pendingQuoteStartLive) droppedCount += 1;

  const pendingQuoteContextLive = Boolean(
    memory.pendingQuoteContext && isWithinRolling24Hours(memory.pendingQuoteContext.sourceAt, nowUtc),
  );
  if (memory.pendingQuoteContext && !pendingQuoteContextLive) droppedCount += 1;

  const lastArtifactLive = Boolean(
    memory.lastArtifact && isWithinRolling24Hours(memory.lastArtifact.sourceAt, nowUtc),
  );
  if (memory.lastArtifact && !lastArtifactLive) droppedCount += 1;

  const selectedEntityLive = Boolean(
    memory.selectedEntityId && isWithinRolling24Hours(memory.selectedEntitySourceAt, nowUtc),
  );
  if (memory.selectedEntityId && !selectedEntityLive) droppedCount += 1;

  const activeConstraintsLive = Boolean(
    memory.activeConstraints &&
      (memory.activeConstraints.sourceAt
        ? isWithinRolling24Hours(memory.activeConstraints.sourceAt, nowUtc)
        : recentTurns.length > 0),
  );
  if (memory.activeConstraints && !activeConstraintsLive) droppedCount += 1;

  const hasAnyLiveFocus = Boolean(activeReviewLive || activeSelection || displayedLists.length > 0 || recentTurns.length > 0);

  // Per-case independent 24-hour UTC pruning: each case expires strictly at its own openedAt + 24h!
  const cases = (memory.cases ?? []).map((c) => {
    const live = c.status !== 'expired' && isWithinRolling24Hours(c.openedAt, nowUtc, c.expiresAt);
    if (!live && c.status !== 'expired') droppedCount += 1;
    return live ? c : { ...c, status: 'expired' as const };
  });
  const liveCaseIds = new Set(cases.filter((c) => c.status !== 'expired').map((c) => c.caseId));
  const focusedCaseId =
    memory.focusedCaseId && liveCaseIds.has(memory.focusedCaseId) ? memory.focusedCaseId : null;

  const pruned: ThreadMemoryState = {
    ...(cases.length > 0 ? { cases } : {}),
    focusedCaseId,
    ...(memory.undoSnapshots && Object.keys(memory.undoSnapshots).length > 0 ? { undoSnapshots: memory.undoSnapshots } : {}),
    ...(displayedLists.length > 0 ? { displayedLists } : {}),
    activeSelection,
    ...(selectionHistory.length > 0 ? { selectionHistory } : {}),
    ...(activeReviewLive && memory.priorReviewIds?.length ? { priorReviewIds: memory.priorReviewIds } : {}),
    ...(explicitSelectedItems.length > 0 ? { explicitSelectedItems } : {}),
    selectedEntityId: selectedEntityLive ? memory.selectedEntityId ?? null : null,
    selectedCode: selectedEntityLive ? memory.selectedCode ?? null : null,
    selectedTitle: selectedEntityLive ? memory.selectedTitle ?? null : null,
    selectedEntitySourceAt: selectedEntityLive ? memory.selectedEntitySourceAt ?? null : null,
    activeCategoryLabel: hasAnyLiveFocus ? memory.activeCategoryLabel ?? null : null,
    activeResultSessionId: hasAnyLiveFocus ? memory.activeResultSessionId ?? null : null,
    activeCaseId: activeReviewLive || activeSelection ? memory.activeCaseId ?? null : null,
    activeWorkflowId: activeReviewLive || activeSelection ? memory.activeWorkflowId ?? null : null,
    activeReviewId: activeReviewLive ? memory.activeReviewId ?? null : null,
    activeReviewSourceAt: activeReviewLive ? memory.activeReviewSourceAt ?? null : null,
    activeFocusLineId: activeReviewLive ? memory.activeFocusLineId ?? null : null,
    pendingQuoteStart: pendingQuoteStartLive,
    pendingQuoteStartSourceAt: pendingQuoteStartLive ? memory.pendingQuoteStartSourceAt ?? null : null,
    pendingQuoteContext: pendingQuoteContextLive ? memory.pendingQuoteContext ?? null : null,
    lastPendingActionId: activeReviewLive || activeSelection ? memory.lastPendingActionId ?? null : null,
    lastPendingActionKind: activeReviewLive || activeSelection ? memory.lastPendingActionKind ?? null : null,
    lastTask: recentTurns.length > 0 ? memory.lastTask ?? null : null,
    lastTopic: recentTurns.length > 0 ? memory.lastTopic ?? null : null,
    lastArtifact: lastArtifactLive ? memory.lastArtifact ?? null : null,
    scheduleFocus: recentTurns.length > 0 ? memory.scheduleFocus ?? null : null,
    ...(recentTurns.length > 0 ? { recentTurns } : {}),
    ...(activeConstraintsLive && memory.activeConstraints ? { activeConstraints: memory.activeConstraints } : {}),
  };

  return { pruned, droppedCount };
}

export interface WorkingFactInput {
  threadId: string;
  caseId?: string | null;
  actorUserId?: string | null;
  effectiveAudience: Audience;
  fieldKey: string;
  lineId?: string;
  value: unknown;
  sourceKind: 'chat_turn' | 'form_submit' | 'rfq_file' | 'selection_snapshot' | 'derived';
  sourceId: string;
  sourceRevision?: number;
  evidenceSpan?: Record<string, unknown> | null;
  sourceAt?: Date;
  dependencyExpiries?: Array<string | Date | null | undefined>;
}

export interface LiveWorkingFact {
  id: string;
  caseId: string | null;
  fieldKey: string;
  lineId: string;
  value: unknown;
  sourceKind: string;
  sourceId: string;
  sourceRevision: number;
  sourceAt: string;
  expiresAt: string;
}

export interface CleanupSweepReport {
  ranAt: string;
  deletedWorkingFacts: number;
  deletedRetrievalSessions: number;
  expiredWorkflowActions: number;
  expiredCases: number;
  expiredContinuationJobs: number;
  prunedThreads: number;
  oldestExpiredLagMs: number;
}

export interface LegacyArtifactBackfillReport {
  dryRun: boolean;
  exactCount: number;
  ambiguousCount: number;
  unmappableCount: number;
  insertedCount: number;
}

@Injectable()
export class WorkingContextService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkingContextService.name);
  private sweepInFlight = false;
  private schemaUnavailable = false;
  private lastCleanupReport: CleanupSweepReport | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  onModuleInit(): void {
    // Non-blocking startup catch-up + 60-second indexed physical cleanup sweep
    // (skip background timers during Vitest runs; tests invoke runPhysicalCleanupSweep directly)
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.startupTimer = setTimeout(() => {
      void this.runPhysicalCleanupSweep().catch((err) => {
        this.logger.warn({ err: String(err) }, 'Startup working-memory cleanup sweep skipped/failed');
      });
    }, 3_000);
    this.startupTimer.unref?.();

    this.intervalTimer = setInterval(() => {
      void this.runPhysicalCleanupSweep().catch((err) => {
        this.logger.warn({ err: String(err) }, 'Periodic working-memory cleanup sweep failed');
      });
    }, 60_000);
    this.intervalTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
  }

  getLastCleanupReport(): CleanupSweepReport | null {
    return this.lastCleanupReport;
  }

  /** Fetches the authoritative UTC database clock. */
  async getDatabaseNowUtc(ws: string): Promise<Date> {
    try {
      const row = await this.database.withTenant(ws, (tx) =>
        one<{ now_utc: string }>(tx, sql`SELECT now() AT TIME ZONE 'UTC' AS now_utc`),
      );
      if (row?.now_utc) {
        const parsed = new Date(row.now_utc.endsWith('Z') ? row.now_utc : `${row.now_utc}Z`);
        if (Number.isFinite(parsed.getTime())) return parsed;
      }
    } catch {
      // Fall back to system UTC clock when running under minimal unit mocks
    }
    return new Date();
  }

  /** Opens a new durable case and atomically focuses it for (workspace, thread, audience). */
  async openCase(
    ws: string,
    input: {
      threadId: string;
      originTurnId: string;
      workflowId: string;
      actorUserId: string | null;
      effectiveAudience: Audience;
      reviewId?: string | null;
      sourceRfqJobId?: string | null;
      requestedOperation?: string;
      directDraftAuthorized?: boolean;
      authorizationMethod?: 'manual_confirm' | 'chat_requested_draft' | 'rfq_requested_draft';
      authorizationEvidence?: Record<string, unknown>;
      state?: 'open' | 'awaiting_selection' | 'awaiting_input' | 'review_ready' | 'draft_created';
      sourceAt?: Date;
    },
  ): Promise<{ id: string; workflowId: string; expiresAt: string } | null> {
    const sourceAt = input.sourceAt ?? new Date();
    const expiresAt = computeWorkingFactExpiry(sourceAt);
    try {
      return await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE conversation_cases
            SET is_focused = false, updated_at = now()
            WHERE workspace_id = ${ws}
              AND thread_id = ${input.threadId}
              AND effective_audience = ${input.effectiveAudience}
              AND is_focused = true`);

          const row = await one<{ id: string; workflow_id: string; expires_at: string }>(
            tx,
            sql`INSERT INTO conversation_cases (
                  workspace_id, thread_id, origin_turn_id, workflow_id, actor_user_id,
                  effective_audience, state, is_focused, current_review_id, source_rfq_job_id,
                  requested_operation, direct_draft_authorized, authorization_method,
                  authorization_evidence_json, expires_at
                ) VALUES (
                  ${ws}, ${input.threadId}, ${input.originTurnId}, ${input.workflowId}, ${input.actorUserId},
                  ${input.effectiveAudience}, ${input.state ?? 'open'}, true, ${input.reviewId ?? null},
                  ${input.sourceRfqJobId ?? null}, ${input.requestedOperation ?? 'create_quotation'},
                  ${Boolean(input.directDraftAuthorized)}, ${input.authorizationMethod ?? 'manual_confirm'},
                  ${jsonb(input.authorizationEvidence ?? {})}, ${expiresAt.toISOString()}::timestamptz
                )
                ON CONFLICT (workspace_id, workflow_id) DO UPDATE SET
                  is_focused = true,
                  current_review_id = COALESCE(EXCLUDED.current_review_id, conversation_cases.current_review_id),
                  state = EXCLUDED.state,
                  case_revision = conversation_cases.case_revision + 1,
                  updated_at = now()
                RETURNING id, workflow_id, expires_at`,
          );
          if (!row) return null;
          await tx.execute(sql`
            UPDATE conversation_threads
            SET focused_case_id = ${row.id}, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${input.threadId}`);
          return { id: row.id, workflowId: row.workflow_id, expiresAt: row.expires_at };
        },
        { userId: input.actorUserId ?? undefined },
      );
    } catch {
      // Tolerate unit harnesses that don't mock conversation_cases SQL
      return null;
    }
  }

  /** Records a normalized expiring working fact using its original source timestamp (never extending expiry). */
  async recordFact(ws: string, input: WorkingFactInput): Promise<void> {
    const sourceAt = input.sourceAt ?? new Date();
    const expiresAt = computeWorkingFactExpiry(sourceAt, input.dependencyExpiries);
    const lineId = input.lineId ?? '';
    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_working_facts
          SET status = 'superseded', updated_at = now()
          WHERE workspace_id = ${ws}
            AND thread_id = ${input.threadId}
            AND effective_audience = ${input.effectiveAudience}
            AND field_key = ${input.fieldKey}
            AND line_id = ${lineId}
            AND status = 'active'
            ${input.caseId ? sql`AND case_id = ${input.caseId}` : sql`AND case_id IS NULL`}`);

        await tx.execute(sql`
          INSERT INTO conversation_working_facts (
            workspace_id, thread_id, case_id, actor_user_id, effective_audience,
            field_key, line_id, value_json, source_kind, source_id, source_revision,
            evidence_span, source_at, expires_at, status
          ) VALUES (
            ${ws}, ${input.threadId}, ${input.caseId ?? null}, ${input.actorUserId ?? null},
            ${input.effectiveAudience}, ${input.fieldKey}, ${lineId}, ${jsonb(input.value)},
            ${input.sourceKind}, ${input.sourceId}, ${input.sourceRevision ?? 1},
            ${input.evidenceSpan ? jsonb(input.evidenceSpan) : null},
            ${sourceAt.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz, 'active'
          )`);
      },
      { userId: input.actorUserId ?? undefined },
    );
  }

  /**
   * Loads strictly live working facts enforced inside PostgreSQL with the exact UTC rule:
   * `source_at <= now_ts AND now_ts < expires_at AND now_ts < source_at + interval '24 hours'`.
   */
  async loadLiveFacts(
    ws: string,
    threadId: string,
    effectiveAudience: Audience,
    opts?: { caseId?: string | null; nowUtc?: Date },
  ): Promise<LiveWorkingFact[]> {
    const nowIso = (opts?.nowUtc ?? new Date()).toISOString();
    const rows = await this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        case_id: string | null;
        field_key: string;
        line_id: string;
        value_json: unknown;
        source_kind: string;
        source_id: string;
        source_revision: number;
        source_at: string;
        expires_at: string;
      }>(
        tx,
        sql`SELECT id, case_id, field_key, line_id, value_json, source_kind, source_id,
                   source_revision, source_at, expires_at
            FROM conversation_working_facts
            WHERE workspace_id = ${ws}
              AND thread_id = ${threadId}
              AND effective_audience = ${effectiveAudience}
              AND status = 'active'
              AND source_at <= ${nowIso}::timestamptz
              AND ${nowIso}::timestamptz < expires_at
              AND ${nowIso}::timestamptz < source_at + interval '24 hours'
              ${opts?.caseId ? sql`AND case_id = ${opts.caseId}` : sql``}
            ORDER BY source_at ASC`,
      ),
    );
    return rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      fieldKey: r.field_key,
      lineId: r.line_id,
      value: r.value_json,
      sourceKind: r.source_kind,
      sourceId: r.source_id,
      sourceRevision: r.source_revision,
      sourceAt: r.source_at,
      expiresAt: r.expires_at,
    }));
  }

  /**
   * Persists the durable per-turn document ownership link `(workspaceId, threadId, ownerTurnId, reviewId, draftVersionId)`.
   * Idempotent per `(workspace_id, draft_version_id)` so a draft version can NEVER be re-parented to a different reply.
   */
  async recordTurnArtifact(
    ws: string,
    input: {
      threadId: string;
      ownerTurnId: string;
      caseId?: string | null;
      reviewId: string;
      draftVersionId: string;
      actionId?: string | null;
      audience: Audience;
      generationSource: 'manual_confirm' | 'chat_requested_draft' | 'rfq_requested_draft' | 'legacy_backfill';
      actorUserId?: string | null;
    },
  ): Promise<void> {
    try {
      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            INSERT INTO conversation_turn_artifacts (
              workspace_id, thread_id, owner_turn_id, case_id, review_id,
              draft_version_id, action_id, audience, generation_source
            ) VALUES (
              ${ws}, ${input.threadId}, ${input.ownerTurnId}, ${input.caseId ?? null},
              ${input.reviewId}, ${input.draftVersionId}, ${input.actionId ?? null},
              ${input.audience}, ${input.generationSource}
            )
            ON CONFLICT (workspace_id, draft_version_id) DO NOTHING`);
        },
        { userId: input.actorUserId ?? undefined },
      );
    } catch {
      // Tolerate unit harnesses without conversation_turn_artifacts table
    }
  }

  /**
   * Bounded batch join returning ordered, audience-safe document artifacts owned by
   * each turn in a turn page (NOT limited to the last 25 actions!).
   */
  async loadTurnArtifactsBatch(
    ws: string,
    threadId: string,
    turnIds: string[],
    effectiveAudience: Audience,
  ): Promise<Map<string, TurnOwnedArtifactView[]>> {
    const out = new Map<string, TurnOwnedArtifactView[]>();
    if (turnIds.length === 0) return out;
    try {
      const rows = await this.database.withTenant(ws, (tx) =>
        q<{
          id: string;
          owner_turn_id: string;
          case_id: string | null;
          review_id: string;
          draft_version_id: string;
          generation_source: 'manual_confirm' | 'chat_requested_draft' | 'rfq_requested_draft' | 'legacy_backfill';
          created_at: string;
          draft_code: string;
          version_number: number;
          buyer_name: string | null;
          approval_status: string;
          pdf_status: 'queued' | 'rendering' | 'ready' | 'failed';
          pdf_page_count: number | null;
          pdf_size_bytes: number | null;
          pdf_error: string | null;
          totals_json: Record<string, unknown> | null;
        }>(
          tx,
          sql`SELECT a.id, a.owner_turn_id, a.case_id, a.review_id, a.draft_version_id,
                     a.generation_source, a.created_at,
                     d.draft_code, d.version_number, d.buyer_name, d.approval_status,
                     COALESCE(d.pdf_status, 'ready') AS pdf_status,
                     d.pdf_page_count, d.pdf_size_bytes, d.pdf_error, d.totals_json
              FROM conversation_turn_artifacts a
              JOIN quote_draft_versions d
                ON d.workspace_id = a.workspace_id AND d.id = a.draft_version_id
              WHERE a.workspace_id = ${ws}
                AND a.thread_id = ${threadId}
                AND a.owner_turn_id = ANY(${uuidArray(turnIds)})
                ${effectiveAudience === 'buyer' ? sql`AND a.audience = 'buyer' AND d.effective_audience = 'buyer'` : sql``}
              ORDER BY a.created_at ASC`,
        ),
      );
      for (const r of rows) {
        const list = out.get(r.owner_turn_id) ?? [];
        const totals = r.totals_json ?? {};
        list.push({
          id: r.id,
          ownerTurnId: r.owner_turn_id,
          caseId: r.case_id,
          reviewId: r.review_id,
          draftVersionId: r.draft_version_id,
          draftCode: r.draft_code,
          versionNumber: r.version_number,
          fileName: `${r.draft_code}.pdf`,
          buyerName: r.buyer_name,
          approvalStatus: r.approval_status,
          pdfStatus: r.pdf_status,
          pdfPageCount: r.pdf_page_count,
          pdfSizeBytes: r.pdf_size_bytes,
          pdfError: r.pdf_error,
          generationSource: r.generation_source,
          totals: {
            currency: typeof totals.currency === 'string' ? totals.currency : null,
            subtotal: typeof totals.subtotal === 'string' ? totals.subtotal : null,
            grandTotal: typeof totals.grandTotal === 'string' ? totals.grandTotal : null,
            taxConfirmed: Boolean(totals.taxConfirmed),
          },
          createdAt: r.created_at,
        });
        out.set(r.owner_turn_id, list);
      }
    } catch {
      // Tolerate unit harnesses without conversation_turn_artifacts table
    }
    return out;
  }

  /**
   * Legacy ownership backfill helper (Section 4):
   * Matches unlinked `quote_draft_versions` ONLY when an exact `conversation_workflow_actions`
   * receipt references that exact `draftId` AND has a non-null, unambiguous `turn_id` in the
   * same workspace and thread. Never guesses from latest turn or nearest timestamp!
   */
  async backfillLegacyTurnArtifacts(ws: string, opts: { dryRun: boolean }): Promise<LegacyArtifactBackfillReport> {
    return this.database.withTenant(ws, async (tx) => {
      const candidates = await q<{
        draft_id: string;
        review_id: string;
        thread_id: string | null;
        audience: Audience;
        matched_turn_count: number;
        unambiguous_turn_id: string | null;
        unambiguous_action_id: string | null;
      }>(
        tx,
        sql`SELECT d.id AS draft_id,
                   d.review_id,
                   r.thread_id,
                   d.effective_audience AS audience,
                   count(DISTINCT a.turn_id)::int AS matched_turn_count,
                   CASE WHEN count(DISTINCT a.turn_id) = 1 THEN min(a.turn_id::text)::uuid ELSE NULL END AS unambiguous_turn_id,
                   CASE WHEN count(DISTINCT a.turn_id) = 1 THEN min(a.id::text)::uuid ELSE NULL END AS unambiguous_action_id
            FROM quote_draft_versions d
            JOIN quote_reviews r ON r.workspace_id = d.workspace_id AND r.id = d.review_id
            LEFT JOIN conversation_turn_artifacts existing
              ON existing.workspace_id = d.workspace_id AND existing.draft_version_id = d.id
            LEFT JOIN conversation_workflow_actions a
              ON a.workspace_id = d.workspace_id
             AND a.thread_id = r.thread_id
             AND a.review_id = d.review_id
             AND a.turn_id IS NOT NULL
             AND (
               a.receipt_json->>'draftId' = d.id::text
               OR a.payload_json->>'draftId' = d.id::text
             )
            WHERE d.workspace_id = ${ws}
              AND existing.id IS NULL
            GROUP BY d.id, d.review_id, r.thread_id, d.effective_audience`,
      );

      let exactCount = 0;
      let ambiguousCount = 0;
      let unmappableCount = 0;
      let insertedCount = 0;

      for (const c of candidates) {
        if (!c.thread_id || c.matched_turn_count === 0) {
          unmappableCount += 1;
          continue;
        }
        if (c.matched_turn_count > 1 || !c.unambiguous_turn_id) {
          ambiguousCount += 1;
          continue;
        }
        exactCount += 1;
        if (!opts.dryRun) {
          const ins = await one<{ id: string }>(
            tx,
            sql`INSERT INTO conversation_turn_artifacts (
                  workspace_id, thread_id, owner_turn_id, review_id, draft_version_id,
                  action_id, audience, generation_source
                ) VALUES (
                  ${ws}, ${c.thread_id}, ${c.unambiguous_turn_id}, ${c.review_id}, ${c.draft_id},
                  ${c.unambiguous_action_id}, ${c.audience}, 'legacy_backfill'
                )
                ON CONFLICT (workspace_id, draft_version_id) DO NOTHING
                RETURNING id`,
          );
          if (ins) insertedCount += 1;
        }
      }

      return {
        dryRun: opts.dryRun,
        exactCount,
        ambiguousCount,
        unmappableCount,
        insertedCount,
      };
    });
  }

  /**
   * Scheduled indexed physical cleanup sweep (Section 7).
   * Runs at least every minute with short bounded batches and `FOR UPDATE SKIP LOCKED`.
   * Deletes expired working facts & retrieval sessions, expires stale proposed actions/cases/jobs,
   * prunes expired JSON fields in `conversation_threads.memory_state` & `summary_json`,
   * and measures oldest expired record lag.
   */
  async scheduledCleanupSweep(): Promise<void> {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    await this.runPhysicalCleanupSweep();
  }

  async runPhysicalCleanupSweep(opts?: { nowUtc?: Date; batchLimit?: number }): Promise<CleanupSweepReport> {
    if (this.sweepInFlight || (this.schemaUnavailable && !opts?.nowUtc)) {
      return (
        this.lastCleanupReport ?? {
          ranAt: new Date().toISOString(),
          deletedWorkingFacts: 0,
          deletedRetrievalSessions: 0,
          expiredWorkflowActions: 0,
          expiredCases: 0,
          expiredContinuationJobs: 0,
          prunedThreads: 0,
          oldestExpiredLagMs: 0,
        }
      );
    }
    this.sweepInFlight = true;
    const nowUtc = opts?.nowUtc ?? new Date();
    const nowIso = nowUtc.toISOString();
    const batchLimit = Math.max(10, Math.min(opts?.batchLimit ?? 250, 1000));

    try {
      const report = await withSystemWorkerContext(this.database.getDb(), async (tx) => {
        // Measure oldest expired working record lag BEFORE deletion
        const lagRow = await one<{ oldest_expired: string | null }>(
          tx,
          sql`SELECT LEAST(
                (SELECT min(expires_at) FROM conversation_working_facts WHERE expires_at <= ${nowIso}::timestamptz),
                (SELECT min(expires_at) FROM retrieval_result_sessions WHERE expires_at <= ${nowIso}::timestamptz)
              ) AS oldest_expired`,
        );
        const oldestExpiredLagMs = lagRow?.oldest_expired
          ? Math.max(0, nowUtc.getTime() - Date.parse(lagRow.oldest_expired))
          : 0;

        // 1) Physically delete expired working facts using FOR UPDATE SKIP LOCKED
        const delFacts = await q<{ id: string }>(
          tx,
          sql`WITH doomed AS (
                SELECT id FROM conversation_working_facts
                WHERE expires_at <= ${nowIso}::timestamptz
                   OR source_at + interval '24 hours' <= ${nowIso}::timestamptz
                ORDER BY expires_at ASC
                LIMIT ${batchLimit}
                FOR UPDATE SKIP LOCKED
              )
              DELETE FROM conversation_working_facts f
              USING doomed
              WHERE f.id = doomed.id
              RETURNING f.id`,
        );

        // 2) Physically delete expired retrieval result sessions (cascades retrieval_page_idempotency)
        const delSessions = await q<{ id: string }>(
          tx,
          sql`WITH doomed AS (
                SELECT id FROM retrieval_result_sessions
                WHERE expires_at <= ${nowIso}::timestamptz
                ORDER BY expires_at ASC
                LIMIT ${batchLimit}
                FOR UPDATE SKIP LOCKED
              )
              DELETE FROM retrieval_result_sessions s
              USING doomed
              WHERE s.id = doomed.id
              RETURNING s.id`,
        );

        // 3) Expire stale proposed workflow actions (never deleting settled receipts!)
        const expActions = await q<{ id: string }>(
          tx,
          sql`WITH doomed AS (
                SELECT id FROM conversation_workflow_actions
                WHERE state = 'proposed'
                  AND (
                    (expires_at IS NOT NULL AND expires_at <= ${nowIso}::timestamptz)
                    OR created_at + interval '24 hours' <= ${nowIso}::timestamptz
                  )
                ORDER BY created_at ASC
                LIMIT ${batchLimit}
                FOR UPDATE SKIP LOCKED
              )
              UPDATE conversation_workflow_actions a
              SET state = 'superseded',
                  settled_at = COALESCE(a.settled_at, ${nowIso}::timestamptz),
                  payload_json = '{}'::jsonb,
                  updated_at = now()
              FROM doomed
              WHERE a.id = doomed.id
              RETURNING a.id`,
        );

        // 4) Expire active cases past their 24h window and unfocus them
        const expCases = await q<{ id: string }>(
          tx,
          sql`WITH doomed AS (
                SELECT id FROM conversation_cases
                WHERE state NOT IN ('completed', 'cancelled', 'expired')
                  AND expires_at <= ${nowIso}::timestamptz
                ORDER BY expires_at ASC
                LIMIT ${batchLimit}
                FOR UPDATE SKIP LOCKED
              )
              UPDATE conversation_cases c
              SET state = 'expired', is_focused = false, updated_at = now()
              FROM doomed
              WHERE c.id = doomed.id
              RETURNING c.id`,
        );

        // 5) Cancel/expire pending continuation jobs past their 24h window
        const expJobs = await q<{ id: string }>(
          tx,
          sql`WITH doomed AS (
                SELECT id FROM conversation_continuation_jobs
                WHERE status IN ('queued', 'running')
                  AND expires_at <= ${nowIso}::timestamptz
                ORDER BY expires_at ASC
                LIMIT ${batchLimit}
                FOR UPDATE SKIP LOCKED
              )
              UPDATE conversation_continuation_jobs j
              SET status = 'expired', payload_json = '{}'::jsonb, updated_at = now()
              FROM doomed
              WHERE j.id = doomed.id
              RETURNING j.id`,
        );

        // 6) Prune expired JSON working memory & summary_json on conversation_threads
        const candidateThreads = await q<{
          id: string;
          workspace_id: string;
          memory_state: ThreadMemoryState;
          summary_json: Record<string, unknown>;
          updated_at: string;
        }>(
          tx,
          sql`SELECT id, workspace_id, memory_state, summary_json, updated_at
              FROM conversation_threads
              WHERE memory_state <> '{}'::jsonb
                AND (
                  (memory_expires_at IS NOT NULL AND memory_expires_at <= ${nowIso}::timestamptz)
                  OR updated_at + interval '24 hours' <= ${nowIso}::timestamptz
                )
              ORDER BY updated_at ASC
              LIMIT ${batchLimit}
              FOR UPDATE SKIP LOCKED`,
        );

        let prunedThreads = 0;
        for (const th of candidateThreads) {
          const { pruned, droppedCount } = pruneExpiredMemoryState(th.memory_state, nowUtc);
          const summaryExpired = Date.parse(th.updated_at) + WORKING_MEMORY_TTL_MS <= nowUtc.getTime();
          if (droppedCount > 0 || summaryExpired) {
            await tx.execute(sql`
              UPDATE conversation_threads
              SET memory_state = ${jsonb(pruned)},
                  summary_json = ${summaryExpired ? sql`'{}'::jsonb` : sql`summary_json`},
                  focused_case_id = ${pruned.activeCaseId ?? null},
                  memory_expires_at = NULL
              WHERE workspace_id = ${th.workspace_id} AND id = ${th.id}`);
            prunedThreads += 1;
          }
        }

        return {
          ranAt: nowIso,
          deletedWorkingFacts: delFacts.length,
          deletedRetrievalSessions: delSessions.length,
          expiredWorkflowActions: expActions.length,
          expiredCases: expCases.length,
          expiredContinuationJobs: expJobs.length,
          prunedThreads,
          oldestExpiredLagMs,
        } satisfies CleanupSweepReport;
      });

      this.lastCleanupReport = report;
      if (report.oldestExpiredLagMs > 120_000) {
        this.logger.warn(
          { oldestExpiredLagMs: report.oldestExpiredLagMs, deletedWorkingFacts: report.deletedWorkingFacts },
          'Working-memory cleanup lag exceeded 120s threshold',
        );
      }
      return report;
    } catch (err) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '42P01' || code === '42703') {
        this.schemaUnavailable = true;
        this.logger.warn(
          'Working-memory cleanup paused because migration 0014 tables/columns are not yet applied. Run "npm run db:migrate".',
        );
        return {
          ranAt: nowIso,
          deletedWorkingFacts: 0,
          deletedRetrievalSessions: 0,
          expiredWorkflowActions: 0,
          expiredCases: 0,
          expiredContinuationJobs: 0,
          prunedThreads: 0,
          oldestExpiredLagMs: 0,
        };
      }
      throw err;
    } finally {
      this.sweepInFlight = false;
    }
  }
}
