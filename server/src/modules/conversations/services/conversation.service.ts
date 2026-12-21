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
import { EventEmitter } from 'node:events';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { RequestBudget, SpanRecorder } from '../../../common/utils/request-telemetry.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, redact, textArray, uuidArray } from '../../knowledge/knowledge.db.js';
import { KnowledgeRetrievalService } from '../../knowledge/services/knowledge-retrieval.service.js';
import { QuotationsService } from '../../quotations/services/quotations.service.js';
import { RfqService } from '../../rfq/services/rfq.service.js';
import { ScheduleChatOrchestrator } from '../../schedules/services/schedule-chat-orchestrator.js';
import type {
  AggregateProofReceipt,
  Audience,
  BranchOutcome,
  BrowseCatalogItemView,
  Claim,
  ConversationActorScope,
  ConversationChannel,
  DisplayedItemMemory,
  SuggestedAction,
  ThreadArtifactMemory,
  ThreadMemoryState,
  TrustedScope,
  TurnGap,
  TurnInput,
  TurnResult,
  TurnTask,
  WorkspaceHelpReadiness,
  WorkflowInteractionContract,
} from '../dto/conversation.contracts.js';
import { assertConversationThreadAccess } from '../thread-access.js';
import { AnswerRendererService } from './answer-renderer.service.js';
import {
  ClaimVerifierService,
  isSelectableCatalogKind,
  type RequirementExecutionResult,
} from './claim-verifier.service.js';
import { ConversationWorkflowService } from './conversation-workflow.service.js';
import { RequestParserService } from './request-parser.service.js';
import { ResultSessionService } from './result-session.service.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function formatBriefMoney(amt: string | null | undefined, cur: string | null | undefined): string {
  if (!amt) return '—';
  const num = Number(amt);
  const code = (cur || 'INR').toUpperCase();
  const formatted = Number.isFinite(num)
    ? new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en-US', { maximumFractionDigits: 2 }).format(num)
    : amt;
  return code === 'INR' ? `₹${formatted}` : `${code} ${formatted}`;
}

/**
 * Distinguishes a genuine buyer replacement ("Acme Corp" -> "North Star Pvt Ltd")
 * from a minor spelling/suffix adjustment ("Acme Inc" -> "Acme Incorporation").
 */
function isGenuineBuyerReplacement(prev: string | null | undefined, next: string | null | undefined): boolean {
  if (!prev || !next) return false;
  const normA = prev.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normB = next.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normA || !normB || normA === normB) return false;
  if (normA.includes(normB) || normB.includes(normA)) return false;
  const STOP = new Set(['pvt', 'ltd', 'private', 'limited', 'inc', 'incorporation', 'corp', 'corporation', 'llp', 'llc', 'co', 'company', 'services', 'solutions', 'india']);
  const tokA = new Set(normA.split(' ').filter((t) => t.length >= 2 && !STOP.has(t)));
  const tokB = new Set(normB.split(' ').filter((t) => t.length >= 2 && !STOP.has(t)));
  if (tokA.size === 0 || tokB.size === 0) return normA !== normB;
  let shared = 0;
  for (const t of tokA) {
    if (tokB.has(t)) shared += 1;
  }
  const overlap = shared / Math.min(tokA.size, tokB.size);
  if (overlap >= 0.5) return false;
  // Simple Levenshtein check for 1-2 character typo fixes
  if (Math.abs(normA.length - normB.length) <= 2 && Math.max(normA.length, normB.length) <= 40) {
    let diffs = 0;
    const minLen = Math.min(normA.length, normB.length);
    for (let i = 0; i < minLen; i += 1) {
      if (normA[i] !== normB[i]) diffs += 1;
    }
    if (diffs + Math.abs(normA.length - normB.length) <= 2) return false;
  }
  return true;
}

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
  private readonly turnEventBus = new EventEmitter();
  private readonly helpReadinessCache = new Map<
    string,
    { expiresAt: number; name: string; businessType: 'product' | 'service' | 'hybrid' | null; companyInfoReady: boolean; catalogReady: boolean; policiesReady: boolean; taxConfigured: boolean }
  >();

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RequestParserService) private readonly parser: RequestParserService,
    @Inject(ClaimVerifierService) private readonly verifier: ClaimVerifierService,
    @Inject(AnswerRendererService) private readonly renderer: AnswerRendererService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(RfqService) private readonly rfq: RfqService,
    @Inject(ResultSessionService) private readonly resultSessions: ResultSessionService,
    @Inject(QuotationsService) private readonly quotations: QuotationsService,
    @Inject(ConversationWorkflowService) private readonly workflows: ConversationWorkflowService,
    @Optional() @Inject(ScheduleChatOrchestrator) private readonly scheduleOrchestrator?: ScheduleChatOrchestrator,
  ) {}

  /* ------------------------------------------------------ Threads ------- */

  async listThreads(ws: string, limit = 40, actor?: ConversationActorScope) {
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
        created_by: string | null;
        created_by_name: string | null;
        created_by_email: string | null;
        created_by_role: string | null;
        is_own_thread: boolean;
        can_reply: boolean;
      }>(
        tx,
        sql`SELECT t.id, t.title, t.channel, t.default_audience, t.active_revision, t.created_at, t.updated_at,
                   t.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   u.email AS created_by_email,
                   COALESCE(m.role, 'member') AS created_by_role,
                   ${actor ? sql`(t.created_by = ${actor.userId})` : sql`true`} AS is_own_thread,
                   ${actor ? sql`(t.created_by = ${actor.userId})` : sql`true`} AS can_reply,
                   (SELECT count(*)::int FROM conversation_turns ct WHERE ct.workspace_id = t.workspace_id AND ct.thread_id = t.id) AS turn_count
            FROM conversation_threads t
            LEFT JOIN users u ON u.id = t.created_by
            LEFT JOIN memberships m ON m.workspace_id = t.workspace_id AND m.user_id = t.created_by
            WHERE t.workspace_id = ${ws} AND t.archived_at IS NULL
              ${actor && !actor.canViewAll ? sql`AND t.created_by = ${actor.userId}` : sql``}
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
          createdBy: userId,
          isOwnThread: true,
          canReply: true,
          createdAt: row!.created_at,
          memoryState: {} as ThreadMemoryState,
        };
      },
      { userId: userId ?? undefined },
    );
  }

  async getThread(ws: string, threadId: string, effectiveAudience: Audience, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, async (tx) => {
      const thread = await one<{
        id: string;
        title: string;
        channel: ConversationChannel;
        default_audience: Audience;
        active_revision: number;
        memory_state: ThreadMemoryState;
        created_by: string | null;
        created_by_name: string | null;
        created_by_email: string | null;
        created_by_role: string | null;
        created_at: string;
        updated_at: string;
      }>(
        tx,
        sql`SELECT t.id, t.title, t.channel, t.default_audience, t.active_revision, t.memory_state,
                   t.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   u.email AS created_by_email,
                   COALESCE(m.role, 'member') AS created_by_role,
                   t.created_at, t.updated_at
            FROM conversation_threads t
            LEFT JOIN users u ON u.id = t.created_by
            LEFT JOIN memberships m ON m.workspace_id = t.workspace_id AND m.user_id = t.created_by
            WHERE t.workspace_id = ${ws} AND t.id = ${threadId} AND t.archived_at IS NULL`,
      );
      if (!thread) throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');
      const isCreator = Boolean(actor && thread.created_by && thread.created_by === actor.userId);
      if (actor && !actor.canViewAll && !isCreator) {
        throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');
      }
      const isOwnThread = actor ? isCreator : true;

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
        createdBy: thread.created_by,
        createdByName: thread.created_by_name,
        createdByEmail: thread.created_by_email,
        createdByRole: thread.created_by_role,
        isOwnThread,
        canReply: isOwnThread,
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

    // Atomic pre-thread idempotency claim + thread creation (if new) + turn row creation (fixes A14 duplicate first turn!)
    const preThreadHash = sha256(
      JSON.stringify([input.threadId ?? null, input.message, input.attachmentIds, effectiveAudience, input.parentTurnId ?? null]),
    );
    const init = await this.database.withTenant(
      ws,
      async (tx) => {
        if (input.threadId) {
          const targetThread = await one<{ id: string; created_by: string | null }>(
            tx,
            sql`SELECT id, created_by FROM conversation_threads
                WHERE workspace_id = ${ws} AND id = ${input.threadId} AND archived_at IS NULL FOR UPDATE`,
          );
          if (!targetThread) {
            throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');
          }
          if (scope.actorId && targetThread.created_by !== scope.actorId) {
            if (scope.capabilities.includes('conversations.view_all')) {
              throw apiError(
                HttpStatus.FORBIDDEN,
                'thread_read_only',
                'You have read-only visibility into teammate conversations. Start a new chat of your own to send messages.',
              );
            }
            throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');
          }
        }

        // 1) Atomic claim BEFORE creating any new thread!
        // INSERT ... ON CONFLICT DO NOTHING ensures at most ONE concurrent request wins the claim;
        // losing concurrent requests block on SELECT ... FOR UPDATE until the winner commits thread_id & turn_id!
        const claimed = await one<{ request_id: string }>(
          tx,
          sql`INSERT INTO conversation_idempotency_keys (
                workspace_id, actor_user_id, operation, request_id, request_hash, status
              ) VALUES (
                ${ws}, ${scope.actorId}, 'submit_turn', ${input.requestId}, ${preThreadHash}, 'claimed'
              )
              ON CONFLICT (workspace_id, operation, request_id) DO NOTHING
              RETURNING request_id`,
        );
        if (!claimed) {
          const existingClaim = await one<{
            actor_user_id: string | null;
            request_hash: string;
            thread_id: string | null;
            turn_id: string | null;
          }>(
            tx,
            sql`SELECT actor_user_id, request_hash, thread_id, turn_id
                FROM conversation_idempotency_keys
                WHERE workspace_id = ${ws} AND operation = 'submit_turn' AND request_id = ${input.requestId}
                FOR UPDATE`,
          );
          if (existingClaim) {
            if (scope.actorId && existingClaim.actor_user_id && existingClaim.actor_user_id !== scope.actorId) {
              throw apiError(
                HttpStatus.CONFLICT,
                'idempotency_key_reused',
                'This requestId belongs to another user.',
              );
            }
            const replayNoThreadHash = input.threadId
              ? sha256(
                  JSON.stringify([null, input.message, input.attachmentIds, effectiveAudience, input.parentTurnId ?? null]),
                )
              : null;
            const hashMatches =
              existingClaim.request_hash === preThreadHash ||
              Boolean(
                input.threadId &&
                existingClaim.thread_id === input.threadId &&
                replayNoThreadHash !== null &&
                existingClaim.request_hash === replayNoThreadHash,
              );
            if (!hashMatches) {
              throw apiError(
                HttpStatus.CONFLICT,
                'idempotency_key_reused',
                'This requestId was already used with a different message or scope.',
              );
            }
            if (existingClaim.turn_id) {
              const replayedTurn = await one<{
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
                sql`SELECT id, thread_id, parent_turn_id, turn_ordinal, request_id, channel, requested_audience,
                           effective_audience, message_text, attachment_ids, status, revision, answer_text, answer_language,
                           displayed_entity_ids, result_payload, error_code, error_message, created_at, completed_at
                    FROM conversation_turns
                    WHERE workspace_id = ${ws} AND id = ${existingClaim.turn_id}`,
              );
              if (replayedTurn) {
                return {
                  replayed: true as const,
                  turn: this.toTurnView(replayedTurn),
                  memory: {} as ThreadMemoryState,
                  threadId: replayedTurn.thread_id,
                };
              }
            }
          }
        }

        let resolvedThreadId = input.threadId ?? null;
        let thread: { id: string; memory_state: ThreadMemoryState; title: string; active_revision: number } | null = null;
        if (!resolvedThreadId) {
          const created = await one<{ id: string; title: string; memory_state: ThreadMemoryState; active_revision?: number }>(
            tx,
            sql`INSERT INTO conversation_threads (workspace_id, created_by, title, channel, default_audience)
                VALUES (${ws}, ${scope.actorId}, ${(input.message.trim() || 'New conversation').slice(0, 80)}, ${scope.channel}, ${effectiveAudience})
                RETURNING id, title, memory_state, active_revision`,
          );
          resolvedThreadId = created!.id;
          thread = {
            id: created!.id,
            title: created!.title,
            memory_state: created!.memory_state ?? {},
            active_revision: Number(created!.active_revision ?? 1),
          };
        } else {
          const loaded = await one<{ id: string; memory_state: ThreadMemoryState; title: string; active_revision?: number }>(
            tx,
            sql`SELECT id, memory_state, title, active_revision FROM conversation_threads
                WHERE workspace_id = ${ws} AND id = ${resolvedThreadId} AND archived_at IS NULL FOR UPDATE`,
          );
          if (loaded) {
            thread = { ...loaded, active_revision: Number(loaded.active_revision ?? 1) };
          }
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

        // Verify all attachmentIds belong to this workspace, are uploaded by this actor, and are ready
        if (input.attachmentIds.length > 0) {
          const attRows = await q<{ id: string; status: string; uploaded_by: string | null }>(
            tx,
            sql`SELECT id, status, uploaded_by FROM conversation_attachments
                WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(input.attachmentIds)})`,
          );
          if (
            attRows.length !== input.attachmentIds.length ||
            (scope.actorId && attRows.some((a) => a.uploaded_by !== scope.actorId))
          ) {
            throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'One or more attachment IDs do not exist in your scope.');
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

        await tx.execute(sql`
          INSERT INTO conversation_idempotency_keys (
            workspace_id, actor_user_id, operation, request_id, request_hash, thread_id, turn_id, status
          ) VALUES (
            ${ws}, ${scope.actorId}, 'submit_turn', ${input.requestId}, ${preThreadHash}, ${resolvedThreadId}, ${turnId}, 'claimed'
          )
          ON CONFLICT (workspace_id, operation, request_id) DO UPDATE SET
            thread_id = EXCLUDED.thread_id,
            turn_id = EXCLUDED.turn_id,
            updated_at = now()`);

        if (thread.title === 'New conversation' && turnOrdinal === 1) {
          await tx.execute(sql`
            UPDATE conversation_threads SET title = ${input.message.slice(0, 80)}, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${resolvedThreadId}`);
        } else if (input.threadId) {
          await tx.execute(sql`UPDATE conversation_threads SET updated_at = now() WHERE workspace_id = ${ws} AND id = ${resolvedThreadId}`);
        }

        return {
          replayed: false as const,
          threadId: resolvedThreadId,
          turnId,
          turnOrdinal,
          memory: thread.memory_state ?? {},
          expectedActiveRevision: thread.active_revision,
        };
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
      expectedActiveRevision: init.expectedActiveRevision,
      memory: init.memory,
      options,
    });
  }

  /** Subscribes to real-time committed progress/block events for an active turn without holding a DB connection. */
  subscribeTurnEvents(
    ws: string,
    turnId: string,
    listener: (ev: { seq: number; event_type: string; label: string; payload: Record<string, unknown>; created_at: string }) => void,
  ): () => void {
    const channel = `${ws}:${turnId}`;
    this.turnEventBus.setMaxListeners(100);
    this.turnEventBus.on(channel, listener);
    return () => {
      this.turnEventBus.off(channel, listener);
    };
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
      expectedActiveRevision?: number;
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
    const budget = new RequestBudget(25_000);
    const telemetry = new SpanRecorder(ctx.requestId);
    let seq = ctx.revision === 1 ? 1 : await this.nextEventSeq(ws, ctx.turnId);
    const pendingEvents: Array<{ seq: number; eventType: string; label: string; payload: Record<string, unknown> }> = [];

    const emitEvent = async (eventType: string, label: string, payload: Record<string, unknown> = {}) => {
      const currentSeq = seq;
      seq += 1;
      pendingEvents.push({ seq: currentSeq, eventType, label, payload });
      this.turnEventBus.emit(`${ws}:${ctx.turnId}`, {
        seq: currentSeq,
        event_type: eventType,
        label,
        payload,
        created_at: new Date().toISOString(),
      });
    };

    const flushPendingEvents = async (tx: Parameters<Parameters<DatabaseService['withTenant']>[1]>[0]) => {
      if (pendingEvents.length === 0) return;
      const batch = pendingEvents.splice(0, pendingEvents.length);
      await tx.execute(sql`
        INSERT INTO conversation_turn_events (workspace_id, turn_id, seq, event_type, label, payload)
        SELECT ${ws}, ${ctx.turnId}, x.seq, x.event_type, x.label, x.payload
        FROM jsonb_to_recordset(${JSON.stringify(
          batch.map((ev) => ({
            seq: ev.seq,
            event_type: ev.eventType,
            label: ev.label,
            payload: ev.payload,
          })),
        )}::jsonb) AS x(seq int, event_type text, label text, payload jsonb)
        ON CONFLICT (workspace_id, turn_id, seq) DO NOTHING`);
    };

    await emitEvent('progress', 'Understanding your request', { revision: ctx.revision });

    // 1) Parse into validated requirements (with bounded planner deadline & trusted turn clock)
    const anchorNowUtc = new Date(scope.currentTime || Date.now());
    const parsed = await telemetry.measure('parse_turn', () =>
      this.parser.parseTurn(ctx.message, ctx.attachmentIds, ctx.memory, {
        budget,
        telemetry,
        anchorNowUtc,
      }),
    );
    const requirements = parsed.requirements;

    // 2) For slow/multi-step/RFQ turns, persist requirement slots BEFORE dispatch so live SSE/poll sees them immediately.
    //    For fast single-pass deterministic/exact turns with no attachments, defer slot INSERT into the atomic final commit (saves 1 full DB transaction!).
    const isFastSinglePass =
      ctx.attachmentIds.length === 0 &&
      requirements.length > 0 &&
      requirements.length <= 6 &&
      requirements.every((r) => r.queryMode === 'no_retrieval' || r.queryMode === 'exact');

    const persistRequirementSlots = async (tx: Parameters<Parameters<DatabaseService['withTenant']>[1]>[0]) => {
      if (requirements.length === 0) return;
      const rowsJson = JSON.stringify(
        requirements.map((r, idx) => ({
          requirement_id: r.id,
          ordinal: idx + 1,
          original_spans: r.originalSpans,
          intent: r.intent,
          query_mode: r.queryMode,
          requested_fields: r.requestedFields,
          entity_refs: r.entityRefs,
          hard_predicates: r.hardPredicates,
          preferences: r.preferences,
          alternatives: r.alternatives,
          exclusions: r.exclusions,
          dependencies: r.dependencies,
        })),
      );
      await tx.execute(sql`
        INSERT INTO conversation_turn_requirements (
          workspace_id, turn_id, revision, requirement_id, ordinal, original_spans, intent, query_mode,
          requested_fields, entity_refs, hard_predicates, preferences, alternatives, exclusions, dependencies, status
        )
        SELECT ${ws}, ${ctx.turnId}, ${ctx.revision}, x.requirement_id, x.ordinal, x.original_spans, x.intent, x.query_mode,
               ARRAY(SELECT jsonb_array_elements_text(x.requested_fields)), x.entity_refs, x.hard_predicates,
               x.preferences, x.alternatives, x.exclusions, ARRAY(SELECT jsonb_array_elements_text(x.dependencies)), 'pending'
        FROM jsonb_to_recordset(${rowsJson}::jsonb) AS x(
          requirement_id text, ordinal int, original_spans jsonb, intent text, query_mode text,
          requested_fields jsonb, entity_refs jsonb, hard_predicates jsonb, preferences jsonb,
          alternatives jsonb, exclusions jsonb, dependencies jsonb
        )
        ON CONFLICT (workspace_id, turn_id, revision, requirement_id) DO NOTHING`);
    };

    if (!isFastSinglePass) {
      await this.database.withTenant(ws, async (tx) => {
        await flushPendingEvents(tx);
        await persistRequirementSlots(tx);
      });
    }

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

      if (req.intent.startsWith('schedule_')) {
        return {
          requirement: req,
          status: 'verified',
          branchOutcomes: [
            {
              requirementId: req.id,
              route: 'no_retrieval',
              status: 'ok',
              candidates: 0,
              coverage: 'complete',
              duration: 0,
              safeError: null,
            },
          ],
          supportedClaims: [],
          conditionalClaims: [],
          gaps: [],
          clarification: null,
          actions: [],
          displayedItems: [],
          sourceVersions: [],
          recoveryReason: null,
        };
      }

      if (req.intent === 'rfq_attachment' && ctx.attachmentIds.length > 0) {
        await emitEvent('progress', `Queuing ${ctx.attachmentIds.length} attached RFQ file(s)`, { requirementId: req.id });
        const attStarted = Date.now();
        try {
          const cf = req.commercialFacts ?? null;
          const rfqFreight =
            cf?.freightMode
              ? {
                  mode: cf.freightMode,
                  amount: cf.freightAmount ?? (cf.freightMode === 'chargeable' ? req.shippingCharges ?? '0' : '0'),
                  currency: cf.freightCurrency ?? 'INR',
                  taxable: true,
                  payer: 'buyer' as const,
                }
              : req.shippingCharges
                ? {
                    mode: 'chargeable' as const,
                    amount: req.shippingCharges,
                    currency: 'INR',
                    taxable: true,
                    payer: 'buyer' as const,
                  }
                : null;
          const rfqJob = await this.rfq.createFromAttachments(ws, scope.actorId, {
            attachmentIds: ctx.attachmentIds,
            threadId: ctx.threadId,
            turnId: ctx.turnId,
            effectiveAudience: scope.effectiveAudience,
            idempotencyKey: `turn-rfq:${ctx.turnId}:${ctx.attachmentIds.join(',')}`,
            asyncExtract: true,
            ...(cf || rfqFreight || req.buyerName || req.buyerPhone
              ? {
                  messageFacts: {
                    buyerName: cf?.buyerName ?? req.buyerName ?? null,
                    buyerContactName: cf?.buyerContactName ?? req.buyerContactName ?? null,
                    buyerPhone: cf?.buyerPhone ?? req.buyerPhone ?? null,
                    buyerEmail: cf?.buyerEmail ?? req.buyerEmail ?? null,
                    buyerAddress: cf?.buyerAddress ?? req.buyerAddress ?? null,
                    buyerTaxId: cf?.buyerTaxId ?? req.buyerTaxId ?? null,
                    freightCharge: rfqFreight,
                    paymentTerms: cf?.paymentTerms ?? null,
                    discountPct: cf?.discountPct ?? null,
                    quoteRequested: /\b(?:quot(?:e|ation)|estimate|proforma|price)\b/i.test(ctx.message),
                  },
                }
              : {}),
          });
          rfqJobId = rfqJob.id;
          rfqSummary =
            rfqJob.totalLines > 0
              ? `RFQ batch queued across ${ctx.attachmentIds.length} file(s) (${rfqJob.totalLines} extracted line(s) across ${rfqJob.totalRegions} region(s)). ` +
                `Open the RFQ ledger to inspect paginated line-by-line status or export to CSV once processing finishes.`
              : `RFQ batch accepted across ${ctx.attachmentIds.length} file(s). Extracting lines and checking verified catalog matches now — exact matches will appear in the live RFQ ledger as each checkpoint commits.`;
          return {
            requirement: req,
            status: 'verified',
            branchOutcomes: [
              {
                requirementId: req.id,
                route: 'rfq_batch',
                status: 'ok',
                candidates: rfqJob.totalLines,
                coverage: rfqJob.totalLines > 0 ? 'complete' : 'partial',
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
                typedValue:
                  rfqJob.totalLines > 0
                    ? `${rfqJob.totalLines} line(s) queued (status: ${rfqJob.status})`
                    : `Queued for background extraction & matching (status: ${rfqJob.status})`,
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

      if ((req.intent === 'pagination_next' || req.intent === 'rejection_followup') && ctx.memory.activeResultSessionId) {
        const startedPg = Date.now();
        if (req.intent === 'rejection_followup') {
          const prevItems = ctx.memory.displayedLists?.at(-1)?.items ?? [];
          if (prevItems.length > 0) {
            await this.resultSessions.rejectEntities(
              ws,
              ctx.memory.activeResultSessionId,
              prevItems.map((i) => i.entityId),
            );
          }
        }
        const page = await this.resultSessions.nextPage(ws, {
          sessionId: ctx.memory.activeResultSessionId,
          requestId: ctx.requestId,
          effectiveAudience: scope.effectiveAudience,
        });
        const pageClaims: Claim[] = page.items.map((item) => ({
          requirementId: req.id,
          subjectId: item.entityId,
          subjectCode: item.code,
          subjectTitle: item.title,
          entityKind: item.entityKind,
          field: item.entityKind === 'service_offering' ? 'service_rate' : item.priceAmount ? 'price' : 'offering',
          typedValue: item.priceAmount
            ? `${item.currency === 'INR' ? '₹' : item.currency ? `${item.currency} ` : ''}${item.priceAmount}${item.basis ? ` (${item.basis.replace(/_/g, ' ')})` : ''}`
            : item.title,
          unit: item.basis,
          currency: item.currency,
          basis: item.basis,
          verdict: item.verified ? 'supported' : 'conditional',
          reason: item.stockQuantity !== null ? `Verified stock: ${item.stockQuantity}` : item.reason,
          evidenceRefs: item.evidenceId
            ? [
                {
                  evidenceId: item.evidenceId,
                  entityId: item.entityId,
                  sourceId: null,
                  sourceVersionId: item.sourceVersionId,
                  factId: null,
                  locator: null,
                  observedAt: null,
                  visibility: 'buyer_facing',
                },
              ]
            : [],
        }));
        return {
          requirement: req,
          status: page.items.length > 0 ? 'verified' : 'partial',
          branchOutcomes: [
            {
              requirementId: req.id,
              route: 'typed_sql',
              status: page.items.length > 0 ? 'ok' : 'empty',
              candidates: page.items.length,
              coverage: page.exhausted ? 'complete' : 'partial',
              duration: Date.now() - startedPg,
              safeError: null,
            },
          ],
          supportedClaims: pageClaims.filter((c) => c.verdict === 'supported'),
          conditionalClaims: pageClaims.filter((c) => c.verdict !== 'supported'),
          gaps:
            page.items.length === 0
              ? [
                  {
                    requirementId: req.id,
                    kind: 'no_verified_fit',
                    message: `All ${page.totalEligible} eligible matches have been shown; no unseen items remain.`,
                    retryable: false,
                  },
                ]
              : [],
          clarification: page.exhausted
            ? `That covers all ${page.totalEligible} eligible match(es). Would you like to relax a filter or adjust requirements?`
            : `Showing ${page.shownCount} of ${page.totalEligible} eligible matches (${page.remainingCount} remaining). Ask "show more" to continue.`,
          actions: [],
          displayedItems: page.items
            .filter((item) => isSelectableCatalogKind(item.entityKind))
            .map((item) => ({
              entityId: item.entityId,
              entityKind: item.entityKind,
              code: item.code,
              title: item.title,
              priceAmount: item.priceAmount,
              currency: item.currency,
              basis: item.basis,
              sourceVersionId: item.sourceVersionId,
            })),
          sourceVersions: page.items.map((i) => i.sourceVersionId).filter((x): x is string => Boolean(x)),
          recoveryReason: null,
        };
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

    // Check cancellation before expensive rendering when turn has been running long or isn't fast single-pass
    // (Atomic CAS `WHERE cancelled_at IS NULL` in final commit always protects against late races!)
    if (!isFastSinglePass || Date.now() - startedAt >= 250) {
      const cancelled = await this.isTurnCancelled(ws, ctx.turnId);
      if (cancelled) {
        await emitEvent('cancelled', 'Turn cancelled by user', {});
        await this.database.withTenant(ws, (tx) => flushPendingEvents(tx));
        return this.getTurn(ws, ctx.turnId, scope.effectiveAudience);
      }
    }

    // Merge all requirements by stable IDs (never using first branch status as whole answer!)
    const allBranches: BranchOutcome[] = [];
    const allSupported: Claim[] = [];
    const allConditional: Claim[] = [];
    const allGaps: TurnGap[] = [];
    const allActions: SuggestedAction[] = [];
    const allAggregateProofs: AggregateProofReceipt[] = [];
    const allSourceVersions = new Set<string>();
    const rawDisplayed: Array<Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>> = [];
    let clarification: string | null = null;
    let directResponseText: string | null = null;
    let workflowContract: WorkflowInteractionContract | null = null;
    let nextActiveReviewId: string | null = ctx.memory.activeReviewId ?? null;
    let nextExplicitSelected = ctx.memory.explicitSelectedItems;

    for (const r of reqResults) {
      allBranches.push(...r.branchOutcomes);
      allSupported.push(...r.supportedClaims);
      allConditional.push(...r.conditionalClaims);
      allGaps.push(...r.gaps);
      allActions.push(...r.actions);
      if (r.aggregateProof) allAggregateProofs.push(r.aggregateProof);
      for (const sv of r.sourceVersions) allSourceVersions.add(sv);
      if (!clarification && r.clarification) clarification = r.clarification;
      for (const item of r.displayedItems) {
        if (!rawDisplayed.some((d) => d.entityId === item.entityId)) rawDisplayed.push(item);
      }
    }

    // Handle workflow-aware intents deterministically BEFORE fallback rendering (Section 3 & 4)
    const isMetaClarify = requirements.length === 1 && requirements[0].intent === 'workflow_clarify';
    const isQuoteDocumentAction =
      requirements.length === 1 &&
      requirements[0].intent === 'quote_document_action' &&
      Boolean(requirements[0].quoteDocumentRef);
    const isPureQuoteStart =
      requirements.length === 1 &&
      requirements[0].intent === 'quote_workflow' &&
      requirements[0].queryMode === 'no_retrieval';
    const isQuoteDiscovery =
      requirements.length === 1 &&
      requirements[0].intent === 'quote_workflow' &&
      requirements[0].queryMode === 'discovery';
    const isStructuredQuoteLines =
      requirements.length > 0 && requirements.every((r) => r.intent === 'quote_workflow' && r.structuredSelection);

    const actorScope: ConversationActorScope | undefined = scope.actorId
      ? { userId: scope.actorId, canViewAll: scope.capabilities.includes('conversations.view_all') }
      : undefined;
    let nextPendingQuoteStart = false;

    if (isMetaClarify) {
      const currentWf = await this.workflows.getThreadWorkflow(ws, ctx.threadId, scope.effectiveAudience, scope.capabilities);
      directResponseText = this.workflows.explainActiveWorkflowField(
        currentWf.workflow?.nextAction ?? null,
        parsed.language,
      );
      workflowContract = currentWf.workflow;
    } else if (isQuoteDocumentAction) {
      // Phase 2: Resolve quote document references strictly inside the authorized quotations namespace
      // without falling back to product SKU search or creating a replacement document!
      const ref = requirements[0].quoteDocumentRef!;
      const drafts = await this.quotations.listDrafts(ws, scope.effectiveAudience, 50, actorScope).catch(() => []);
      const reviews = await this.quotations.listReviews(ws, scope.effectiveAudience, 50, actorScope).catch(() => []);

      const codeUpper = ref.quoteCode?.toUpperCase() ?? null;
      const matchingDrafts = codeUpper
        ? drafts.filter(
            (d) =>
              d.draft_code.toUpperCase() === codeUpper ||
              d.draft_code.toUpperCase().startsWith(`${codeUpper}-`) ||
              d.review_id.toUpperCase().startsWith(codeUpper.replace(/^QT-/, '')),
          )
        : ctx.memory.activeReviewId
          ? drafts.filter((d) => d.review_id === ctx.memory.activeReviewId)
          : drafts.slice(0, 5);

      const distinctReviewIds = [...new Set(matchingDrafts.map((d) => d.review_id))];
      if (distinctReviewIds.length > 1 && (codeUpper || !ctx.memory.activeReviewId)) {
        const listText = distinctReviewIds
          .slice(0, 5)
          .map((rid) => {
            const latest = matchingDrafts.find((d) => d.review_id === rid)!;
            return `- **${latest.draft_code}** (v${latest.version_number}, ${latest.approval_status}${latest.buyer_name ? `, buyer: ${latest.buyer_name}` : ''})`;
          })
          .join('\n');
        directResponseText = `Multiple quotations match your request. Please specify which one you want:\n\n${listText}`;
      } else {
        const targetReviewId =
          distinctReviewIds[0] ??
          ctx.memory.activeReviewId ??
          (codeUpper
            ? reviews.find((r) => r.id.toUpperCase().startsWith(codeUpper.replace(/^QT-/, '')))?.id ?? null
            : reviews[0]?.id ?? null);

        if (!targetReviewId) {
          directResponseText = codeUpper
            ? `I could not find an authorized quotation matching **${codeUpper}** in this workspace. No new quotation was created.`
            : 'There is no active or saved quotation in this thread yet. Tell me which quote number (e.g. `QT-...`) you want to view or download.';
        } else {
          const rev = await this.quotations.getReview(ws, targetReviewId, scope.effectiveAudience, actorScope).catch(() => null);
          if (!rev) {
            directResponseText = `Quotation **${codeUpper ?? targetReviewId}** is not accessible in your current scope.`;
          } else {
            nextActiveReviewId = rev.id;
            const sortedDrafts = [...rev.drafts].sort((a, b) => b.versionNumber - a.versionNumber);
            if (ref.action === 'download_previous_approved') {
              const approved = sortedDrafts.find((d) => d.approvalStatus === 'approved' || d.approvalStatus === 'not_required');
              if (!approved) {
                directResponseText = `No previously approved version exists for this quotation yet (latest version is **${sortedDrafts[0]?.draftCode ?? 'working draft'}** with status \`${sortedDrafts[0]?.approvalStatus ?? rev.status}\`).`;
              } else {
                directResponseText = `Found approved quotation **${approved.draftCode}** (v${approved.versionNumber}, PDF status: **${approved.pdfStatus}**). Use the download action below — no new version was created.`;
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  rev.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
              }
            } else if (ref.action === 'compare_previous') {
              if (sortedDrafts.length < 2) {
                directResponseText = `This quotation currently has ${sortedDrafts.length} saved version(s) (${sortedDrafts[0]?.draftCode ?? 'working review only'}), so there is no earlier saved version to compare yet.`;
              } else {
                const [curr, prev] = sortedDrafts;
                const currTotal = curr.totals?.grandTotal ?? '—';
                const prevTotal = prev.totals?.grandTotal ?? '—';
                directResponseText =
                  `Comparison between **${curr.draftCode} (v${curr.versionNumber})** and **${prev.draftCode} (v${prev.versionNumber})**:\n\n` +
                  `- **Total:** ${prev.totals?.currency ?? ''} ${prevTotal} → ${curr.totals?.currency ?? ''} ${currTotal}\n` +
                  `- **Approval:** ${prev.approvalStatus} → ${curr.approvalStatus}\n` +
                  `- **Template:** ${prev.templateId} → ${curr.templateId}`;
              }
            } else {
              const latestDraft = sortedDrafts[0] ?? null;
              workflowContract = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                rev.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId },
              );
              const totalDisplay = rev.totals?.grandTotal
                ? `${rev.totals.currency ?? ''} ${rev.totals.grandTotal}`.trim()
                : 'pending verification';
              directResponseText = latestDraft
                ? `Loaded quotation **${latestDraft.draftCode}** (v${latestDraft.versionNumber}${rev.buyerName ? ` · Buyer: **${rev.buyerName}**` : ''}) · **${rev.lines.length} line(s)** · Total: **${totalDisplay}** · Approval: **${latestDraft.approvalStatus}** · PDF: **${latestDraft.pdfStatus}**.`
                : `Loaded working quotation review (**r${rev.revision}**${rev.buyerName ? ` · Buyer: **${rev.buyerName}**` : ''}) · **${rev.lines.length} line(s)** · Total: **${totalDisplay}** · Status: **${rev.status}**.`;
            }
          }
        }
      }
    } else if (isStructuredQuoteLines && scope.actorId && scope.capabilities.includes('quotes.review')) {
      // Every bound SKU-quantity line is preserved and converted directly into a durable Quote Review!
      const commercialFacts = requirements.find((r) => r.commercialFacts)?.commercialFacts ?? null;
      const lineDiscountPct = commercialFacts?.discountPct ?? 0;
      const reviewLines = requirements.map((req, idx) => {
        const exec = reqResults[idx];
        const matched = exec?.displayedItems[0] ?? null;
        const skuRaw = req.entityRefs.find((e) => e.kind === 'sku_or_code' || e.kind === 'ordinal_ref')?.raw ?? req.rawText;
        const resolvedId = matched?.entityId ?? req.entityRefs.find((e) => e.resolvedEntityId)?.resolvedEntityId ?? null;
        const matchedKind = matched?.entityKind ?? exec?.supportedClaims[0]?.entityKind ?? 'product_variant';
        return {
          requirementText: req.rawText,
          requestedCode: skuRaw,
          entityId: resolvedId,
          itemCode: matched?.code ?? skuRaw,
          itemTitle: matched?.title ?? null,
          itemKind: (matchedKind === 'service_offering' ? 'service_offering' : 'product_variant') as
            | 'product_variant'
            | 'service_offering',
          requestedQuantity: req.quantity ?? null,
          quotedQuantity: req.quantity ?? null,
          unit: req.unit ?? null,
          location: 'default',
          discountPct: lineDiscountPct,
          excluded: false,
          excludedAcknowledged: false,
        };
      });

      const shippingCharge = requirements.find((r) => r.shippingCharges)?.shippingCharges ?? null;
      const freightCharge =
        commercialFacts?.freightMode
          ? {
              mode: commercialFacts.freightMode,
              amount: commercialFacts.freightAmount ?? (commercialFacts.freightMode === 'chargeable' ? shippingCharge : '0'),
              currency: commercialFacts.freightCurrency ?? 'INR',
              taxable: true,
              payer: 'buyer' as const,
            }
          : shippingCharge
            ? {
                mode: 'chargeable' as const,
                amount: shippingCharge,
                currency: 'INR',
                taxable: true,
                payer: 'buyer' as const,
              }
            : undefined;

      const buyerName = commercialFacts?.buyerName ?? requirements.find((r) => r.buyerName)?.buyerName ?? null;
      const buyerContactName =
        commercialFacts?.buyerContactName ?? requirements.find((r) => r.buyerContactName)?.buyerContactName ?? null;
      const buyerPhone = commercialFacts?.buyerPhone ?? requirements.find((r) => r.buyerPhone)?.buyerPhone ?? null;
      const buyerEmail = commercialFacts?.buyerEmail ?? requirements.find((r) => r.buyerEmail)?.buyerEmail ?? null;
      const buyerAddress = commercialFacts?.buyerAddress ?? requirements.find((r) => r.buyerAddress)?.buyerAddress ?? null;
      const buyerTaxId = commercialFacts?.buyerTaxId ?? requirements.find((r) => r.buyerTaxId)?.buyerTaxId ?? null;
      const buyerTaxIdPlaceholder =
        commercialFacts?.buyerTaxIdPlaceholder ?? requirements.find((r) => r.buyerTaxIdPlaceholder)?.buyerTaxIdPlaceholder ?? null;
      const combinedTotal = requirements.find((r) => r.combinedTotalAllocation)?.combinedTotalAllocation ?? null;

      const initialBuyerDetails: Record<string, string | null> = {};
      if (buyerContactName) initialBuyerDetails.contactName = buyerContactName;
      if (buyerPhone) initialBuyerDetails.phone = buyerPhone;
      if (buyerEmail) initialBuyerDetails.email = buyerEmail;
      if (buyerAddress) initialBuyerDetails.address = buyerAddress;
      if (buyerTaxId) initialBuyerDetails.taxId = buyerTaxId; // NEVER stores placeholder like XXXXXXXX as verified!

      const review = await this.quotations.createReview(ws, scope.actorId, scope.effectiveAudience, {
        threadId: ctx.threadId,
        audience: scope.effectiveAudience,
        buyerName,
        ...(Object.keys(initialBuyerDetails).length > 0 ? { buyerDetails: initialBuyerDetails } : {}),
        ...(freightCharge ? { freightCharge } : {}),
        lines: reviewLines,
        ...(commercialFacts?.paymentTerms
          ? {
              terms: {
                paymentTerms: commercialFacts.paymentTerms,
              },
            }
          : {}),
      });
      nextActiveReviewId = review.id;
      nextExplicitSelected = review.lines
        .filter((l) => Boolean(l.entityId))
        .map((l) => ({
          entityId: l.entityId!,
          entityKind: l.itemKind ?? 'product_variant',
          code: l.itemCode ?? '',
          title: l.itemTitle ?? l.requirementText,
          quantity: l.quotedQuantity,
          unit: l.unit,
        }));
      workflowContract = await this.workflows.computeContractForReview(
        ws,
        ctx.threadId,
        review.id,
        scope.effectiveAudience,
        scope.capabilities,
        { turnId: ctx.turnId },
      );

      const curCode = review.totals?.currency ?? freightCharge?.currency ?? 'INR';
      const totalAmt = review.totals?.grandTotal ?? review.totals?.subtotal ?? null;
      const taxSuffix = review.totals?.taxConfirmed ? ' incl. tax' : ' before tax';
      const freightNote =
        freightCharge?.mode === 'chargeable' && freightCharge.amount
          ? `Including ${formatBriefMoney(freightCharge.amount, freightCharge.currency ?? curCode)} shipping, `
          : freightCharge?.mode === 'included'
            ? 'With shipping included, '
            : freightCharge?.mode === 'waived'
              ? 'With shipping waived, '
              : '';
      const placeholderNote = buyerTaxIdPlaceholder
        ? ` (Note: \`${buyerTaxIdPlaceholder}\` looks like a placeholder and was not saved as a verified Tax ID.)`
        : '';

      const activeReviewLines = review.lines.filter((l) => !l.excluded);
      const blockingDecisions =
        (workflowContract.nextAction?.payload?.blockingDecisions as Array<{ code: string; message: string }> | undefined) ?? [];
      const hasCommercialBlockers = workflowContract.state === 'needs_decision' && blockingDecisions.length > 0;
      const hasMissingQty = activeReviewLines.some((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
      const stockAdvisories =
        (workflowContract.nextAction?.payload?.stockAdvisories as Array<{ note: string }> | undefined) ?? [];
      const hasStockAdvisory =
        stockAdvisories.length > 0 ||
        activeReviewLines.some(
          (l) =>
            l.itemKind === 'product_variant' &&
            (l.stockStatus === 'stale' ||
              l.stockStatus === 'insufficient' ||
              l.stockStatus === 'unverified' ||
              l.stockStatus === 'on_hand_only'),
        );

      const missingBuyer =
        workflowContract.nextAction?.kind === 'provide_quote_details'
          ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
          : [];
      const nextStepQuestion = hasCommercialBlockers
        ? `Before generating a PDF, please resolve: ${blockingDecisions.map((b) => b.message).join(' ')}`
        : workflowContract.nextAction?.kind === 'enter_quantities'
          ? combinedTotal
            ? `You asked for ${combinedTotal.total}${combinedTotal.unit ? ` ${combinedTotal.unit}` : ''} total across ${combinedTotal.skus.join(' and ')}. How many of each would you like to quote?`
            : 'Please enter the missing quantity for the line(s) below.'
          : missingBuyer.length === 1 && missingBuyer[0] === 'phone'
            ? "What's the client's phone number?"
            : missingBuyer.length === 1 && missingBuyer[0] === 'buyerName'
              ? "What's the client's name?"
              : missingBuyer.length >= 2
                ? "What's the client's name and phone number?"
                : workflowContract.state === 'review_ready'
                  ? review.lines.length === 1
                    ? 'Everything is ready — click **Generate draft PDF** below when you want to create the draft.'
                    : 'Review the details below and select **Generate Quotation PDF** when you’re ready.'
                  : 'Please resolve the highlighted item below to continue.';

      const totalIsDisplayable = Boolean(totalAmt) && Number(totalAmt) > 0 && !hasMissingQty && !hasCommercialBlockers;

      if (review.lines.length === 1) {
        const l0 = review.lines[0];
        const qtyPart = l0.quotedQuantity ? `${l0.quotedQuantity}${l0.unit ? ` ${l0.unit}` : ''} × ` : '';
        const itemLabel = l0.itemCode ?? l0.itemTitle ?? l0.requirementText;
        const forBuyer = buyerName ? ` for ${buyerName}` : '';
        const totalSentence = totalIsDisplayable
          ? `${freightNote}the total is ${formatBriefMoney(totalAmt, curCode)}${taxSuffix}.`
          : '';
        directResponseText = `I’ve added ${qtyPart}${itemLabel}${forBuyer}. ${totalSentence}${placeholderNote} ${nextStepQuestion}`
          .replace(/\s+/g, ' ')
          .trim();
      } else if (workflowContract.state === 'review_ready' && totalIsDisplayable) {
        const numericQtys = activeReviewLines.map((l) => Number(l.quotedQuantity ?? 0));
        const totalUnits = numericQtys.reduce((acc, n) => acc + n, 0);
        const allSameQty = numericQtys.length > 0 && numericQtys.every((n) => n === numericQtys[0]);
        const qtyPhrase = allSameQty
          ? `with ${activeReviewLines[0].quotedQuantity} of each item, ${totalUnits} units in total`
          : `with ${activeReviewLines.length} items (${totalUnits} units in total)`;
        const subtotalSentence = freightNote
          ? `${freightNote[0].toUpperCase()}${freightNote.slice(1)}the subtotal is **${formatBriefMoney(totalAmt, curCode)}**${taxSuffix}.`
          : `The subtotal is **${formatBriefMoney(totalAmt, curCode)}**${taxSuffix}.`;
        const availabilitySentence = hasStockAdvisory ? ' Availability still needs confirmation.' : '';
        directResponseText =
          `I’ve prepared the quotation${buyerName ? ` for **${buyerName}**` : ''} ${qtyPhrase}. ` +
          `${subtotalSentence}${availabilitySentence}${placeholderNote} ${nextStepQuestion}`;
      } else {
        const lineSummary = review.lines
          .map(
            (l) =>
              `- **${l.itemTitle ?? l.itemCode ?? l.requirementText}** (${l.itemCode ?? '—'}) · Qty: ${l.quotedQuantity ?? 'missing'}${l.unit ? ` ${l.unit}` : ''}${l.lineSubtotal && Number(l.lineSubtotal) > 0 ? ` · ${formatBriefMoney(l.lineSubtotal, l.currency ?? curCode)}` : ''}`,
          )
          .join('\n');
        const totalLine =
          totalIsDisplayable
            ? `\n\n${freightNote ? `${freightNote[0].toUpperCase()}${freightNote.slice(1)}` : ''}Subtotal: **${formatBriefMoney(totalAmt, curCode)}**${taxSuffix}.`
            : totalAmt && Number(totalAmt) > 0
              ? `\n\nPartial subtotal (resolved lines only): **${formatBriefMoney(totalAmt, curCode)}**${taxSuffix}.`
              : '';
        directResponseText = `I’ve added **${review.lines.length} items**${buyerName ? ` for **${buyerName}**` : ''}:\n\n${lineSummary}${totalLine}${placeholderNote}\n\n${nextStepQuestion}`;
      }
    } else if (isQuoteDiscovery) {
      // Phase 2: "Quote 10 air curtains, 2 metre models for Acme Corp, phone +91..."
      // Distinguish provider/search failure from genuine zero matches, and carry full commercial facts + quantity semantics!
      const req0 = requirements[0];
      const exec0 = reqResults[0];
      const hasSearchError = Boolean(
        exec0?.status === 'failed' ||
          exec0?.gaps.some((g) => g.kind === 'branch_error' || g.kind === 'incomplete_search'),
      );
      const matches = rawDisplayed.filter((d) => !d.entityKind || isSelectableCatalogKind(d.entityKind));
      if (hasSearchError && matches.length === 0) {
        directResponseText =
          'I could not complete the catalog search right now due to a temporary lookup error. Please retry in a moment or share the exact catalog code(s).';
      } else if (matches.length === 0) {
        directResponseText = `I kept your quotation request${req0.quantity ? ` (Qty: **${req0.quantity}${req0.unit ? ` ${req0.unit}` : ''}**)` : ''}, but I did not find verified catalog items matching all requested specifications. Please confirm the exact model code or relax a filter.`;
      } else {
        const wfId = this.workflows.newWorkflowId();
        const selectAction = await this.workflows.proposeAction(ws, {
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          reviewId: null,
          workflowId: wfId,
          kind: 'select_items',
          effectiveAudience: scope.effectiveAudience,
          revision: 1,
          dependencyVersion: 'v1',
          payload: {
            reason: 'quote_discovery_needs_model_selection',
            lineIds: [],
            allowedChoices: ['start_quote'],
            canSkip: true,
            requestedQuantity: req0.quantity ?? null,
            requestedUnit: req0.unit ?? null,
            quantityDistribution: req0.quantityDistribution ?? 'single_model',
            commercialFacts: req0.commercialFacts ?? null,
            items: matches.slice(0, 10).map((d) => ({
              entityId: d.entityId,
              code: d.code,
              title: d.title,
              priceAmount: d.priceAmount ?? null,
              currency: d.currency ?? null,
              basis: d.basis ?? null,
              defaultQuantity: req0.quantity ?? null,
              unit: req0.unit ?? null,
            })),
          },
        });
        workflowContract = {
          workflowId: wfId,
          reviewId: null,
          revision: 1,
          state: 'needs_selection',
          actionState: 'proposed',
          nextAction: selectAction,
        };
        const listLines = matches
          .slice(0, 8)
          .map((m, i) => `${i + 1}. **${m.title}** (\`${m.code}\`)${m.priceAmount ? ` — ${formatBriefMoney(m.priceAmount, m.currency)}` : ''}`)
          .join('\n');
        directResponseText =
          `I found **${matches.length}** verified option(s) matching your criteria for this quotation` +
          `${req0.quantity ? ` (requested quantity: **${req0.quantity}${req0.unit ? ` ${req0.unit}` : ''}**)` : ''}. Select which model(s) to include below:\n\n${listLines}`;
      }
    } else if (isPureQuoteStart) {
      const req0 = requirements[0];
      const cmd = req0.quoteEditCommand ?? null;
      if (cmd && ctx.memory.activeReviewId && scope.actorId && scope.capabilities.includes('quotes.review')) {
        const activeRev = await this.quotations
          .getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience, actorScope)
          .catch(() => null);
        if (activeRev) {
          if (cmd.kind === 'update_buyer_details') {
            const sparseBuyerDetails: Record<string, string | null> = {};
            const buyerReplaced = isGenuineBuyerReplacement(activeRev.buyerName, cmd.buyerName);
            if (buyerReplaced) {
              // When genuinely replacing the buyer with a different entity, clear stale unrelated contact details unless newly provided
              sparseBuyerDetails.contactName = cmd.buyerContactName ?? null;
              sparseBuyerDetails.phone = cmd.buyerPhone ?? null;
              sparseBuyerDetails.email = cmd.buyerEmail ?? null;
              sparseBuyerDetails.address = cmd.buyerAddress ?? null;
              sparseBuyerDetails.taxId = cmd.buyerTaxId ?? null;
            }
            if (cmd.buyerContactName) sparseBuyerDetails.contactName = cmd.buyerContactName;
            if (cmd.buyerPhone) sparseBuyerDetails.phone = cmd.buyerPhone;
            if (cmd.buyerEmail) sparseBuyerDetails.email = cmd.buyerEmail;
            if (cmd.buyerAddress) sparseBuyerDetails.address = cmd.buyerAddress;
            if (cmd.buyerTaxId) sparseBuyerDetails.taxId = cmd.buyerTaxId;

            const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
              expectedRevision: activeRev.revision,
              audience: scope.effectiveAudience,
              ...(cmd.buyerName ? { buyerName: cmd.buyerName } : {}),
              ...(Object.keys(sparseBuyerDetails).length > 0 ? { buyerDetails: sparseBuyerDetails } : {}),
            });
            workflowContract = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              updated.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId },
            );
            const stillMissing =
              workflowContract.nextAction?.kind === 'provide_quote_details'
                ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
                : [];
            const blockers =
              (workflowContract.nextAction?.payload?.blockingDecisions as Array<{ code: string; message: string }> | undefined) ?? [];

            if (workflowContract.state === 'needs_decision' && blockers.length > 0) {
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}, but the quotation still cannot be generated yet: ${blockers.map((b) => b.message).join(' ')}`;
            } else if (workflowContract.state === 'needs_quantities') {
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}. Please enter the remaining line quantities below.`;
            } else if (stillMissing.includes('buyerName')) {
              directResponseText = 'Saved the phone number. What’s the client’s name?';
            } else if (stillMissing.includes('phone')) {
              directResponseText = `Updated client name to **${updated.buyerName}**. What’s the client’s phone number?`;
            } else if (workflowContract.state === 'review_ready') {
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}. Your quotation is ready — select **Generate Quotation PDF** below when you're ready.`;
            } else {
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}. Continue with the remaining step below.`;
            }
          } else if (cmd.kind === 'update_quantity') {
            const activeUnexcluded = activeRev.lines.filter((l) => !l.excluded);
            if (cmd.allPendingQty && cmd.newQuantity) {
              const missingQtyLines = activeUnexcluded.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
              const targets = missingQtyLines.length > 0 ? missingQtyLines : activeUnexcluded;
              if (targets.length > 0) {
                const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                  expectedRevision: activeRev.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: targets.map((l) => ({
                    lineId: l.id,
                    quotedQuantity: cmd.newQuantity!,
                    unit: cmd.unit ?? l.unit,
                  })),
                });
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  updated.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
                const updTotal = formatBriefMoney(updated.totals?.grandTotal ?? updated.totals?.subtotal, updated.totals?.currency);
                const taxLabel = updated.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
                directResponseText =
                  parsed.language === 'hinglish' || parsed.language === 'hi'
                    ? `${targets.length} item(s) ki quantity **${cmd.newQuantity}** set kar di hai. Naya subtotal ${updated.totals?.taxConfirmed ? 'tax ke saath' : 'tax se pehle'} **${updTotal}** hai.`
                    : `Updated ${targets.length} item(s) to **${cmd.newQuantity}** each. The new subtotal is **${updTotal}** ${taxLabel}.`;
              }
            } else {
              const targetLine = cmd.targetOrdinal
                ? activeRev.lines.find((l) => l.ordinal === cmd.targetOrdinal)
                : cmd.targetCode
                  ? activeRev.lines.find((l) => {
                      const metaReqCode = typeof l.metadata?.requestedCode === 'string' ? l.metadata.requestedCode : null;
                      return (
                        l.itemCode?.toLowerCase() === cmd.targetCode!.toLowerCase() ||
                        metaReqCode?.toLowerCase() === cmd.targetCode!.toLowerCase()
                      );
                    })
                  : cmd.focusedLine
                    ? (ctx.memory.activeFocusLineId
                        ? activeUnexcluded.find((l) => l.id === ctx.memory.activeFocusLineId)
                        : activeUnexcluded.length === 1
                          ? activeUnexcluded[0]
                          : null)
                    : null;
              if (targetLine && cmd.newQuantity) {
                const prevQty = targetLine.quotedQuantity ?? targetLine.requestedQuantity ?? '—';
                const prevTotal = activeRev.totals?.grandTotal ?? activeRev.totals?.subtotal ?? null;
                const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                  expectedRevision: activeRev.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: [
                    {
                      lineId: targetLine.id,
                      quotedQuantity: cmd.newQuantity,
                      unit: cmd.unit ?? targetLine.unit,
                    },
                  ],
                });
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  updated.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
                const refreshedLine = updated.lines.find((l) => l.id === targetLine.id);
                const cur = updated.totals?.currency ?? refreshedLine?.currency ?? 'INR';
                const nextTotalAmt = updated.totals?.grandTotal ?? updated.totals?.subtotal ?? null;
                const codeLabel = targetLine.itemCode ?? targetLine.itemTitle ?? `Line #${targetLine.ordinal}`;
                if (parsed.language === 'hinglish' || parsed.language === 'hi') {
                  const taxPhrase = updated.totals?.taxConfirmed ? 'tax ke saath' : 'tax se pehle';
                  directResponseText = `${codeLabel} ki quantity ${prevQty} se ${cmd.newQuantity} kar di hai. Naya subtotal ${taxPhrase} ${formatBriefMoney(nextTotalAmt, cur)} hai.`;
                } else {
                  directResponseText =
                    `Updated **${codeLabel}** quantity **${prevQty} → ${cmd.newQuantity}**` +
                    `${updated.lines.length > 1 ? ` (other ${updated.lines.length - 1} line(s) preserved)` : ''}.\n` +
                    `- Line subtotal: ${formatBriefMoney(refreshedLine?.lineSubtotal, cur)}\n` +
                    `- Quotation total: ${formatBriefMoney(prevTotal, cur)} → **${formatBriefMoney(nextTotalAmt, cur)}**${updated.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}`;
                }
              } else if (cmd.focusedLine && activeUnexcluded.length > 1) {
                directResponseText = `Which line should I update to **${cmd.newQuantity}**? Reply with the item code or line number (1–${activeUnexcluded.length}).`;
              }
            }
          } else if (cmd.kind === 'apply_discount' && typeof cmd.discountPct === 'number') {
            const prevTotal = activeRev.totals?.grandTotal ?? '—';
            const activeLines = activeRev.lines.filter((l) => !l.excluded);
            const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
              expectedRevision: activeRev.revision,
              audience: scope.effectiveAudience,
              lineUpdates: activeLines.map((l) => ({
                lineId: l.id,
                discountPct: cmd.discountPct!,
              })),
            });
            workflowContract = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              updated.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId },
            );
            directResponseText =
              `Applied **${cmd.discountPct}% discount** across ${activeLines.length} active line(s) (revision r${activeRev.revision} → r${updated.revision}).\n` +
              `- Quotation total: ${updated.totals?.currency ?? ''} ${prevTotal} → **${updated.totals?.grandTotal ?? '—'}**`;
          } else if (cmd.kind === 'update_payment_terms' && cmd.paymentTerms) {
            const prevTerms = activeRev.terms?.paymentTerms ?? 'Not set';
            const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
              expectedRevision: activeRev.revision,
              audience: scope.effectiveAudience,
              terms: {
                ...activeRev.terms,
                paymentTerms: cmd.paymentTerms,
              },
            });
            workflowContract = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              updated.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId },
            );
            directResponseText = `Updated payment terms: **${prevTerms}** → **${cmd.paymentTerms}** (all ${updated.lines.length} line(s) preserved, revision r${updated.revision}).`;
          } else if (cmd.kind === 'update_freight' && cmd.freightMode) {
            const prevTotal = activeRev.totals?.grandTotal ?? '—';
            const existingDelivery = typeof activeRev.terms?.deliveryTerms === 'string' ? activeRev.terms.deliveryTerms : null;
            const cleanedDelivery =
              existingDelivery && /^Requested shipping \/ freight charges:/i.test(existingDelivery.trim())
                ? null
                : existingDelivery;
            const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
              expectedRevision: activeRev.revision,
              audience: scope.effectiveAudience,
              freightCharge: {
                mode: cmd.freightMode,
                amount: cmd.freightAmount ?? '0',
                currency: cmd.freightCurrency ?? 'INR',
                taxable: true,
                payer: 'buyer',
              },
              ...(cleanedDelivery !== existingDelivery
                ? {
                    terms: {
                      ...activeRev.terms,
                      deliveryTerms: cleanedDelivery ?? undefined,
                    },
                  }
                : {}),
            });
            workflowContract = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              updated.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId },
            );
            directResponseText =
              `Updated freight treatment to **${cmd.freightMode}**${cmd.freightMode === 'chargeable' ? ` (${cmd.freightCurrency ?? 'INR'} ${cmd.freightAmount})` : ''}.\n` +
              `- Quotation total: ${updated.totals?.currency ?? ''} ${prevTotal} → **${updated.totals?.grandTotal ?? '—'}**`;
          } else if (cmd.kind === 'replace_item' && cmd.targetCode && cmd.replacementCode) {
            const targetLine = activeRev.lines.find((l) => {
              const metaReqCode = typeof l.metadata?.requestedCode === 'string' ? l.metadata.requestedCode : null;
              return (
                l.itemCode?.toLowerCase() === cmd.targetCode!.toLowerCase() ||
                metaReqCode?.toLowerCase() === cmd.targetCode!.toLowerCase()
              );
            });
            if (!targetLine) {
              directResponseText = `Line with code **${cmd.targetCode}** was not found in the active quotation review. No lines were changed.`;
            } else {
              const lookup = await this.retrieval.bulkLookup(ws, {
                projection: scope.effectiveAudience,
                items: [{ query: cmd.replacementCode }],
              });
              const firstRes = lookup.results[0];
              const replacementHit =
                firstRes && firstRes.status === 'matched' && firstRes.entity
                  ? {
                      entityId: firstRes.entity.entityId,
                      code: firstRes.entity.code ?? cmd.replacementCode,
                      title: firstRes.entity.title ?? cmd.replacementCode,
                    }
                  : null;
              if (!replacementHit) {
                directResponseText = `Replacement code **${cmd.replacementCode}** could not be verified in your workspace catalog. Line #${targetLine.ordinal} (**${targetLine.itemCode}**) was left unchanged.`;
              } else {
                const prevCode = targetLine.itemCode ?? targetLine.requirementText;
                const prevTotal = activeRev.totals?.grandTotal ?? '—';
                const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                  expectedRevision: activeRev.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: [
                    {
                      lineId: targetLine.id,
                      entityId: replacementHit.entityId,
                      acceptSubstitution: {
                        proposedEntityId: replacementHit.entityId,
                        reason: 'explicit_chat_replace_command',
                      },
                    },
                  ],
                });
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  updated.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
                const refreshedLine = updated.lines.find((l) => l.id === targetLine.id);
                directResponseText =
                  `Replaced line #${targetLine.ordinal}: **${prevCode}** → **${refreshedLine?.itemCode ?? cmd.replacementCode}** (${refreshedLine?.itemTitle ?? replacementHit.title}) with live price & stock rechecked (all other ${updated.lines.length - 1} line(s) preserved).\n` +
                  `- Quotation total: ${updated.totals?.currency ?? ''} ${prevTotal} → **${updated.totals?.grandTotal ?? '—'}**`;
              }
            }
          }
        }
      } else if (req0.ordinalEdit && ctx.memory.activeReviewId && scope.actorId && scope.capabilities.includes('quotes.review')) {
        // Edit a single ordinal line directly on the active quote review without touching the other lines!
        const activeRev = await this.quotations.getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience).catch(() => null);
        const targetLine = activeRev?.lines.find((l) => l.ordinal === req0.ordinalEdit!.ordinal) ?? null;
        if (activeRev && targetLine) {
          const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
            expectedRevision: activeRev.revision,
            audience: scope.effectiveAudience,
            lineUpdates: [
              {
                lineId: targetLine.id,
                quotedQuantity: req0.ordinalEdit.newQuantity,
                unit: req0.ordinalEdit.unit ?? targetLine.unit,
              },
            ],
          });
          workflowContract = await this.workflows.computeContractForReview(
            ws,
            ctx.threadId,
            updated.id,
            scope.effectiveAudience,
            scope.capabilities,
            { turnId: ctx.turnId },
          );
          const refreshedLine = updated.lines.find((l) => l.id === targetLine.id);
          directResponseText = `Updated line #${targetLine.ordinal} (**${targetLine.itemCode ?? targetLine.itemTitle}**) to **${req0.ordinalEdit.newQuantity}** (preserving all other ${updated.lines.length - 1} line(s)). Updated line subtotal: ${refreshedLine?.currency ?? ''} ${refreshedLine?.lineSubtotal ?? '—'}.`;
        }
      }

      if (!directResponseText && ctx.memory.activeReviewId) {
        const activeRev = await this.quotations.getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience).catch(() => null);
        if (activeRev && activeRev.status !== 'CANCELLED') {
          workflowContract = await this.workflows.computeContractForReview(
            ws,
            ctx.threadId,
            activeRev.id,
            scope.effectiveAudience,
            scope.capabilities,
            { turnId: ctx.turnId },
          );
          directResponseText = `Resumed your active quotation review (${activeRev.lines.length} line(s), revision r${activeRev.revision}). Continue with the step below.`;
        }
      }

      if (!directResponseText) {
        const recentDisplayed = ctx.memory.displayedLists?.at(-1)?.items ?? [];
        if (recentDisplayed.length > 0) {
          const wfId = this.workflows.newWorkflowId();
          const selectAction = await this.workflows.proposeAction(ws, {
            threadId: ctx.threadId,
            turnId: ctx.turnId,
            reviewId: null,
            workflowId: wfId,
            kind: 'select_items',
            effectiveAudience: scope.effectiveAudience,
            revision: 1,
            dependencyVersion: 'v1',
            payload: {
              reason: 'quote_requires_item_selection',
              lineIds: [],
              allowedChoices: ['start_quote', 'upload_rfq'],
              canSkip: true,
              items: recentDisplayed.map((d) => ({
                entityId: d.entityId,
                code: d.code,
                title: d.title,
                priceAmount: d.priceAmount ?? null,
                currency: d.currency ?? null,
                basis: d.basis ?? null,
              })),
            },
          });
          workflowContract = {
            workflowId: wfId,
            reviewId: null,
            revision: 1,
            state: 'needs_selection',
            actionState: 'proposed',
            nextAction: selectAction,
          };
          directResponseText =
            'Yes — I can prepare a quotation. Select which of your recent options below you want to include (with quantities), or upload an RFQ file.';
        } else {
          nextPendingQuoteStart = true;
          directResponseText =
            'Yes. What would you like to quote? Send the products or services with quantities, or attach an RFQ.';
        }
      }
    }

    // Persist server-owned paginated ResultSession whenever discovery produced candidates (A07!)
    let activeSessionMeta: TurnResult['resultSession'] = null;
    const discoveryWithPool = reqResults.find((r) => (r.allEligibleCandidates?.length ?? 0) > 0);
    if (discoveryWithPool?.allEligibleCandidates && discoveryWithPool.allEligibleCandidates.length > 0) {
      const page1 = await this.resultSessions.createSession(ws, {
        threadId: ctx.threadId,
        actorUserId: scope.actorId,
        effectiveAudience: scope.effectiveAudience,
        requirementKey: discoveryWithPool.requirement.id,
        queryText: discoveryWithPool.requirement.normalizedQuery || discoveryWithPool.requirement.rawText,
        constraints: {
          predicates: discoveryWithPool.requirement.hardPredicates,
          exclusions: discoveryWithPool.requirement.exclusions,
        },
        candidates: discoveryWithPool.allEligibleCandidates,
        pageSize: 6,
      });
      activeSessionMeta = {
        sessionId: page1.sessionId,
        pageNumber: page1.pageNumber,
        totalEligible: page1.totalEligible,
        shownCount: page1.shownCount,
        remainingCount: page1.remainingCount,
        exhausted: page1.exhausted,
        nextCursor: page1.nextCursor,
        revision: page1.revision,
      };
    }

    // Exact decision-key suppression — only query DB when a clarification is actually pending!
    if (clarification && requirements.length === 1) {
      const settledDecisions = await this.database.withTenant(ws, (tx) =>
        q<{ decision_key: string; status: string }>(
          tx,
          sql`SELECT decision_key, status
              FROM conversation_decisions
              WHERE workspace_id = ${ws} AND thread_id = ${ctx.threadId} AND status IN ('answered','skipped')`,
        ),
      );
      const settledKeys = new Set(settledDecisions.map((d) => d.decision_key));
      if (settledKeys.has(`clarify:${requirements[0].id}`)) {
        clarification = null;
      }
    }

    const paginationNote =
      activeSessionMeta && activeSessionMeta.remainingCount > 0
        ? `Showing ${activeSessionMeta.shownCount} of ${activeSessionMeta.totalEligible} verified matches (${activeSessionMeta.remainingCount} more available — ask "show more" or "aur dikhao" to see the next page).`
        : null;

    // Load real workspace readiness when explaining capabilities or drafting emails
    const needsHelpReadiness =
      parsed.task === 'platform_help' || parsed.task === 'compose_email' || parsed.task === 'edit_draft';
    const workspaceHelp = needsHelpReadiness ? await this.loadWorkspaceHelpReadiness(ws, scope) : undefined;

    // Inspect attachment bytes read-only when summarizing files or extracting PO/document deadlines
    const scheduleReq = requirements.find((r) => r.intent.startsWith('schedule_') && r.schedulePlan);
    const needsAttachmentInspection =
      (parsed.task === 'attachment_summary' || Boolean(scheduleReq?.schedulePlan?.extractFromAttachment)) &&
      ctx.attachmentIds.length > 0;
    const attachmentSummaryData = needsAttachmentInspection
      ? await this.rfq.inspectAttachmentsForSummary(ws, scope.actorId, ctx.attachmentIds)
      : null;

    // Pre-execute read-only schedule queries outside write locks
    const scheduleReadOutcome =
      scheduleReq?.schedulePlan &&
      scheduleReq.schedulePlan.decision === 'read' &&
      this.scheduleOrchestrator &&
      scope.actorId
        ? await this.scheduleOrchestrator.executeReadPlan(
            ws,
            { userId: scope.actorId, capabilities: scope.capabilities },
            scheduleReq.schedulePlan,
            anchorNowUtc,
            ctx.memory.scheduleFocus ?? null,
          )
        : null;

    if (scheduleReadOutcome && parsed.task === 'schedule_read') {
      directResponseText = scheduleReadOutcome.answerText;
    }

    // Filter displayed catalog memory strictly to authorized sellable entity kinds
    const selectableDisplayed = rawDisplayed.filter(
      (item) => !item.entityKind || isSelectableCatalogKind(item.entityKind),
    );
    const shouldExposeBrowseList =
      parsed.task === 'catalog_browse' ||
      parsed.task === 'pagination' ||
      parsed.task === 'exact_lookup' ||
      parsed.task === 'compare_options';

    const displayedMemory: DisplayedItemMemory[] = shouldExposeBrowseList
      ? selectableDisplayed.slice(0, 12).map((item, idx) => ({
          ...item,
          ordinal: idx + 1,
          turnId: ctx.turnId,
        }))
      : [];
    const displayedEntityIds = displayedMemory.map((d) => d.entityId);

    // Build authoritative browseItems ONLY from genuine sellable items
    const preliminaryBrowseItems: BrowseCatalogItemView[] = displayedMemory.map((d) => {
      const claim = [...allSupported, ...allConditional].find(
        (c) => c.subjectId === d.entityId && (c.field === 'price' || c.field === 'service_rate'),
      );
      const anyEntityClaim = claim ?? [...allSupported, ...allConditional].find((c) => c.subjectId === d.entityId);
      const parsedNum = d.priceAmount ? Number(d.priceAmount) : null;
      const entityKind =
        d.entityKind ||
        anyEntityClaim?.entityKind ||
        (claim?.field === 'service_rate' ? 'service_offering' : 'product_variant');
      return {
        entityId: d.entityId,
        code: d.code,
        title: d.title,
        entityKind,
        unitPriceDisplay:
          claim?.typedValue ??
          (d.priceAmount ? `${d.currency === 'INR' ? '₹' : `${d.currency ?? ''} `}${d.priceAmount}` : null),
        unitPriceNumeric: parsedNum !== null && Number.isFinite(parsedNum) ? parsedNum : null,
        currency: d.currency ?? claim?.currency ?? null,
        unit: claim?.unit ?? null,
        basis: d.basis ?? claim?.basis ?? null,
        evidenceId: claim?.evidenceRefs[0]?.evidenceId ?? anyEntityClaim?.evidenceRefs[0]?.evidenceId ?? null,
        verdict: claim?.verdict === 'conditional' ? 'conditional' : 'supported',
      };
    });

    await emitEvent('progress', 'Verifying citations and drafting answer', { task: parsed.task });

    const rendered = await telemetry.measure('render_answer', () =>
      this.renderer.render({
        userMessage: ctx.message,
        language: parsed.language,
        effectiveAudience: scope.effectiveAudience,
        task: parsed.task,
        responseFormat: parsed.responseFormat,
        requirements,
        supportedClaims: allSupported,
        conditionalClaims: allConditional,
        gaps: allGaps,
        clarification,
        rfqSummary,
        paginationNote,
        aggregateProofs: allAggregateProofs,
        directResponseText,
        workspaceHelp,
        priorArtifact: ctx.memory.lastArtifact ?? null,
        attachmentSummaryData,
        browseItems: preliminaryBrowseItems,
        hasActiveWorkflow: Boolean(workflowContract),
        budget,
        telemetry,
      }),
    );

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

    // Core invariant: expose interactive browseItems ONLY when presentation explicitly enables select_for_quote
    // (or conservative legacy mode without presentation) and no active workflow step owns the selector.
    const catalogMode = rendered.presentation?.catalogMode;
    const visibleBrowseItems =
      !workflowContract &&
      preliminaryBrowseItems.length > 0 &&
      (catalogMode === undefined || catalogMode === 'select_for_quote')
        ? preliminaryBrowseItems.filter((item) => isSelectableCatalogKind(item.entityKind))
        : [];

    const isPureScheduleTurn = parsed.task === 'schedule_action' || parsed.task === 'schedule_read';
    const turnResult: TurnResult = {
      revision: ctx.revision,
      status: turnStatus,
      task: isPureScheduleTurn ? parsed.task : (rendered.presentation?.task ?? parsed.task),
      answerText: scheduleReadOutcome && isPureScheduleTurn ? scheduleReadOutcome.answerText : rendered.answerText,
      answerLanguage: parsed.language,
      presentation:
        scheduleReadOutcome && isPureScheduleTurn
          ? {
              version: 1,
              task: parsed.task,
              language: parsed.language,
              catalogMode: 'none',
              blocks: scheduleReadOutcome.blocks,
            }
          : rendered.presentation,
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
      displayedEntityIds: isPureScheduleTurn || catalogMode === 'none' ? [] : displayedEntityIds,
      rfqJobId,
      sourceVersions: [...allSourceVersions],
      resultSession: isPureScheduleTurn ? null : activeSessionMeta,
      workflow: isPureScheduleTurn ? null : workflowContract,
      browseItems: !isPureScheduleTurn && visibleBrowseItems.length > 0 ? visibleBrowseItems : undefined,
      aggregateProofs: !isPureScheduleTurn && allAggregateProofs.length > 0 ? allAggregateProofs : undefined,
      policyVersion: rendered.policyVersion,
    };

    // Update thread memory:
    //  - Preserve active email draft / artifact across side-detours like platform_help or clarification!
    //  - Keep displayedLists purely for sellable catalog browsing turns!
    const inferredCategoryLabel =
      discoveryWithPool?.requirement.normalizedQuery ||
      allAggregateProofs[0]?.categoryFilter ||
      ctx.memory.activeCategoryLabel ||
      null;

    const emailBlock = rendered.presentation?.blocks.find((b) => b.type === 'email_draft');
    const compareBlock = rendered.presentation?.blocks.find((b) => b.type === 'comparison_table');
    const referencedFromClaims = [...allSupported, ...allConditional]
      .filter((c) => Boolean(c.subjectId))
      .reduce<ThreadArtifactMemory['referencedEntities']>((acc, c) => {
        if (!c.subjectId || acc.some((x) => x.entityId === c.subjectId)) return acc;
        acc.push({
          entityId: c.subjectId,
          entityKind: c.entityKind ?? 'product_variant',
          code: c.subjectCode ?? '',
          title: c.subjectTitle ?? c.subjectCode ?? 'Item',
          priceText: c.field === 'price' || c.field === 'service_rate' ? c.typedValue : null,
          unit: c.unit,
        });
        return acc;
      }, [])
      .slice(0, 12);

    let nextLastArtifact: ThreadArtifactMemory | null = ctx.memory.lastArtifact ?? null;
    if (emailBlock && emailBlock.type === 'email_draft') {
      nextLastArtifact = {
        kind: 'email_draft',
        revision: ctx.revision,
        turnId: ctx.turnId,
        subject: emailBlock.subject,
        recipient: emailBlock.recipient,
        tone: emailBlock.toneLabel ?? null,
        language: emailBlock.language,
        hasTable: Boolean(emailBlock.inlineTable),
        content: emailBlock.copyText,
        emailDraft: {
          recipient: emailBlock.recipient,
          subject: emailBlock.subject,
          toneLabel: emailBlock.toneLabel ?? null,
          greeting: emailBlock.greeting,
          paragraphs: emailBlock.paragraphs,
          inlineTable: emailBlock.inlineTable ?? null,
          closing: emailBlock.closing,
          signOff: emailBlock.signOff,
          copyText: emailBlock.copyText,
        },
        referencedEntities: referencedFromClaims.length
          ? referencedFromClaims
          : ctx.memory.lastArtifact?.referencedEntities ?? [],
      };
    } else if (compareBlock) {
      nextLastArtifact = {
        kind: 'comparison',
        revision: ctx.revision,
        turnId: ctx.turnId,
        title: parsed.task,
        language: parsed.language,
        hasTable: true,
        content: rendered.answerText.slice(0, 3500),
        emailDraft: null,
        referencedEntities: referencedFromClaims,
      };
    } else if (parsed.task === 'attachment_summary') {
      nextLastArtifact = {
        kind: 'summary',
        revision: ctx.revision,
        turnId: ctx.turnId,
        language: parsed.language,
        content: rendered.answerText.slice(0, 3500),
        emailDraft: null,
        referencedEntities: [],
      };
    }

    const nextRecentTurns = [
      ...(ctx.memory.recentTurns ?? []).slice(-3),
      {
        turnId: ctx.turnId,
        task: turnResult.task,
        messageText: ctx.message.slice(0, 300),
        answerSummary: rendered.answerText.slice(0, 350),
        language: parsed.language,
      },
    ];

    const shouldAppendDisplayedList =
      displayedMemory.length > 0 &&
      (parsed.task === 'catalog_browse' || parsed.task === 'pagination' || parsed.task === 'exact_lookup' || parsed.task === 'compare_options') &&
      !parsed.responseFormat.namesOnly &&
      parsed.responseFormat.maxLines !== 1;

    const nextMemory: ThreadMemoryState = {
      displayedLists: shouldAppendDisplayedList
        ? [
            ...(ctx.memory.displayedLists ?? []).slice(-3),
            {
              turnId: ctx.turnId,
              label: ctx.message.slice(0, 50),
              categoryLabel: inferredCategoryLabel,
              items: displayedMemory,
            },
          ]
        : ctx.memory.displayedLists ?? [],
      explicitSelectedItems: nextExplicitSelected,
      selectedEntityId: ctx.memory.selectedEntityId ?? null,
      selectedCode: ctx.memory.selectedCode ?? null,
      selectedTitle: ctx.memory.selectedTitle ?? null,
      activeCategoryLabel: inferredCategoryLabel,
      activeResultSessionId: activeSessionMeta?.sessionId ?? ctx.memory.activeResultSessionId ?? null,
      activeWorkflowId: workflowContract?.workflowId ?? ctx.memory.activeWorkflowId ?? null,
      activeReviewId: nextActiveReviewId,
      pendingQuoteStart: nextPendingQuoteStart,
      lastPendingActionId: workflowContract?.nextAction?.id ?? ctx.memory.lastPendingActionId ?? null,
      lastPendingActionKind: workflowContract?.nextAction?.kind ?? ctx.memory.lastPendingActionKind ?? null,
      lastTask: (turnResult.task ?? parsed.task) as TurnTask,
      lastTopic: ctx.message.slice(0, 80),
      lastArtifact: nextLastArtifact,
      scheduleFocus: scheduleReadOutcome?.nextScheduleFocus ?? ctx.memory.scheduleFocus ?? null,
      recentTurns: nextRecentTurns,
      activeConstraints: parsed.updatedConstraints ?? ctx.memory.activeConstraints,
    };

    const latencyMs = Date.now() - startedAt;

    await emitEvent('completed', turnStatus === 'completed' ? 'Answer verified' : 'Partial answer ready', {
      status: turnStatus,
      revision: ctx.revision,
      supportedClaims: allSupported.length,
      gaps: allGaps.length,
    });

    // Persist requirement outcomes, turn result, thread memory (with CAS), redacted retrieval_traces, and ordered events atomically
    const persistedRow = await this.database.withTenant(
      ws,
      async (tx) => {
        if (isFastSinglePass) {
          await persistRequirementSlots(tx);
        }
        if (reqResults.length > 0) {
          const reqUpdatesJson = JSON.stringify(
            reqResults.map((r) => ({
              requirement_id: r.requirement.id,
              status: r.status,
              route_outcomes: r.branchOutcomes,
              claims: [...r.supportedClaims, ...r.conditionalClaims],
              gaps: r.gaps,
              coverage: {
                supported: r.supportedClaims.length,
                conditional: r.conditionalClaims.length,
                gaps: r.gaps.length,
                recoveryReason: r.recoveryReason,
              },
              clarification: r.clarification,
            })),
          );
          await tx.execute(sql`
            UPDATE conversation_turn_requirements r
            SET status = x.status,
                route_outcomes = x.route_outcomes,
                claims = x.claims,
                gaps = x.gaps,
                coverage = x.coverage,
                clarification = x.clarification,
                updated_at = now()
            FROM jsonb_to_recordset(${reqUpdatesJson}::jsonb) AS x(
              requirement_id text, status text, route_outcomes jsonb, claims jsonb,
              gaps jsonb, coverage jsonb, clarification text
            )
            WHERE r.workspace_id = ${ws} AND r.turn_id = ${ctx.turnId}
              AND r.revision = ${ctx.revision} AND r.requirement_id = x.requirement_id`);
        }

        // Guard: when a turn will commit schedule writes or proposals, lock the turn row first
        // and verify it has NOT been cancelled before executing schedule mutations in the same tx.
        const hasScheduleMutation = Boolean(
          scheduleReq?.schedulePlan &&
            scheduleReq.schedulePlan.decision !== 'read' &&
            scheduleReq.schedulePlan.decision !== 'suppress' &&
            this.scheduleOrchestrator &&
            scope.actorId,
        );
        const hasDocMilestoneProposal = Boolean(
          !hasScheduleMutation &&
            parsed.task === 'attachment_summary' &&
            attachmentSummaryData &&
            attachmentSummaryData.files.length > 0 &&
            this.scheduleOrchestrator &&
            scope.actorId,
        );

        if (hasScheduleMutation || hasDocMilestoneProposal) {
          const activeTurnLock = await one<{ id: string }>(
            tx,
            sql`SELECT id FROM conversation_turns
                WHERE workspace_id = ${ws} AND id = ${ctx.turnId}
                  AND cancelled_at IS NULL AND status IN ('running', 'processing', 'queued')
                FOR UPDATE`,
          );
          if (!activeTurnLock) {
            return null;
          }
        }

        // Execute schedule write / proposal / document milestone extraction atomically inside this guarded tx
        if (hasScheduleMutation && scheduleReq?.schedulePlan && this.scheduleOrchestrator && scope.actorId) {
          const attPassages = (attachmentSummaryData?.files ?? []).map((f, idx) => ({
            fileName: f.fileName,
            documentId: ctx.attachmentIds[idx] ?? f.fileName,
            passages: f.previewLines.map((line, lIdx) => ({
              text: line,
              locator: `${f.fileName} line ${lIdx + 1}`,
            })),
          }));
          const schedRes = await this.scheduleOrchestrator.executeActionPlanInTx(
            tx,
            ws,
            { userId: scope.actorId, capabilities: scope.capabilities },
            {
              threadId: ctx.threadId,
              turnId: ctx.turnId,
              requestId: ctx.requestId,
              language: parsed.language,
              nowUtc: anchorNowUtc,
              prevFocus: nextMemory.scheduleFocus ?? null,
              attachmentPassages: attPassages,
            },
            scheduleReq.schedulePlan,
          );
          nextMemory.scheduleFocus = schedRes.nextScheduleFocus;

          if (parsed.task === 'schedule_action') {
            turnResult.answerText = schedRes.answerText;
            turnResult.presentation = {
              version: 1,
              task: 'schedule_action',
              language: parsed.language,
              catalogMode: 'none',
              blocks: schedRes.blocks,
            };
            rendered.answerText = schedRes.answerText;
          } else if (parsed.task === 'schedule_mixed') {
            // Preserve the primary quote/catalog reply & append the independent schedule outcome separately!
            turnResult.answerText = `${turnResult.answerText}\n\n${schedRes.answerText}`;
            rendered.answerText = turnResult.answerText;
            const existingBlocks = turnResult.presentation?.blocks ?? [{ type: 'paragraph', markdown: rendered.answerText }];
            turnResult.presentation = {
              version: 1,
              task: 'schedule_mixed',
              language: parsed.language,
              catalogMode: turnResult.presentation?.catalogMode ?? 'none',
              blocks: [...existingBlocks, ...schedRes.blocks],
            };
          }
        } else if (
          parsed.task === 'attachment_summary' &&
          attachmentSummaryData &&
          attachmentSummaryData.files.length > 0 &&
          this.scheduleOrchestrator &&
          scope.actorId
        ) {
          // Proactive document deadline suggestion (gated by all 6 gates + user preferences)
          const attPassages = attachmentSummaryData.files.map((f, idx) => ({
            fileName: f.fileName,
            documentId: ctx.attachmentIds[idx] ?? f.fileName,
            passages: f.previewLines.map((line, lIdx) => ({
              text: line,
              locator: `${f.fileName} line ${lIdx + 1}`,
            })),
          }));
          const docProp = await this.scheduleOrchestrator.evaluateProactiveDocumentSuggestionInTx(
            tx,
            ws,
            { userId: scope.actorId, capabilities: scope.capabilities },
            {
              threadId: ctx.threadId,
              turnId: ctx.turnId,
              nowUtc: anchorNowUtc,
              files: attPassages,
            },
          );
          if (docProp) {
            nextMemory.scheduleFocus = {
              ...(nextMemory.scheduleFocus ?? {}),
              activeProposalId: docProp.proposalId,
              activeProposalTurnId: ctx.turnId,
            };
            const existingBlocks = turnResult.presentation?.blocks ?? [{ type: 'paragraph', markdown: turnResult.answerText }];
            turnResult.presentation = {
              version: 1,
              task: turnResult.presentation?.task ?? parsed.task,
              language: parsed.language,
              catalogMode: turnResult.presentation?.catalogMode ?? 'none',
              blocks: [...existingBlocks, docProp.block],
            };
          }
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
                AND status IN ('running', 'processing', 'queued')
              RETURNING id, thread_id, parent_turn_id, turn_ordinal, request_id, channel, requested_audience, effective_audience,
                        message_text, attachment_ids, status, revision, answer_text, answer_language, displayed_entity_ids,
                        result_payload, error_code, error_message, created_at, completed_at`,
        );

        // If turn was cancelled or superseded while executing, do not overwrite thread memory!
        if (!updatedTurn) {
          return null;
        }

        // Compare-and-set on active_revision when expectedActiveRevision is known so a late turn never clobbers newer memory
        const threadCasClause =
          ctx.expectedActiveRevision !== undefined
            ? sql`AND active_revision = ${ctx.expectedActiveRevision}`
            : sql``;
        const updatedThread = await one<{ id: string }>(
          tx,
          sql`UPDATE conversation_threads
              SET memory_state = ${jsonb(nextMemory)},
                  summary_json = ${jsonb({
                    lastTurnId: ctx.turnId,
                    activeConstraints: nextMemory.activeConstraints ?? {},
                    selectedCode: nextMemory.selectedCode ?? null,
                    activeResultSessionId: nextMemory.activeResultSessionId ?? null,
                    rfqJobId,
                    updatedAt: new Date().toISOString(),
                  })},
                  summary_revision = summary_revision + 1,
                  summary_through_ordinal = GREATEST(summary_through_ordinal, COALESCE(${updatedTurn.turn_ordinal}, 1)),
                  active_revision = active_revision + 1,
                  updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${ctx.threadId} ${threadCasClause}
              RETURNING id`,
        );
        if (!updatedThread && ctx.expectedActiveRevision !== undefined) {
          this.logger.warn(
            { workspace: redact(ws), thread: redact(ctx.threadId), turn: redact(ctx.turnId) },
            'Thread active_revision advanced concurrently; preserving newer thread memory while keeping turn result',
          );
        }

        await tx.execute(sql`
          UPDATE conversation_idempotency_keys
          SET status = ${turnStatus === 'failed' ? 'failed' : 'completed'}, updated_at = now()
          WHERE workspace_id = ${ws} AND operation = 'submit_turn' AND request_id = ${ctx.requestId}`);

        const tel = telemetry.summary();
        await tx.execute(sql`
          INSERT INTO retrieval_traces (
            workspace_id, request_id, turn_id, channel, effective_audience, routes_json,
            source_versions, candidate_counts, recovery_reason, latency_ms, token_usage
          ) VALUES (
            ${ws}, ${ctx.requestId}, ${ctx.turnId}, ${scope.channel}, ${scope.effectiveAudience},
            ${jsonb(allBranches)}, ${jsonb([...allSourceVersions])},
            ${jsonb({ supported: allSupported.length, conditional: allConditional.length, gaps: allGaps.length, displayed: displayedEntityIds.length })},
            ${reqResults.find((r) => r.recoveryReason)?.recoveryReason ?? tel.fallbackReason},
            ${latencyMs},
            ${jsonb({
              usedSynthesis: rendered.usedSynthesis,
              validationViolations: rendered.validationViolations.length,
              policyVersion: rendered.policyVersion,
              modelUsed: rendered.modelUsed,
              promptTokens: tel.promptTokens,
              completionTokens: tel.completionTokens,
              estimatedCostUsd: tel.estimatedCostUsd,
              ttftMs: tel.ttftMs,
              totalDurationMs: tel.totalDurationMs,
              correlationId: tel.correlationId,
            })}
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

  async getTurn(
    ws: string,
    turnId: string,
    effectiveAudience: Audience,
    actor?: ConversationActorScope,
  ): Promise<PersistedTurnView> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        thread_id: string;
        thread_created_by: string | null;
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
        sql`SELECT ct.id, ct.thread_id, t.created_by AS thread_created_by, ct.parent_turn_id, ct.turn_ordinal,
                   ct.request_id, ct.channel, ct.requested_audience, ct.effective_audience,
                   ct.message_text, ct.attachment_ids, ct.status, ct.revision, ct.answer_text, ct.answer_language,
                   ct.displayed_entity_ids, ct.result_payload, ct.error_code, ct.error_message, ct.created_at, ct.completed_at
            FROM conversation_turns ct
            INNER JOIN conversation_threads t ON t.workspace_id = ct.workspace_id AND t.id = ct.thread_id AND t.archived_at IS NULL
            WHERE ct.workspace_id = ${ws} AND ct.id = ${turnId}`,
      ),
    );
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
    if (actor && !actor.canViewAll && row.thread_created_by !== actor.userId) {
      throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
    }
    if (effectiveAudience === 'buyer' && row.effective_audience === 'internal') {
      throw apiError(HttpStatus.FORBIDDEN, 'internal_turn_denied', 'Your role cannot open an internal-audience turn.');
    }
    return this.toTurnView(row);
  }

  async listTurnEvents(
    ws: string,
    turnId: string,
    effectiveAudience: Audience,
    afterSeq = 0,
    actor?: ConversationActorScope,
  ) {
    const snap = await this.getTurnEventsSnapshot(ws, turnId, effectiveAudience, afterSeq, actor);
    return snap.events;
  }

  async getTurnEventsSnapshot(
    ws: string,
    turnId: string,
    effectiveAudience: Audience,
    afterSeq = 0,
    actor?: ConversationActorScope,
  ) {
    const turn = await this.getTurn(ws, turnId, effectiveAudience, actor);
    const events = await this.database.withTenant(ws, (tx) =>
      q<{ seq: number; event_type: string; label: string; payload: Record<string, unknown>; created_at: string }>(
        tx,
        sql`SELECT seq, event_type, label, payload, created_at
            FROM conversation_turn_events
            WHERE workspace_id = ${ws} AND turn_id = ${turnId} AND seq > ${afterSeq}
            ORDER BY seq ASC
            LIMIT 200`,
      ),
    );
    return { turn, events };
  }

  async cancelTurn(ws: string, userId: string, turnId: string, canViewAll = false) {
    const turnOwner = await this.database.withTenant(ws, (tx) =>
      one<{ created_by: string | null }>(
        tx,
        sql`SELECT t.created_by
            FROM conversation_turns ct
            INNER JOIN conversation_threads t ON t.workspace_id = ct.workspace_id AND t.id = ct.thread_id AND t.archived_at IS NULL
            WHERE ct.workspace_id = ${ws} AND ct.id = ${turnId}`,
      ),
    );
    if (!turnOwner) throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
    if (turnOwner.created_by !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'thread_read_only',
          'You have read-only visibility into teammate conversations.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
    }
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
    const actor: ConversationActorScope | undefined = scope.actorId
      ? { userId: scope.actorId, canViewAll: scope.capabilities.includes('conversations.view_all') }
      : undefined;
    const existing = await this.getTurn(scope.workspaceId, turnId, scope.effectiveAudience, actor);
    await assertConversationThreadAccess(this.database, scope.workspaceId, existing.threadId, actor, 'write');
    const thread = await this.database.withTenant(scope.workspaceId, (tx) =>
      one<{ memory_state: ThreadMemoryState }>(
        tx,
        sql`SELECT memory_state FROM conversation_threads WHERE workspace_id = ${scope.workspaceId} AND id = ${existing.threadId}`,
      ),
    );

    // Load previously verified requirement outcomes so selective retry preserves them without re-executing!
    const existingResultsByReqId = new Map<string, RequirementExecutionResult>();
    if (existing.result) {
      for (const req of existing.result.requirements) {
        const reqClaims = existing.result.supportedClaims.filter((c) => c.requirementId === req.id);
        const reqCond = existing.result.conditionalClaims.filter((c) => c.requirementId === req.id);
        const reqGaps = existing.result.gaps.filter((g) => g.requirementId === req.id);
        const reqBranches = existing.result.branchOutcomes.filter((b) => b.requirementId === req.id);
        const failedOrRetryable = reqGaps.some((g) => g.retryable) || reqBranches.some((b) => b.status === 'error');
        if (!failedOrRetryable && reqClaims.length > 0) {
          existingResultsByReqId.set(req.id, {
            requirement: req,
            status: 'verified',
            branchOutcomes: reqBranches,
            supportedClaims: reqClaims,
            conditionalClaims: reqCond,
            gaps: reqGaps,
            clarification: null,
            actions: [],
            displayedItems: [],
            sourceVersions: existing.result.sourceVersions,
            recoveryReason: null,
          });
        }
      }
    }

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
      onlyRequirementIds: requirementIds?.length
        ? new Set(requirementIds)
        : existingResultsByReqId.size > 0
          ? new Set(
              (existing.result?.requirements ?? [])
                .map((r) => r.id)
                .filter((id) => !existingResultsByReqId.has(id)),
            )
          : undefined,
      existingResultsByReqId,
    });
  }

  /** Record an explicit user answer or skip for a pending decision/question (A12). */
  async recordThreadDecision(
    ws: string,
    actorUserId: string,
    threadId: string,
    input: {
      decisionKey: string;
      requirementId: string;
      fieldKey: string;
      scopeKey?: string;
      status: 'answered' | 'skipped';
      value?: unknown;
      dependencyVersion?: string;
    },
    canViewAll = false,
  ) {
    await assertConversationThreadAccess(this.database, ws, threadId, { userId: actorUserId, canViewAll }, 'write');
    return this.database.withTenant(
      ws,
      async (tx) => {
        const saved = await one<{ id: string; decision_key: string; status: string; value_json: unknown }>(
          tx,
          sql`INSERT INTO conversation_decisions (
                workspace_id, thread_id, requirement_id, decision_key, field_key, scope_key,
                status, value_json, provenance_json, dependency_version, created_by
              ) VALUES (
                ${ws}, ${threadId}, ${input.requirementId}, ${input.decisionKey}, ${input.fieldKey},
                ${input.scopeKey ?? 'thread'}, ${input.status}, ${jsonb(input.value ?? null)},
                ${jsonb({ actorUserId, recordedAt: new Date().toISOString() })},
                ${input.dependencyVersion ?? '1'}, ${actorUserId}
              )
              ON CONFLICT (workspace_id, thread_id, decision_key) DO UPDATE SET
                previous_value_json = conversation_decisions.value_json,
                status = EXCLUDED.status,
                value_json = EXCLUDED.value_json,
                provenance_json = EXCLUDED.provenance_json,
                dependency_version = EXCLUDED.dependency_version,
                updated_at = now()
              RETURNING id, decision_key, status, value_json`,
        );
        return saved!;
      },
      { userId: actorUserId },
    );
  }

  async listThreadDecisions(ws: string, threadId: string, actor?: ConversationActorScope) {
    await assertConversationThreadAccess(this.database, ws, threadId, actor, 'read');
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        decision_key: string;
        requirement_id: string;
        field_key: string;
        scope_key: string;
        status: string;
        value_json: unknown;
        previous_value_json: unknown;
        updated_at: string;
      }>(
        tx,
        sql`SELECT id, decision_key, requirement_id, field_key, scope_key, status, value_json, previous_value_json, updated_at
            FROM conversation_decisions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId}
            ORDER BY updated_at DESC`,
      ),
    );
  }

  /**
   * Internal-to-buyer draft reconstruction:
   * Never copies an internal turn's text or notes into a buyer draft. Re-runs
   * retrieval & claim verification strictly under `effectiveAudience = 'buyer'`
   * so only buyer-visible evidence can appear in the draft.
   */
  async buildBuyerSafeDraftFromTurn(scope: TrustedScope, turnId: string) {
    const actor: ConversationActorScope | undefined = scope.actorId
      ? { userId: scope.actorId, canViewAll: scope.capabilities.includes('conversations.view_all') }
      : undefined;
    const sourceTurn = await this.getTurn(scope.workspaceId, turnId, scope.effectiveAudience, actor);
    await assertConversationThreadAccess(this.database, scope.workspaceId, sourceTurn.threadId, actor, 'write');
    const threadRow = await this.database.withTenant(scope.workspaceId, (tx) =>
      one<{ memory_state: ThreadMemoryState }>(
        tx,
        sql`SELECT memory_state FROM conversation_threads WHERE workspace_id = ${scope.workspaceId} AND id = ${sourceTurn.threadId}`,
      ),
    );
    const buyerScope: TrustedScope = {
      ...scope,
      effectiveAudience: 'buyer',
    };
    const parsed = await this.parser.parseTurn(sourceTurn.messageText, [], threadRow?.memory_state ?? {});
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
      task: parsed.task,
      responseFormat: parsed.responseFormat,
      requirements: parsed.requirements,
      supportedClaims: supported,
      conditionalClaims: conditional,
      gaps,
      clarification: results.find((r) => r.clarification)?.clarification ?? null,
      priorArtifact: threadRow?.memory_state?.lastArtifact ?? null,
    });
    return {
      sourceTurnId: turnId,
      effectiveAudience: 'buyer' as const,
      draftText: rendered.answerText,
      presentation: rendered.presentation,
      supportedClaims: supported,
      conditionalClaims: conditional,
      gaps,
      requiresHumanApprovalBeforeSend: true,
    };
  }

  private async loadWorkspaceHelpReadiness(ws: string, scope: TrustedScope): Promise<WorkspaceHelpReadiness> {
    const cached = this.helpReadinessCache.get(ws);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return {
        workspaceId: ws,
        companyName: cached.name,
        businessType: cached.businessType,
        companyInfoReady: cached.companyInfoReady,
        catalogReady: cached.catalogReady,
        policiesReady: cached.policiesReady,
        taxConfigured: cached.taxConfigured,
        canReadKnowledge: scope.capabilities.includes('knowledge.read'),
        canReviewQuotes: scope.capabilities.includes('quotes.review'),
        canApproveQuotes: scope.capabilities.includes('quotes.approve'),
        emailDeliveryConnected: false,
        schedulesBackendActive: Boolean(this.scheduleOrchestrator),
        canManageSchedules: scope.capabilities.includes('schedules.manage_own'),
        inAppRemindersActive: Boolean(this.scheduleOrchestrator),
        externalCalendarSyncConnected: false,
      };
    }
    try {
      const snap = await this.database.withTenant(ws, async (tx) => {
        const row = await one<{
          name: string | null;
          business_type: 'product' | 'service' | 'hybrid' | null;
          company_ready: boolean;
          catalog_ready: boolean;
          policies_ready: boolean;
          tax_configured: boolean;
        }>(
          tx,
          sql`SELECT
                w.name,
                w.business_type,
                EXISTS (SELECT 1 FROM knowledge_sources s WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL AND s.active_version_id IS NOT NULL AND s.category_slug = 'company-info') AS company_ready,
                EXISTS (SELECT 1 FROM knowledge_sources s WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL AND s.active_version_id IS NOT NULL AND s.category_slug = 'products-services') AS catalog_ready,
                EXISTS (SELECT 1 FROM knowledge_sources s WHERE s.workspace_id = ${ws} AND s.deleted_at IS NULL AND s.active_version_id IS NOT NULL AND s.category_slug = 'policies-sla') AS policies_ready,
                COALESCE((SELECT t.configured FROM workspace_tax_settings t WHERE t.workspace_id = ${ws} LIMIT 1), false) AS tax_configured
              FROM workspaces w
              WHERE w.id = ${ws}`,
        );
        return {
          name: row?.name ?? 'your workspace',
          businessType: row?.business_type ?? null,
          companyInfoReady: Boolean(row?.company_ready),
          catalogReady: Boolean(row?.catalog_ready),
          policiesReady: Boolean(row?.policies_ready),
          taxConfigured: Boolean(row?.tax_configured),
        };
      });
      if (this.helpReadinessCache.size > 200) {
        const first = this.helpReadinessCache.keys().next().value;
        if (first) this.helpReadinessCache.delete(first);
      }
      this.helpReadinessCache.set(ws, { ...snap, expiresAt: now + 30_000 });
      return {
        workspaceId: ws,
        companyName: snap.name,
        businessType: snap.businessType,
        companyInfoReady: snap.companyInfoReady,
        catalogReady: snap.catalogReady,
        policiesReady: snap.policiesReady,
        taxConfigured: snap.taxConfigured,
        canReadKnowledge: scope.capabilities.includes('knowledge.read'),
        canReviewQuotes: scope.capabilities.includes('quotes.review'),
        canApproveQuotes: scope.capabilities.includes('quotes.approve'),
        emailDeliveryConnected: false,
        schedulesBackendActive: Boolean(this.scheduleOrchestrator),
        canManageSchedules: scope.capabilities.includes('schedules.manage_own'),
        inAppRemindersActive: Boolean(this.scheduleOrchestrator),
        externalCalendarSyncConnected: false,
      };
    } catch {
      return {
        workspaceId: ws,
        companyName: 'your workspace',
        businessType: null,
        companyInfoReady: false,
        catalogReady: false,
        policiesReady: false,
        taxConfigured: false,
        canReadKnowledge: scope.capabilities.includes('knowledge.read'),
        canReviewQuotes: scope.capabilities.includes('quotes.review'),
        canApproveQuotes: scope.capabilities.includes('quotes.approve'),
        emailDeliveryConnected: false,
        schedulesBackendActive: Boolean(this.scheduleOrchestrator),
        canManageSchedules: scope.capabilities.includes('schedules.manage_own'),
        inAppRemindersActive: Boolean(this.scheduleOrchestrator),
        externalCalendarSyncConnected: false,
      };
    }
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
