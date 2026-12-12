/**
 * Durable workspace conversation orchestration service.
 *
 * Manages:
 *  - Thread lifecycle and persisted follow-up memory (`conversation_threads`)
 *  - Idempotent turn submission (`requestId` + `request_hash` conflict rejection)
 *  - Pre-dispatch requirement slot persistence (`conversation_turn_requirements`)
 *  - Resumable, ordered event log (`conversation_turn_events`) for SSE & polling
 *  - Isolated per-requirement execution, cancellation, and partial-failure retry
 *  - Redacted telemetry persistence (`retrieval_traces`)
 *  - Internal-to-buyer draft reconstruction from buyer-visible evidence only
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, redact, textArray, uuidArray } from '../../knowledge/knowledge.db.js';
import { KnowledgeRetrievalService } from '../../knowledge/services/knowledge-retrieval.service.js';
import { RfqService } from '../../rfq/services/rfq.service.js';
import type {
  Audience,
  BranchOutcome,
  Claim,
  ConversationChannel,
  DisplayedItemMemory,
  SuggestedAction,
  ThreadMemoryState,
  TrustedScope,
  TurnGap,
  TurnInput,
  TurnResult,
} from '../dto/conversation.contracts.js';
import { AnswerRendererService } from './answer-renderer.service.js';
import { ClaimVerifierService, type RequirementExecutionResult } from './claim-verifier.service.js';
import { RequestParserService } from './request-parser.service.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export interface PersistedTurnView {
  id: string;
  threadId: string;
  parentTurnId: string | null;
  turnOrdinal: number;
  requestId: string;
  channel: ConversationChannel;
  requestedAudience: Audience;
  effectiveAudience: Audience;
  messageText: string;
  attachmentIds: string[];
  status: string;
  revision: number;
  answerText: string | null;
  answerLanguage: string;
  displayedEntityIds: string[];
  result: TurnResult | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RequestParserService) private readonly parser: RequestParserService,
    @Inject(ClaimVerifierService) private readonly verifier: ClaimVerifierService,
    @Inject(AnswerRendererService) private readonly renderer: AnswerRendererService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(RfqService) private readonly rfq: RfqService,
  ) {}

  /* ------------------------------------------------------ Threads ------- */

  async listThreads(ws: string, limit = 40) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        title: string;
        channel: ConversationChannel;
        default_audience: Audience;
        active_revision: number;
        created_at: string;
        updated_at: string;
        turn_count: number;
      }>(
        tx,
        sql`SELECT t.id, t.title, t.channel, t.default_audience, t.active_revision, t.created_at, t.updated_at,
                   (SELECT count(*)::int FROM conversation_turns ct WHERE ct.workspace_id = t.workspace_id AND ct.thread_id = t.id) AS turn_count
            FROM conversation_threads t
            WHERE t.workspace_id = ${ws} AND t.archived_at IS NULL
            ORDER BY t.updated_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  async createThread(
    ws: string,
    userId: string | null,
    input: {
      title?: string;
      defaultAudience?: Audience;
      channel?: ConversationChannel;
      externalAccountId?: string | null;
      externalThreadRef?: string | null;
    },
  ) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        if (input.externalAccountId && input.externalThreadRef) {
          const existing = await one<{ id: string; title: string; channel: ConversationChannel; default_audience: Audience; memory_state: ThreadMemoryState }>(
            tx,
            sql`SELECT id, title, channel, default_audience, memory_state
                FROM conversation_threads
                WHERE workspace_id = ${ws} AND channel = ${input.channel ?? 'workspace_chat'}
                  AND external_account_id = ${input.externalAccountId}
                  AND external_thread_ref = ${input.externalThreadRef}`,
          );
          if (existing) {
            return {
              id: existing.id,
              title: existing.title,
              channel: existing.channel,
              defaultAudience: existing.default_audience,
              memoryState: existing.memory_state,
            };
          }
        }
        const row = await one<{ id: string; title: string; channel: ConversationChannel; default_audience: Audience; created_at: string }>(
          tx,
          sql`INSERT INTO conversation_threads (workspace_id, created_by, title, channel, external_account_id, external_thread_ref, default_audience)
              VALUES (${ws}, ${userId}, ${(input.title?.trim() || 'New conversation').slice(0, 140)}, ${input.channel ?? 'workspace_chat'},
                      ${input.externalAccountId ?? null}, ${input.externalThreadRef ?? null}, ${input.defaultAudience ?? 'buyer'})
              RETURNING id, title, channel, default_audience, created_at`,
        );
        return {
          id: row!.id,
          title: row!.title,
          channel: row!.channel,
          defaultAudience: row!.default_audience,
          createdAt: row!.created_at,
          memoryState: {} as ThreadMemoryState,
        };
      },
      { userId: userId ?? undefined },
    );
  }

  async getThread(ws: string, threadId: string, effectiveAudience: Audience) {
    return this.database.withTenant(ws, async (tx) => {
      const thread = await one<{
        id: string;
        title: string;
        channel: ConversationChannel;
        default_audience: Audience;
        active_revision: number;
        memory_state: ThreadMemoryState;
        created_at: string;
        updated_at: string;
      }>(
        tx,
        sql`SELECT id, title, channel, default_audience, active_revision, memory_state, created_at, updated_at
            FROM conversation_threads
            WHERE workspace_id = ${ws} AND id = ${threadId} AND archived_at IS NULL`,
      );
      if (!thread) throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');

      const turns = await q<{
        id: string;
        thread_id: string;
        parent_turn_id: string | null;
        turn_ordinal: number;
        request_id: string;
        channel: ConversationChannel;
        requested_audience: Audience;
        effective_audience: Audience;
        message_text: string;
        attachment_ids: string[];
        status: string;
        revision: number;
        answer_text: string | null;
        answer_language: string;
        displayed_entity_ids: string[];
        result_payload: TurnResult | null;
        error_code: string | null;
        error_message: string | null;
        created_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT id, thread_id, parent_turn_id, turn_ordinal, request_id, channel, requested_audience, effective_audience,
                   message_text, attachment_ids, status, revision, answer_text, answer_language, displayed_entity_ids,
                   result_payload, error_code, error_message, created_at, completed_at
            FROM conversation_turns
            WHERE workspace_id = ${ws} AND thread_id = ${threadId}
              ${effectiveAudience === 'buyer' ? sql`AND effective_audience = 'buyer'` : sql``}
            ORDER BY turn_ordinal ASC`,
      );

      return {
        id: thread.id,
        title: thread.title,
        channel: thread.channel,
        defaultAudience: thread.default_audience,
        activeRevision: thread.active_revision,
        createdAt: thread.created_at,
        updatedAt: thread.updated_at,
        turns: turns.map((t) => this.toTurnView(t)),
      };
    });
  }

  /* -------------------------------------------- Durable Turn Execution -- */

  async submitTurn(
    scope: TrustedScope,
    input: TurnInput,
    options?: {
      externalEventId?: string | null;
      disableSemantic?: boolean;
      disableCapability?: boolean;
      simulateRequirementFailureIndex?: number;
    },
  ): Promise<PersistedTurnView> {
    const ws = scope.workspaceId;
    if (input.requestedAudience === 'internal' && !scope.capabilities.includes('knowledge.read_internal')) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'internal_projection_denied',
        'Your role does not permit viewing internal-only knowledge.',
      );
    }
    const effectiveAudience: Audience =
      input.requestedAudience === 'internal' && scope.capabilities.includes('knowledge.read_internal')
        ? 'internal'
        : 'buyer';
    const trustedScope: TrustedScope = { ...scope, effectiveAudience };

    // Atomic thread creation (if new) + idempotency check + turn row creation in one DB round-trip
    const init = await this.database.withTenant(
      ws,
      async (tx) => {
        let resolvedThreadId = input.threadId ?? null;
        let thread: { id: string; memory_state: ThreadMemoryState; title: string } | null = null;
        if (!resolvedThreadId) {
          const created = await one<{ id: string; title: string; memory_state: ThreadMemoryState }>(
            tx,
            sql`INSERT INTO conversation_threads (workspace_id, created_by, title, channel, default_audience)
                VALUES (${ws}, ${scope.actorId}, ${(input.message.trim() || 'New conversation').slice(0, 80)}, ${scope.channel}, ${effectiveAudience})
                RETURNING id, title, memory_state`,
          );
          resolvedThreadId = created!.id;
          thread = { id: created!.id, title: created!.title, memory_state: created!.memory_state ?? {} };
        } else {
          thread = await one<{ id: string; memory_state: ThreadMemoryState; title: string }>(
            tx,
            sql`SELECT id, memory_state, title FROM conversation_threads
                WHERE workspace_id = ${ws} AND id = ${resolvedThreadId} AND archived_at IS NULL FOR UPDATE`,
          );
        }
        if (!thread) throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');

        const requestHash = sha256(
          JSON.stringify([resolvedThreadId, input.message, input.attachmentIds, effectiveAudience, input.parentTurnId ?? null]),
        );

        const existing = await one<{
          id: string;
          thread_id: string;
          parent_turn_id: string | null;
          turn_ordinal: number;
          request_id: string;
          request_hash: string;
          channel: ConversationChannel;
          requested_audience: Audience;
          effective_audience: Audience;
          message_text: string;
          attachment_ids: string[];
          status: string;
          revision: number;
          answer_text: string | null;
          answer_language: string;
          displayed_entity_ids: string[];
          result_payload: TurnResult | null;
          error_code: string | null;
          error_message: string | null;
          created_at: string;
          completed_at: string | null;
        }>(
          tx,
          sql`SELECT id, thread_id, parent_turn_id, turn_ordinal, request_id, request_hash, channel, requested_audience,
                     effective_audience, message_text, attachment_ids, status, revision, answer_text, answer_language,
                     displayed_entity_ids, result_payload, error_code, error_message, created_at, completed_at
              FROM conversation_turns
              WHERE workspace_id = ${ws} AND thread_id = ${resolvedThreadId} AND request_id = ${input.requestId}`,
        );
        if (existing) {
          if (existing.request_hash !== requestHash) {
            throw apiError(
              HttpStatus.CONFLICT,
              'idempotency_key_reused',
              'This requestId was already used with a different message or scope.',
            );
          }
          return { replayed: true as const, turn: this.toTurnView(existing), memory: thread.memory_state, threadId: resolvedThreadId };
        }

        // Verify all attachmentIds belong to this workspace and are ready
        if (input.attachmentIds.length > 0) {
          const attRows = await q<{ id: string; status: string }>(
            tx,
            sql`SELECT id, status FROM conversation_attachments
                WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(input.attachmentIds)})`,
          );
          if (attRows.length !== input.attachmentIds.length) {
            throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'One or more attachment IDs do not exist in this workspace.');
          }
          const notReady = attRows.find((a) => a.status !== 'ready');
          if (notReady) {
            throw apiError(HttpStatus.CONFLICT, 'attachment_not_ready', `Attachment ${notReady.id} is ${notReady.status}, not ready.`);
          }
        }

        const ordRow = await one<{ next_ord: number }>(
          tx,
          sql`SELECT COALESCE(max(turn_ordinal), 0)::int + 1 AS next_ord
              FROM conversation_turns WHERE workspace_id = ${ws} AND thread_id = ${resolvedThreadId}`,
        );
        const turnId = randomUUID();
        const turnOrdinal = ordRow!.next_ord;

        await tx.execute(sql`
          INSERT INTO conversation_turns (
            id, workspace_id, thread_id, parent_turn_id, turn_ordinal, request_id, request_hash,
            actor_user_id, channel, external_event_id, requested_audience, effective_audience,
            message_text, attachment_ids, status, revision
          ) VALUES (
            ${turnId}, ${ws}, ${resolvedThreadId}, ${input.parentTurnId ?? null}, ${turnOrdinal},
            ${input.requestId}, ${requestHash}, ${scope.actorId}, ${scope.channel},
            ${options?.externalEventId ?? null}, ${input.requestedAudience}, ${effectiveAudience},
            ${input.message}, ${uuidArray(input.attachmentIds)}, 'running', 1
          )`);

        if (thread.title === 'New conversation' && turnOrdinal === 1) {
          await tx.execute(sql`
            UPDATE conversation_threads SET title = ${input.message.slice(0, 80)}, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${resolvedThreadId}`);
        } else if (input.threadId) {
          await tx.execute(sql`UPDATE conversation_threads SET updated_at = now() WHERE workspace_id = ${ws} AND id = ${resolvedThreadId}`);
        }

        return { replayed: false as const, threadId: resolvedThreadId, turnId, turnOrdinal, memory: thread.memory_state ?? {} };
      },
      { userId: scope.actorId ?? undefined },
    );

    if (init.replayed) return init.turn;

    return this.executeTurnPipeline(trustedScope, {
      threadId: init.threadId,
      turnId: init.turnId,
      requestId: input.requestId,
      message: input.message,
      attachmentIds: input.attachmentIds,
      revision: 1,
      memory: init.memory,
      options,
    });
  }

  private async executeTurnPipeline(
    scope: TrustedScope,
    ctx: {
      threadId: string;
      turnId: string;
      requestId: string;
      message: string;
      attachmentIds: string[];
      revision: number;
      memory: ThreadMemoryState;
      onlyRequirementIds?: Set<string>;
      existingResultsByReqId?: Map<string, RequirementExecutionResult>;
      options?: {
        disableSemantic?: boolean;
        disableCapability?: boolean;
        simulateRequirementFailureIndex?: number;
      };
    },
  ): Promise<PersistedTurnView> {
    const ws = scope.workspaceId;
    const startedAt = Date.now();
    let seq = ctx.revision === 1 ? 1 : await this.nextEventSeq(ws, ctx.turnId);
    const pendingEvents: Array<{ seq: number; eventType: string; label: string; payload: Record<string, unknown> }> = [];

    const emitEvent = async (eventType: string, label: string, payload: Record<string, unknown> = {}) => {
      const currentSeq = seq;
      seq += 1;
      pendingEvents.push({ seq: currentSeq, eventType, label, payload });
    };

    const flushPendingEvents = async (tx: Parameters<Parameters<DatabaseService['withTenant']>[1]>[0]) => {
      if (pendingEvents.length === 0) return;
      const batch = pendingEvents.splice(0, pendingEvents.length);
      for (const ev of batch) {
        await tx.execute(sql`
          INSERT INTO conversation_turn_events (workspace_id, turn_id, seq, event_type, label, payload)
          VALUES (${ws}, ${ctx.turnId}, ${ev.seq}, ${ev.eventType}, ${ev.label}, ${jsonb(ev.payload)})
          ON CONFLICT (workspace_id, turn_id, seq) DO NOTHING`);
      }
    };

    await emitEvent('progress', 'Understanding your request', { revision: ctx.revision });

    // 1) Parse into validated requirements
    const parsed = await this.parser.parseTurn(ctx.message, ctx.attachmentIds, ctx.memory);
    const requirements = parsed.requirements;

    // 2) Create one persisted result slot per requirement BEFORE dispatch (and flush initial progress event)
    await this.database.withTenant(ws, async (tx) => {
      await flushPendingEvents(tx);
      for (let idx = 0; idx < requirements.length; idx += 1) {
        const r = requirements[idx];
        await tx.execute(sql`
          INSERT INTO conversation_turn_requirements (
            workspace_id, turn_id, revision, requirement_id, ordinal, original_spans, intent, query_mode,
            requested_fields, entity_refs, hard_predicates, preferences, alternatives, exclusions, dependencies, status
          ) VALUES (
            ${ws}, ${ctx.turnId}, ${ctx.revision}, ${r.id}, ${idx + 1}, ${jsonb(r.originalSpans)}, ${r.intent},
            ${r.queryMode}, ${textArray(r.requestedFields)}, ${jsonb(r.entityRefs)}, ${jsonb(r.hardPredicates)},
            ${jsonb(r.preferences)}, ${jsonb(r.alternatives)}, ${jsonb(r.exclusions)}, ${textArray(r.dependencies)}, 'pending'
          )
          ON CONFLICT (workspace_id, turn_id, revision, requirement_id) DO NOTHING`);
      }
    });

    // 3) Execute each requirement independently (preserving partial results on failure)
    let rfqJobId: string | null = null;
    let rfqSummary: string | null = null;
    const reqResults: RequirementExecutionResult[] = [];

    const executions = requirements.map(async (req, idx): Promise<RequirementExecutionResult> => {
      if (ctx.onlyRequirementIds && !ctx.onlyRequirementIds.has(req.id) && ctx.existingResultsByReqId?.has(req.id)) {
        return ctx.existingResultsByReqId.get(req.id)!;
      }

      // Test-only fault injection hook for isolated branch-failure verification
      if (ctx.options?.simulateRequirementFailureIndex === idx) {
        return {
          requirement: req,
          status: 'failed',
          branchOutcomes: [
            {
              requirementId: req.id,
              route: 'exact',
              status: 'error',
              candidates: 0,
              coverage: 'none',
              duration: 5,
              safeError: 'Downstream lookup failed for this requirement.',
            },
          ],
          supportedClaims: [],
          conditionalClaims: [],
          gaps: [
            {
              requirementId: req.id,
              kind: 'branch_error',
              message: `Could not verify "${req.rawText}" due to a temporary lookup failure. You can retry this item.`,
              retryable: true,
            },
          ],
          clarification: null,
          actions: [{ kind: 'retry_requirement', label: `Retry "${req.rawText.slice(0, 40)}"`, targetId: req.id }],
          displayedItems: [],
          sourceVersions: [],
          recoveryReason: null,
        };
      }

      if (req.intent === 'rfq_attachment' && ctx.attachmentIds.length > 0) {
        await emitEvent('progress', 'Processing attached RFQ file', { requirementId: req.id });
        const attStarted = Date.now();
        try {
          const rfqJob = await this.rfq.createFromAttachment(ws, scope.actorId, {
            attachmentId: ctx.attachmentIds[0],
            threadId: ctx.threadId,
            turnId: ctx.turnId,
            effectiveAudience: scope.effectiveAudience,
            idempotencyKey: `turn-rfq:${ctx.turnId}:${ctx.attachmentIds[0]}`,
          });
          rfqJobId = rfqJob.id;
          rfqSummary =
            `RFQ job queued (${rfqJob.totalLines} extracted line(s) across ${rfqJob.totalRegions} region(s)). ` +
            `Open the RFQ ledger to inspect paginated line-by-line status or export to CSV once processing finishes.`;
          return {
            requirement: req,
            status: 'verified',
            branchOutcomes: [
              {
                requirementId: req.id,
                route: 'rfq_batch',
                status: 'ok',
                candidates: rfqJob.totalLines,
                coverage: 'complete',
                duration: Date.now() - attStarted,
                safeError: null,
              },
            ],
            supportedClaims: [
              {
                requirementId: req.id,
                subjectId: rfqJob.id,
                subjectCode: rfqJob.id.slice(0, 8),
                subjectTitle: 'Attached RFQ Batch',
                field: 'rfq_job',
                typedValue: `${rfqJob.totalLines} line(s) queued (status: ${rfqJob.status})`,
                unit: 'lines',
                verdict: 'supported',
                evidenceRefs: [],
              },
            ],
            conditionalClaims: [],
            gaps: [],
            clarification: null,
            actions: [
              { kind: 'open_rfq_ledger', label: 'Open RFQ Ledger', targetId: rfqJob.id },
              { kind: 'export_rfq_csv', label: 'Export RFQ CSV', targetId: rfqJob.id },
            ],
            displayedItems: [],
            sourceVersions: [],
            recoveryReason: null,
          };
        } catch (err) {
          return {
            requirement: req,
            status: 'failed',
            branchOutcomes: [
              {
                requirementId: req.id,
                route: 'rfq_batch',
                status: 'error',
                candidates: 0,
                coverage: 'none',
                duration: Date.now() - attStarted,
                safeError: err instanceof Error ? err.message : 'Could not parse attached RFQ.',
              },
            ],
            supportedClaims: [],
            conditionalClaims: [],
            gaps: [
              {
                requirementId: req.id,
                kind: 'branch_error',
                message: `Attached RFQ could not be parsed: ${err instanceof Error ? err.message : 'unknown error'}`,
                retryable: true,
              },
            ],
            clarification: null,
            actions: [{ kind: 'retry_requirement', label: 'Retry RFQ parsing', targetId: req.id }],
            displayedItems: [],
            sourceVersions: [],
            recoveryReason: null,
          };
        }
      }

      return this.verifier.executeRequirement(
        scope,
        req,
        (label, payload) => emitEvent('progress', label, payload),
        {
          disableSemantic: ctx.options?.disableSemantic,
          disableCapability: ctx.options?.disableCapability,
        },
      );
    });

    const settled = await Promise.all(executions);
    reqResults.push(...settled);

    // Check cancellation before overwriting turn state
    const cancelled = await this.isTurnCancelled(ws, ctx.turnId);
    if (cancelled) {
      await emitEvent('cancelled', 'Turn cancelled by user', {});
      await this.database.withTenant(ws, (tx) => flushPendingEvents(tx));
      return this.getTurn(ws, ctx.turnId, scope.effectiveAudience);
    }

    // Merge all requirements by stable IDs (never using first branch status as whole answer!)
    const allBranches: BranchOutcome[] = [];
    const allSupported: Claim[] = [];
    const allConditional: Claim[] = [];
    const allGaps: TurnGap[] = [];
    const allActions: SuggestedAction[] = [];
    const allSourceVersions = new Set<string>();
    const rawDisplayed: Array<Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>> = [];
    let clarification: string | null = null;

    for (const r of reqResults) {
      allBranches.push(...r.branchOutcomes);
      allSupported.push(...r.supportedClaims);
      allConditional.push(...r.conditionalClaims);
      allGaps.push(...r.gaps);
      allActions.push(...r.actions);
      for (const sv of r.sourceVersions) allSourceVersions.add(sv);
      if (!clarification && r.clarification) clarification = r.clarification;
      for (const item of r.displayedItems) {
        if (!rawDisplayed.some((d) => d.entityId === item.entityId)) rawDisplayed.push(item);
      }
    }

    await emitEvent('progress', 'Verifying citations and drafting answer', {});

    const rendered = await this.renderer.render({
      userMessage: ctx.message,
      language: parsed.language,
      effectiveAudience: scope.effectiveAudience,
      requirements,
      supportedClaims: allSupported,
      conditionalClaims: allConditional,
      gaps: allGaps,
      clarification,
      rfqSummary,
    });

    const verifiedCount = reqResults.filter((r) => r.status === 'verified').length;
    const failedCount = reqResults.filter((r) => r.status === 'failed').length;
    const partialCount = reqResults.filter((r) => r.status === 'partial' || r.status === 'unverified').length;
    const degraded = allBranches.some((b) => b.status === 'error' || b.status === 'degraded');

    const turnStatus: TurnResult['status'] =
      failedCount === reqResults.length
        ? 'failed'
        : failedCount > 0 || partialCount > 0 || degraded
          ? 'partial'
          : 'completed';

    const displayedMemory: DisplayedItemMemory[] = rawDisplayed.slice(0, 12).map((item, idx) => ({
      ...item,
      ordinal: idx + 1,
      turnId: ctx.turnId,
    }));
    const displayedEntityIds = displayedMemory.map((d) => d.entityId);

    const turnResult: TurnResult = {
      revision: ctx.revision,
      status: turnStatus,
      answerText: rendered.answerText,
      answerLanguage: parsed.language,
      requirements,
      branchOutcomes: allBranches,
      supportedClaims: allSupported,
      conditionalClaims: allConditional,
      gaps: allGaps,
      clarification,
      actions: allActions,
      coverage: {
        totalRequirements: requirements.length,
        verifiedRequirements: verifiedCount,
        partialRequirements: partialCount,
        failedRequirements: failedCount,
        degraded,
      },
      displayedEntityIds,
      rfqJobId,
      sourceVersions: [...allSourceVersions],
    };

    // Update thread memory with ordered displayed items & active constraints
    const nextMemory: ThreadMemoryState = {
      displayedLists:
        displayedMemory.length > 0
          ? [
              ...(ctx.memory.displayedLists ?? []).slice(-3),
              { turnId: ctx.turnId, label: ctx.message.slice(0, 50), items: displayedMemory },
            ]
          : ctx.memory.displayedLists ?? [],
      selectedEntityId: displayedMemory.length === 1 ? displayedMemory[0].entityId : ctx.memory.selectedEntityId ?? null,
      selectedCode: displayedMemory.length === 1 ? displayedMemory[0].code : ctx.memory.selectedCode ?? null,
      selectedTitle: displayedMemory.length === 1 ? displayedMemory[0].title : ctx.memory.selectedTitle ?? null,
      activeConstraints: parsed.updatedConstraints ?? ctx.memory.activeConstraints,
    };

    const latencyMs = Date.now() - startedAt;

    await emitEvent('completed', turnStatus === 'completed' ? 'Answer verified' : 'Partial answer ready', {
      status: turnStatus,
      revision: ctx.revision,
      supportedClaims: allSupported.length,
      gaps: allGaps.length,
    });

    // Persist requirement outcomes, turn result, thread memory, redacted retrieval_traces, and ordered events atomically
    const persistedRow = await this.database.withTenant(
      ws,
      async (tx) => {
        for (const r of reqResults) {
          await tx.execute(sql`
            UPDATE conversation_turn_requirements
            SET status = ${r.status},
                route_outcomes = ${jsonb(r.branchOutcomes)},
                claims = ${jsonb([...r.supportedClaims, ...r.conditionalClaims])},
                gaps = ${jsonb(r.gaps)},
                coverage = ${jsonb({ supported: r.supportedClaims.length, conditional: r.conditionalClaims.length, gaps: r.gaps.length, recoveryReason: r.recoveryReason })},
                clarification = ${r.clarification},
                updated_at = now()
            WHERE workspace_id = ${ws} AND turn_id = ${ctx.turnId}
              AND revision = ${ctx.revision} AND requirement_id = ${r.requirement.id}`);
        }

        const updatedTurn = await one<{
          id: string;
          thread_id: string;
          parent_turn_id: string | null;
          turn_ordinal: number;
          request_id: string;
          channel: ConversationChannel;
          requested_audience: Audience;
          effective_audience: Audience;
          message_text: string;
          attachment_ids: string[];
          status: string;
          revision: number;
          answer_text: string | null;
          answer_language: string;
          displayed_entity_ids: string[];
          result_payload: TurnResult | null;
          error_code: string | null;
          error_message: string | null;
          created_at: string;
          completed_at: string | null;
        }>(
          tx,
          sql`UPDATE conversation_turns
              SET status = ${turnStatus},
                  revision = ${ctx.revision},
                  answer_text = ${rendered.answerText},
                  answer_language = ${parsed.language},
                  displayed_entity_ids = ${uuidArray(displayedEntityIds)},
                  result_payload = ${jsonb(turnResult)},
                  completed_at = now(),
                  updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${ctx.turnId} AND cancelled_at IS NULL
              RETURNING id, thread_id, parent_turn_id, turn_ordinal, request_id, channel, requested_audience, effective_audience,
                        message_text, attachment_ids, status, revision, answer_text, answer_language, displayed_entity_ids,
                        result_payload, error_code, error_message, created_at, completed_at`,
        );

        await tx.execute(sql`
          UPDATE conversation_threads
          SET memory_state = ${jsonb(nextMemory)}, active_revision = active_revision + 1, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${ctx.threadId}`);

        await tx.execute(sql`
          INSERT INTO retrieval_traces (
            workspace_id, request_id, turn_id, channel, effective_audience, routes_json,
            source_versions, candidate_counts, recovery_reason, latency_ms, token_usage
          ) VALUES (
            ${ws}, ${ctx.requestId}, ${ctx.turnId}, ${scope.channel}, ${scope.effectiveAudience},
            ${jsonb(allBranches)}, ${jsonb([...allSourceVersions])},
            ${jsonb({ supported: allSupported.length, conditional: allConditional.length, gaps: allGaps.length, displayed: displayedEntityIds.length })},
            ${reqResults.find((r) => r.recoveryReason)?.recoveryReason ?? null},
            ${latencyMs},
            ${jsonb({ usedSynthesis: rendered.usedSynthesis, validationViolations: rendered.validationViolations.length })}
          )`);

        await flushPendingEvents(tx);
        return updatedTurn;
      },
      { userId: scope.actorId ?? undefined },
    );

    this.logger.log(
      { workspace: redact(ws), turn: redact(ctx.turnId), status: turnStatus, latencyMs, reqs: requirements.length },
      'Conversation turn completed',
    );
    return persistedRow ? this.toTurnView(persistedRow) : this.getTurn(ws, ctx.turnId, scope.effectiveAudience);
  }

  /* ----------------------- Turn Read, Events, Cancel, Retry, Draft ------ */

  async getTurn(ws: string, turnId: string, effectiveAudience: Audience): Promise<PersistedTurnView> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        thread_id: string;
        parent_turn_id: string | null;
        turn_ordinal: number;
        request_id: string;
        channel: ConversationChannel;
        requested_audience: Audience;
        effective_audience: Audience;
        message_text: string;
        attachment_ids: string[];
        status: string;
        revision: number;
        answer_text: string | null;
        answer_language: string;
        displayed_entity_ids: string[];
        result_payload: TurnResult | null;
        error_code: string | null;
        error_message: string | null;
        created_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT id, thread_id, parent_turn_id, turn_ordinal, request_id, channel, requested_audience, effective_audience,
                   message_text, attachment_ids, status, revision, answer_text, answer_language, displayed_entity_ids,
                   result_payload, error_code, error_message, created_at, completed_at
            FROM conversation_turns
            WHERE workspace_id = ${ws} AND id = ${turnId}`,
      ),
    );
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
    if (effectiveAudience === 'buyer' && row.effective_audience === 'internal') {
      throw apiError(HttpStatus.FORBIDDEN, 'internal_turn_denied', 'Your role cannot open an internal-audience turn.');
    }
    return this.toTurnView(row);
  }

  async listTurnEvents(ws: string, turnId: string, effectiveAudience: Audience, afterSeq = 0) {
    await this.getTurn(ws, turnId, effectiveAudience);
    return this.database.withTenant(ws, (tx) =>
      q<{ seq: number; event_type: string; label: string; payload: Record<string, unknown>; created_at: string }>(
        tx,
        sql`SELECT seq, event_type, label, payload, created_at
            FROM conversation_turn_events
            WHERE workspace_id = ${ws} AND turn_id = ${turnId} AND seq > ${afterSeq}
            ORDER BY seq ASC
            LIMIT 200`,
      ),
    );
  }

  async cancelTurn(ws: string, userId: string, turnId: string) {
    const seq = await this.nextEventSeq(ws, turnId);
    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_turns SET status = 'cancelled', cancelled_at = now(), updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${turnId} AND status IN ('queued','running')`);
        await tx.execute(sql`
          INSERT INTO conversation_turn_events (workspace_id, turn_id, seq, event_type, label, payload)
          VALUES (${ws}, ${turnId}, ${seq}, 'cancelled', 'Turn cancelled', '{}'::jsonb)
          ON CONFLICT (workspace_id, turn_id, seq) DO NOTHING`);
        await audit(tx, { workspaceId: ws, userId, action: 'conversation.turn.cancelled', targetType: 'conversation_turn', targetId: turnId });
      },
      { userId },
    );
    return { cancelled: true, turnId };
  }

  async retryTurn(scope: TrustedScope, turnId: string, requirementIds?: string[]) {
    const existing = await this.getTurn(scope.workspaceId, turnId, scope.effectiveAudience);
    const thread = await this.database.withTenant(scope.workspaceId, (tx) =>
      one<{ memory_state: ThreadMemoryState }>(
        tx,
        sql`SELECT memory_state FROM conversation_threads WHERE workspace_id = ${scope.workspaceId} AND id = ${existing.threadId}`,
      ),
    );
    const nextRevision = existing.revision + 1;
    await this.database.withTenant(scope.workspaceId, (tx) =>
      tx.execute(sql`
        UPDATE conversation_turns SET status = 'running', revision = ${nextRevision}, cancelled_at = NULL, updated_at = now()
        WHERE workspace_id = ${scope.workspaceId} AND id = ${turnId}`),
    );
    return this.executeTurnPipeline(scope, {
      threadId: existing.threadId,
      turnId: existing.id,
      requestId: `${existing.requestId}:retry:${nextRevision}`,
      message: existing.messageText,
      attachmentIds: existing.attachmentIds,
      revision: nextRevision,
      memory: thread?.memory_state ?? {},
      onlyRequirementIds: requirementIds?.length ? new Set(requirementIds) : undefined,
    });
  }

  /**
   * Internal-to-buyer draft reconstruction:
   * Never copies an internal turn's text or notes into a buyer draft. Re-runs
   * retrieval & claim verification strictly under `effectiveAudience = 'buyer'`
   * so only buyer-visible evidence can appear in the draft.
   */
  async buildBuyerSafeDraftFromTurn(scope: TrustedScope, turnId: string) {
    const sourceTurn = await this.getTurn(scope.workspaceId, turnId, scope.effectiveAudience);
    const buyerScope: TrustedScope = {
      ...scope,
      effectiveAudience: 'buyer',
    };
    const parsed = await this.parser.parseTurn(sourceTurn.messageText, [], {});
    const results = await Promise.all(
      parsed.requirements.map((req) =>
        this.verifier.executeRequirement(buyerScope, req, async () => undefined),
      ),
    );
    const supported = results.flatMap((r) => r.supportedClaims);
    const conditional = results.flatMap((r) => r.conditionalClaims);
    const gaps = results.flatMap((r) => r.gaps);
    const rendered = await this.renderer.render({
      userMessage: sourceTurn.messageText,
      language: parsed.language,
      effectiveAudience: 'buyer',
      requirements: parsed.requirements,
      supportedClaims: supported,
      conditionalClaims: conditional,
      gaps,
      clarification: results.find((r) => r.clarification)?.clarification ?? null,
    });
    return {
      sourceTurnId: turnId,
      effectiveAudience: 'buyer' as const,
      draftText: rendered.answerText,
      supportedClaims: supported,
      conditionalClaims: conditional,
      gaps,
      requiresHumanApprovalBeforeSend: true,
    };
  }

  async getAuthorizedEvidence(ws: string, evidenceId: string, effectiveAudience: Audience) {
    const ev = await this.retrieval.getEvidenceById(ws, evidenceId, effectiveAudience);
    if (!ev) throw apiError(HttpStatus.NOT_FOUND, 'evidence_not_found', 'Evidence record not found or not permitted in this scope.');
    return ev;
  }

  private async isTurnCancelled(ws: string, turnId: string): Promise<boolean> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{ cancelled: boolean }>(
        tx,
        sql`SELECT (cancelled_at IS NOT NULL OR status = 'cancelled') AS cancelled
            FROM conversation_turns WHERE workspace_id = ${ws} AND id = ${turnId}`,
      ),
    );
    return Boolean(row?.cancelled);
  }

  private async nextEventSeq(ws: string, turnId: string): Promise<number> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{ next_seq: number }>(
        tx,
        sql`SELECT COALESCE(max(seq), 0)::int + 1 AS next_seq
            FROM conversation_turn_events WHERE workspace_id = ${ws} AND turn_id = ${turnId}`,
      ),
    );
    return row?.next_seq ?? 1;
  }

  private toTurnView(row: {
    id: string;
    thread_id: string;
    parent_turn_id: string | null;
    turn_ordinal: number;
    request_id: string;
    channel: ConversationChannel;
    requested_audience: Audience;
    effective_audience: Audience;
    message_text: string;
    attachment_ids: string[];
    status: string;
    revision: number;
    answer_text: string | null;
    answer_language: string;
    displayed_entity_ids: string[];
    result_payload: TurnResult | null;
    error_code: string | null;
    error_message: string | null;
    created_at: string;
    completed_at: string | null;
  }): PersistedTurnView {
    return {
      id: row.id,
      threadId: row.thread_id,
      parentTurnId: row.parent_turn_id,
      turnOrdinal: row.turn_ordinal,
      requestId: row.request_id,
      channel: row.channel,
      requestedAudience: row.requested_audience,
      effectiveAudience: row.effective_audience,
      messageText: row.message_text,
      attachmentIds: row.attachment_ids ?? [],
      status: row.status,
      revision: row.revision,
      answerText: row.answer_text,
      answerLanguage: row.answer_language,
      displayedEntityIds: row.displayed_entity_ids ?? [],
      result: row.result_payload,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    };
  }
}
