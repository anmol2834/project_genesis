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
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { RequestBudget, SpanRecorder } from '../../../common/utils/request-telemetry.js';
import {
  AsyncSemaphore,
  BoundedLruCache,
  KeyedMutex,
  SingleflightMap,
} from '../../../common/utils/resilience.js';
import { CacheService } from '../../../infrastructure/cache/cache.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, redact, textArray, uuidArray } from '../../knowledge/knowledge.db.js';
import { KnowledgeIndexService } from '../../knowledge/services/knowledge-index.service.js';
import { KnowledgePublicationService } from '../../knowledge/services/knowledge-publication.service.js';
import {
  formatWorkspaceKnowledgeProfileForPrompt,
  KnowledgeRetrievalService,
} from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  parseConversationalCatalogIntake,
  type UnresolvedCatalogCandidate,
} from '../domain/catalog-intake-parser.js';
import { QuotationsService } from '../../quotations/services/quotations.service.js';
import { RfqService } from '../../rfq/services/rfq.service.js';
import { ScheduleChatOrchestrator } from '../../schedules/services/schedule-chat-orchestrator.js';
import type {
  ActiveSelectionPointer,
  AggregateProofReceipt,
  Audience,
  BranchOutcome,
  BrowseCatalogItemView,
  Claim,
  ConversationActorScope,
  ConversationChannel,
  DisplayedItemMemory,
  ReviewUndoSnapshot,
  SuggestedAction,
  ThreadArtifactMemory,
  ThreadCasePointer,
  ThreadMemoryState,
  TrustedScope,
  TurnGap,
  TurnInput,
  TurnOwnedArtifactView,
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
import { ConversationWorkflowService, deriveQuoteGapModel } from './conversation-workflow.service.js';
import { RequestParserService, extractMeasurePredicates } from './request-parser.service.js';
import { ResultSessionService } from './result-session.service.js';
import {
  WorkingContextService,
  computeWorkingFactExpiry,
  isWithinRolling24Hours,
  pruneExpiredMemoryState,
} from './working-context.service.js';
import { parseCommercialMessage, splitPlainOfferingRequirements } from '../domain/commercial-source-parser.js';
import { selectEligiblePriceObservations } from '../../pricing/dto/pricing.contracts.js';
import {
  isBareAffirmativeReply,
  isExplicitConfirmPdfCommand,
  parseMissingQuantityReply,
  parseScopedCaseCommand,
  resolveTargetCase,
  simulateLineQuantityChange,
  type ScopedQuoteEditPlan,
} from '../domain/multi-case-router.js';
import { analyzeRequestedDemand, resolveVariantForDemand } from '../../knowledge/domain/relevance-verifier.js';
import { convertUnit } from '../../knowledge/domain/measure-registry.js';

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
  artifacts?: TurnOwnedArtifactView[];
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

function isDirectDraftDeferredByUser(text: string): boolean {
  return /\b(?:just\s+show(?:\s+me)?|only\s+show|wait|review\s+first|let\s+me\s+review|don'?t\s+generate|do\s+not\s+generate|don'?t\s+make\s+(?:the\s+)?pdf|preview\s+first)\b/i.test(
    text,
  );
}

function formatMissingQuantitiesPrompt(
  review: {
    lines: Array<{
      id: string;
      ordinal: number;
      entityId?: string | null;
      itemCode?: string | null;
      itemTitle?: string | null;
      requirementText?: string | null;
      quotedQuantity?: string | null;
      unit?: string | null;
      unitConflictReason?: string | null;
      excluded?: boolean;
    }>;
  },
  gapModel: ReturnType<typeof deriveQuoteGapModel>,
  language: 'en' | 'hi' | 'hinglish',
): string {
  const activeCount = review.lines.filter((l) => !l.excluded).length;
  const missingRows = gapModel.missingQuantityRows;
  const savedCount = Math.max(0, activeCount - missingRows.length);
  const bullets = missingRows
    .map((r) => `- **#${r.ordinal}** · ${r.itemCode ? `\`${r.itemCode}\` — ` : ''}${r.displayName}`)
    .join('\n');
  if (savedCount > 0 && missingRows.length > 0) {
    if (language === 'hinglish' || language === 'hi') {
      return `${activeCount} mein se **${savedCount} quantities save ho gayi hain**. In ${missingRows.length} item(s) ke liye kitne units chahiye?\n\n${bullets}`;
    }
    return `**${savedCount} of ${activeCount} quantities are saved.** How many units do you need for ${missingRows.length === 1 ? 'this item' : `these ${missingRows.length} items`}?\n\n${bullets}`;
  }
  if (missingRows.length > 0) {
    return `How many units do you need for ${missingRows.length === 1 ? 'this item' : `these ${missingRows.length} items`}?\n\n${bullets}`;
  }
  return 'Please enter the missing quantity for the line(s) below.';
}

function formatReadyDraftSummary(
  review: {
    buyerName?: string | null;
    lines: Array<{
      itemCode?: string | null;
      itemTitle?: string | null;
      requirementText?: string | null;
      quotedQuantity?: string | null;
      unit?: string | null;
      unitPrice?: string | null;
      currency?: string | null;
      excluded?: boolean;
    }>;
    totals?: {
      currency?: string | null;
      subtotal?: string | null;
      grandTotal?: string | null;
      freightMode?: string | null;
      freightAmount?: string | null;
      taxConfirmed?: boolean;
    };
  },
  draft: {
    pdfStatus: 'queued' | 'rendering' | 'ready' | 'failed';
    draftCode: string;
    approvalStatus: string;
  },
): string {
  const activeLines = review.lines.filter((l) => !l.excluded);
  const curCode = review.totals?.currency ?? activeLines[0]?.currency ?? 'INR';
  const totalAmt = review.totals?.grandTotal ?? review.totals?.subtotal ?? null;
  const taxPhrase = review.totals?.taxConfirmed ? 'Total incl. tax' : 'Subtotal before tax';
  const header =
    draft.pdfStatus === 'failed'
      ? `Draft saved for ${review.buyerName ? `**${review.buyerName}**` : 'your quotation'}. PDF creation failed — select **Retry PDF** below.`
      : `**Quotation ready${review.buyerName ? ` for ${review.buyerName}` : ''}**`;

  if (activeLines.length === 1) {
    const l0 = activeLines[0];
    const titlePart = l0.itemTitle && l0.itemCode && l0.itemTitle !== l0.itemCode
      ? `${l0.itemTitle} · \`${l0.itemCode}\``
      : l0.itemCode
        ? `\`${l0.itemCode}\``
        : l0.itemTitle ?? l0.requirementText ?? 'Item';
    const qtyUnit = `${l0.quotedQuantity ?? '—'} ${l0.unit || 'units'}`;
    const rateLine = l0.unitPrice ? `${qtyUnit} × ${formatBriefMoney(l0.unitPrice, l0.currency ?? curCode)}` : qtyUnit;
    const freightLine =
      review.totals?.freightMode === 'chargeable' && review.totals?.freightAmount
        ? `\nShipping — ${formatBriefMoney(review.totals.freightAmount, curCode)}`
        : '';
    const totalLine = totalAmt ? `\n${taxPhrase} — **${formatBriefMoney(totalAmt, curCode)}**` : '';
    const approvalLine =
      draft.approvalStatus === 'pending_approval' ? '\n*Pending workspace approval before external issue.*' : '';
    return `${header}\n\n${titlePart}\n${rateLine}${freightLine}${totalLine}${approvalLine}`;
  }

  const totalUnits = activeLines.reduce((acc, l) => acc + Number(l.quotedQuantity ?? 0), 0);
  const freightLine =
    review.totals?.freightMode === 'chargeable' && review.totals?.freightAmount
      ? `\nShipping — ${formatBriefMoney(review.totals.freightAmount, curCode)}`
      : '';
  const totalLine = totalAmt ? `\n${taxPhrase} — **${formatBriefMoney(totalAmt, curCode)}**` : '';
  const approvalLine =
    draft.approvalStatus === 'pending_approval' ? '\n*Pending workspace approval before external issue.*' : '';
  return `${header}\n\n${activeLines.length} items · ${totalUnits} units total${freightLine}${totalLine}${approvalLine}`;
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);
  private readonly turnEventBus = new EventEmitter();
  /** Per-thread mutex preventing concurrent turns on the same thread from racing on memory_state/active_revision. */
  private readonly threadMutex = new KeyedMutex();
  /** Concurrency bulkhead capping in-flight background async turns per API node to prevent DB/AI saturation. */
  private readonly asyncTurnBulkhead = new AsyncSemaphore(64, 2_000, 'async-turn');
  private readonly helpReadinessCache = new BoundedLruCache<{
    name: string;
    businessType: 'product' | 'service' | 'hybrid' | null;
    companyInfoReady: boolean;
    catalogReady: boolean;
    policiesReady: boolean;
    taxConfigured: boolean;
  }>(500, 30_000);
  private readonly helpReadinessInFlight = new SingleflightMap<{
    name: string;
    businessType: 'product' | 'service' | 'hybrid' | null;
    companyInfoReady: boolean;
    catalogReady: boolean;
    policiesReady: boolean;
    taxConfigured: boolean;
  }>();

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
    @Optional() @Inject(WorkingContextService) private readonly workingContext?: WorkingContextService,
    @Optional() @Inject(KnowledgePublicationService) private readonly knowledgePublication?: KnowledgePublicationService,
    @Optional() @Inject(KnowledgeIndexService) private readonly knowledgeIndex?: KnowledgeIndexService,
    @Optional() @Inject(CacheService) private readonly cache?: CacheService,
  ) {
    // Support 10,000+ simultaneous SSE listeners without MaxListenersExceededWarning
    this.turnEventBus.setMaxListeners(0);
  }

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

      const turnIds = turns.map((t) => t.id);
      const artifactsByTurn = this.workingContext
        ? await this.workingContext.loadTurnArtifactsBatch(ws, threadId, turnIds, effectiveAudience)
        : new Map<string, TurnOwnedArtifactView[]>();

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
        turns: turns.map((t) => {
          const view = this.toTurnView(t);
          const dbArtifacts = artifactsByTurn.get(t.id);
          const payloadArtifacts = view.result?.artifacts;
          const mergedArtifacts =
            dbArtifacts && dbArtifacts.length > 0
              ? dbArtifacts
              : payloadArtifacts && payloadArtifacts.length > 0
                ? payloadArtifacts
                : undefined;
          return mergedArtifacts ? { ...view, artifacts: mergedArtifacts } : view;
        }),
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
    const isAsyncSubmit = Boolean(input.async && process.env.PROXIPILOT_ASYNC_TURN_ENABLED !== 'false');
    const init = await this.database.withTenant(
      ws,
      async (tx) => {
        let existingThreadRow: {
          id: string;
          created_by: string | null;
          memory_state: ThreadMemoryState;
          title: string;
          active_revision?: number;
        } | null = null;
        if (input.threadId) {
          existingThreadRow = await one<{
            id: string;
            created_by: string | null;
            memory_state: ThreadMemoryState;
            title: string;
            active_revision?: number;
          }>(
            tx,
            sql`SELECT id, created_by, memory_state, title, active_revision FROM conversation_threads
                WHERE workspace_id = ${ws} AND id = ${input.threadId} AND archived_at IS NULL FOR UPDATE`,
          );
          if (!existingThreadRow) {
            throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');
          }
          if (scope.actorId && existingThreadRow.created_by !== scope.actorId) {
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
        const createdFreshThread = !resolvedThreadId;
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
        } else if (existingThreadRow) {
          thread = {
            id: existingThreadRow.id,
            title: existingThreadRow.title,
            memory_state: existingThreadRow.memory_state ?? {},
            active_revision: Number(existingThreadRow.active_revision ?? 1),
          };
        }
        if (!thread) throw apiError(HttpStatus.NOT_FOUND, 'thread_not_found', 'Conversation thread not found.');

        const requestHash = sha256(
          JSON.stringify([resolvedThreadId, input.message, input.attachmentIds, effectiveAudience, input.parentTurnId ?? null]),
        );

        if (!createdFreshThread) {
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

        const turnOrdinal = createdFreshThread
          ? 1
          : ((
              await one<{ next_ord: number }>(
                tx,
                sql`SELECT COALESCE(max(turn_ordinal), 0)::int + 1 AS next_ord
                    FROM conversation_turns WHERE workspace_id = ${ws} AND thread_id = ${resolvedThreadId}`,
              )
            )?.next_ord ?? 1);
        const turnId = randomUUID();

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

        if (isAsyncSubmit) {
          // Record durable continuation work item inside the SAME transaction (saves 4 network RTTs!)
          await tx
            .execute(sql`
              INSERT INTO conversation_continuation_jobs (
                workspace_id, thread_id, turn_id, actor_user_id, effective_audience,
                job_kind, input_revision, requested_operation, dedupe_key, payload_json, status
              ) VALUES (
                ${ws}, ${resolvedThreadId}, ${turnId}, ${scope.actorId}, ${effectiveAudience},
                'async_turn', 1, 'submit_turn', ${`async_turn:${input.requestId}`},
                ${jsonb({ requestId: input.requestId, attachmentCount: input.attachmentIds.length })}, 'running'
              )
              ON CONFLICT (workspace_id, dedupe_key) DO NOTHING`)
            .catch(() => undefined);
        }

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

    // Opt-in asynchronous submit mode (Section 8): durable work item already committed above;
    // return immediately so the workspace UI subscribes to SSE/polling and sees live stages.
    if (isAsyncSubmit) {
      const queuedTurn: PersistedTurnView = {
        id: init.turnId,
        threadId: init.threadId,
        parentTurnId: input.parentTurnId ?? null,
        turnOrdinal: init.turnOrdinal,
        requestId: input.requestId,
        channel: scope.channel,
        requestedAudience: input.requestedAudience,
        effectiveAudience,
        messageText: input.message,
        attachmentIds: input.attachmentIds,
        status: 'running',
        revision: 1,
        answerText: null,
        answerLanguage: 'en',
        displayedEntityIds: [],
        result: null,
        errorCode: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        completedAt: null,
      };

      setImmediate(() => {
        void this.asyncTurnBulkhead
          .run(
            () =>
              this.executeTurnPipeline(trustedScope, {
                threadId: init.threadId,
                turnId: init.turnId,
                requestId: input.requestId,
                message: input.message,
                attachmentIds: input.attachmentIds,
                revision: 1,
                expectedActiveRevision: init.expectedActiveRevision,
                memory: init.memory,
                options,
              }),
            { timeoutMs: 45_000 },
          )
          .then(async () => {
            await this.database
              .withTenant(ws, async (tx) => {
                await tx.execute(sql`
                  UPDATE conversation_continuation_jobs
                  SET status = 'completed', completed_at = now(), updated_at = now()
                  WHERE workspace_id = ${ws} AND dedupe_key = ${`async_turn:${input.requestId}`}`);
              })
              .catch(() => undefined);
          })
          .catch(async (err) => {
            this.logger.error(
              { workspace: redact(ws), turn: redact(init.turnId), err: String(err) },
              'Async turn pipeline failed',
            );
            await this.database
              .withTenant(ws, async (tx) => {
                await tx.execute(sql`
                  UPDATE conversation_turns
                  SET status = 'failed', error_code = 'turn_execution_failed',
                      error_message = 'Could not complete this request. Please retry.',
                      completed_at = now(), updated_at = now()
                  WHERE workspace_id = ${ws} AND id = ${init.turnId} AND status IN ('running', 'queued')`);
                await tx.execute(sql`
                  UPDATE conversation_continuation_jobs
                  SET status = 'failed', last_error = 'turn_execution_failed', updated_at = now()
                  WHERE workspace_id = ${ws} AND dedupe_key = ${`async_turn:${input.requestId}`}`);
              })
              .catch(() => undefined);
            this.turnEventBus.emit(`${ws}:${init.turnId}`, {
              seq: 9999,
              event_type: 'failed',
              label: 'Could not complete this request',
              payload: { errorCode: 'turn_execution_failed' },
              created_at: new Date().toISOString(),
            });
          });
      });

      return queuedTurn;
    }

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
    this.turnEventBus.on(channel, listener);
    return () => {
      this.turnEventBus.off(channel, listener);
    };
  }

  /**
   * Serializes concurrent turns targeting the same conversation thread across
   * both local async tasks (KeyedMutex) and multi-node horizontal replicas
   * (Redis distributed lock). If this turn waited behind another turn on the
   * same thread, it reloads the latest `memory_state` and `active_revision`
   * so no updates are ever lost or overwritten by stale context.
   */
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
    const threadLockKey = `${scope.workspaceId}:${ctx.threadId}`;
    const waitStartedAt = Date.now();
    return this.threadMutex.runExclusive(threadLockKey, async () => {
      const releaseDistributedLock = this.cache
        ? await this.cache.acquireLock(`conv:thread:${threadLockKey}`, 30_000, 8_000)
        : null;
      try {
        let effectiveCtx = ctx;
        const waitedMs = Date.now() - waitStartedAt;
        if (waitedMs > 5) {
          // Another turn ran on this thread while we waited — refresh thread state to prevent lost updates
          const latestThread = await this.database
            .withTenant(scope.workspaceId, (tx) =>
              one<{ memory_state: ThreadMemoryState; active_revision?: number }>(
                tx,
                sql`SELECT memory_state, active_revision FROM conversation_threads
                    WHERE workspace_id = ${scope.workspaceId} AND id = ${ctx.threadId}`,
              ),
            )
            .catch(() => null);
          if (latestThread) {
            effectiveCtx = {
              ...ctx,
              memory: latestThread.memory_state ?? ctx.memory,
              expectedActiveRevision: latestThread.active_revision ?? ctx.expectedActiveRevision,
            };
          }
        }
        return await this.executeTurnPipelineCore(scope, effectiveCtx);
      } finally {
        if (releaseDistributedLock) {
          await releaseDistributedLock();
        }
      }
    });
  }

  private async executeTurnPipelineCore(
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

    await emitEvent('progress', 'Analyzing', { revision: ctx.revision });

    // Rolling 24-hour memory boundary (Section 7):
    // Prune EVERY expired working-memory entry BEFORE hydrating active selections, BEFORE parsing,
    // and BEFORE any model call! Business records & visible history stay untouched.
    const anchorNowUtc = new Date(scope.currentTime || Date.now());
    const anchorNowIso = anchorNowUtc.toISOString();
    const { pruned: liveMemory } = pruneExpiredMemoryState(ctx.memory, anchorNowUtc);
    ctx.memory = liveMemory;
    const turnOwnedArtifacts: TurnOwnedArtifactView[] = [];

    const tryAuthorizeDirectDraftForTurn = async (
      review: {
        id: string;
        revision: number;
        buyerName?: string | null;
        buyerDetails?: Record<string, unknown> | null;
        lines: Array<{
          id: string;
          ordinal: number;
          entityId?: string | null;
          itemCode?: string | null;
          itemTitle?: string | null;
          requirementText?: string | null;
          quotedQuantity?: string | null;
          unit?: string | null;
          unitPrice?: string | null;
          currency?: string | null;
          unitConflictReason?: string | null;
          excluded?: boolean;
        }>;
        unresolvedDecisions?: Array<{
          lineId?: string | null;
          ordinal?: number | null;
          code: string;
          severity: 'blocking' | 'warning';
          message: string;
        }>;
        totals?: {
          currency?: string | null;
          subtotal?: string | null;
          grandTotal?: string | null;
          freightMode?: string | null;
          freightAmount?: string | null;
          taxConfirmed?: boolean;
        };
      },
      operation: string,
      workflowIdHint?: string,
    ): Promise<{
      artifact: TurnOwnedArtifactView;
      summaryText: string;
      workflow: WorkflowInteractionContract;
    } | null> => {
      if (process.env.PROXIPILOT_DIRECT_DRAFT_ENABLED === 'false') return null;
      if (!scope.actorId || !scope.capabilities.includes('quotes.generate_draft')) return null;
      if (isDirectDraftDeferredByUser(ctx.message)) return null;
      // Preview-before-PDF mode (default ON in live runtime; opt-in via PROXIPILOT_PREVIEW_BEFORE_PDF=true in tests):
      // Show a clean editable Draft Preview Card first so the user can inspect/edit every field before PDF generation,
      // and generate the final PDF immediately when the user explicitly confirms ("confirm", "confirm and generate pdf")!
      const previewFirstActive =
        process.env.PROXIPILOT_PREVIEW_BEFORE_PDF === 'true' ||
        (process.env.PROXIPILOT_PREVIEW_BEFORE_PDF !== 'false' && !process.env.VITEST);
      const explicitlyConfirmedInChat =
        operation === 'confirm_preview' || isExplicitConfirmPdfCommand(ctx.message);
      if (previewFirstActive && !explicitlyConfirmedInChat) return null;
      if (typeof this.quotations.authorizeAndGenerateDirectDraft !== 'function') return null;
      const gapModel = deriveQuoteGapModel(review);
      if (!gapModel.canGenerate) return null;

      await emitEvent('progress', 'Preparing PDF', { reviewId: review.id, revision: review.revision });
      const res = await this.quotations.authorizeAndGenerateDirectDraft(
        ws,
        scope.actorId,
        scope.effectiveAudience,
        review.id,
        {
          expectedRevision: review.revision,
          idempotencyKey: `direct-draft:${ctx.requestId}:${review.id}:r${review.revision}`,
          threadId: ctx.threadId,
          ownerTurnId: ctx.turnId,
          authorizationMethod: 'chat_requested_draft',
          authorizationEvidence: {
            sourceTurnId: ctx.turnId,
            operation,
            inputRevision: review.revision,
          },
          ...('workspaceId' in review || 'dependencyVersions' in review
            ? {
                prefetchedReview: review as unknown as Awaited<ReturnType<QuotationsService['getReview']>>,
                isFreshReview: operation === 'create_quotation',
              }
            : {}),
        },
        scope.capabilities.includes('conversations.view_all'),
      );

      const d = res.draft;
      if (d.pdfStatus === 'ready') {
        await emitEvent('progress', 'PDF ready', {
          draftId: d.id,
          draftCode: d.draftCode,
          pdfStatus: 'ready',
        });
      } else if (d.pdfStatus === 'failed') {
        await emitEvent('progress', 'Draft saved. PDF creation failed.', {
          draftId: d.id,
          draftCode: d.draftCode,
          pdfStatus: 'failed',
        });
      }

      const artifact: TurnOwnedArtifactView = {
        id: d.id,
        ownerTurnId: ctx.turnId,
        caseId: null,
        reviewId: review.id,
        draftVersionId: d.id,
        draftCode: d.draftCode,
        versionNumber: d.versionNumber,
        fileName: `${d.draftCode}.pdf`,
        buyerName: review.buyerName ?? null,
        approvalStatus: d.approvalStatus,
        pdfStatus: d.pdfStatus,
        pdfPageCount: d.pdfPageCount ?? null,
        pdfSizeBytes: d.pdfSizeBytes ?? null,
        pdfError: d.pdfError ?? null,
        generationSource: 'chat_requested_draft',
        totals: {
          currency: d.totals?.currency ?? review.totals?.currency ?? null,
          subtotal: d.totals?.subtotal ?? review.totals?.subtotal ?? null,
          grandTotal: d.totals?.grandTotal ?? review.totals?.grandTotal ?? null,
          taxConfirmed: Boolean(d.totals?.taxConfirmed ?? review.totals?.taxConfirmed),
        },
        createdAt: d.createdAt,
      };
      turnOwnedArtifacts.push(artifact);

      const wf: WorkflowInteractionContract = {
        workflowId: workflowIdHint ?? `wf_${review.id}`,
        ownerTurnId: ctx.turnId,
        reviewId: review.id,
        draftId: d.id,
        revision: review.revision,
        state: 'draft_ready',
        actionState: 'committed',
        nextAction: null,
      };
      return {
        artifact,
        summaryText: formatReadyDraftSummary(review, d),
        workflow: wf,
      };
    };

    // Authoritative hydration of pending select_items from conversation_workflow_actions BEFORE parsing:
    // Guarantees single source of truth across pre-existing threads, server restarts, and concurrent browser tabs!
    const hasExistingThreadContext = Boolean(
      ctx.memory.activeSelection ||
        ctx.memory.lastPendingActionId ||
        ctx.memory.activeWorkflowId ||
        (ctx.memory.recentTurns?.length ?? 0) > 0,
    );
    if (hasExistingThreadContext) {
      const liveSelectRow = await this.database
        .withTenant(ws, (tx) =>
          one<{
            id: string;
            workflow_id: string;
            turn_id: string | null;
            revision: number;
            state: string;
            payload_json: Record<string, unknown>;
            created_at?: string | null;
            expires_at?: string | null;
          }>(
            tx,
            sql`SELECT id, workflow_id, turn_id, revision, state, payload_json, created_at, expires_at
                FROM conversation_workflow_actions
                WHERE workspace_id = ${ws}
                  AND thread_id = ${ctx.threadId}
                  AND action_kind = 'select_items'
                  AND state = 'proposed'
                  AND effective_audience = ${scope.effectiveAudience}
                ORDER BY created_at DESC
                LIMIT 1`,
          ),
        )
        .catch(() => null);

      const selectRowIsLive = Boolean(
        liveSelectRow &&
          liveSelectRow.state === 'proposed' &&
          (!liveSelectRow.expires_at || Date.parse(liveSelectRow.expires_at) > anchorNowUtc.getTime()) &&
          (!liveSelectRow.created_at || isWithinRolling24Hours(liveSelectRow.created_at, anchorNowUtc, liveSelectRow.expires_at)),
      );
      if (selectRowIsLive && liveSelectRow) {
        const rawItems = Array.isArray(liveSelectRow.payload_json?.items)
          ? (liveSelectRow.payload_json.items as Array<{
              entityId?: string;
              entityKind?: string;
              code?: string;
              title?: string;
              priceAmount?: string | null;
              currency?: string | null;
              basis?: string | null;
            }>)
          : [];
        const hydratedItems: DisplayedItemMemory[] = rawItems
          .filter((it): it is Required<Pick<typeof it, 'entityId' | 'code' | 'title'>> & typeof it =>
            Boolean(it?.entityId && it?.title),
          )
          .map((it, idx) => ({
            ordinal: idx + 1,
            entityId: it.entityId,
            entityKind: it.entityKind ?? 'product_variant',
            code: it.code ?? it.title,
            title: it.title,
            priceAmount: it.priceAmount ?? null,
            currency: it.currency ?? null,
            basis: it.basis ?? null,
            turnId: liveSelectRow.turn_id ?? ctx.turnId,
          }));
        if (hydratedItems.length > 0) {
          ctx.memory = {
            ...ctx.memory,
            activeSelection: {
              workflowId: liveSelectRow.workflow_id,
              actionId: liveSelectRow.id,
              actionRevision: liveSelectRow.revision,
              sourceTurnId: liveSelectRow.turn_id ?? ctx.memory.activeSelection?.sourceTurnId ?? ctx.turnId,
              sourceAt: liveSelectRow.created_at ?? ctx.memory.activeSelection?.sourceAt ?? anchorNowIso,
              expiresAt: liveSelectRow.expires_at ?? ctx.memory.activeSelection?.expiresAt,
              categoryLabel: ctx.memory.activeSelection?.categoryLabel ?? ctx.memory.activeCategoryLabel ?? null,
              queryLabel: ctx.memory.activeSelection?.queryLabel ?? null,
              resultSessionId: ctx.memory.activeSelection?.resultSessionId ?? ctx.memory.activeResultSessionId ?? null,
              pageNumber: ctx.memory.activeSelection?.pageNumber ?? 1,
              items: hydratedItems,
              commercialFacts:
                (liveSelectRow.payload_json?.commercialFacts as ThreadMemoryState['pendingQuoteContext'] extends {
                  commercialFacts: infer F;
                }
                  ? F
                  : null) ??
                ctx.memory.activeSelection?.commercialFacts ??
                null,
              requestedQuantity:
                (typeof liveSelectRow.payload_json?.requestedQuantity === 'string'
                  ? liveSelectRow.payload_json.requestedQuantity
                  : null) ??
                ctx.memory.activeSelection?.requestedQuantity ??
                null,
              requestedUnit:
                (typeof liveSelectRow.payload_json?.requestedUnit === 'string'
                  ? liveSelectRow.payload_json.requestedUnit
                  : null) ??
                ctx.memory.activeSelection?.requestedUnit ??
                null,
            },
          };
        }
      } else if (ctx.memory.activeSelection) {
        // Another tab or action already settled/retired this selection — clear stale pointer before parsing!
        ctx.memory = {
          ...ctx.memory,
          activeSelection: null,
        };
      }
    }

    // 1) Prefetch active quotation review ONCE (when open) so BOTH the intent planner AND the pre-handler
    //    have full, exact awareness of verified lines, missing/unmatched items, and pending questions!
    const preActorScope: ConversationActorScope | undefined = scope.actorId
      ? { userId: scope.actorId, canViewAll: scope.capabilities.includes('conversations.view_all') }
      : undefined;
    const focusedReviewIdForContext =
      ctx.memory.activeReviewId ??
      (ctx.memory.cases ?? []).find((c) => c.caseId === ctx.memory.focusedCaseId)?.reviewId ??
      null;
    const prefetchedActiveReview =
      focusedReviewIdForContext && scope.actorId
        ? await this.quotations
            .getReview(ws, focusedReviewIdForContext, scope.effectiveAudience, preActorScope)
            .catch(() => null)
        : null;
    let activeReviewContext: string | null = null;
    if (prefetchedActiveReview && prefetchedActiveReview.status !== 'CANCELLED') {
      const actLines = prefetchedActiveReview.lines.filter((l) => !l.excluded);
      const unmatched = actLines.filter((l) => !l.entityId && !l.unitPrice);
      const missingQty = actLines.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
      const verifiedCount = actLines.filter(
        (l) => (Boolean(l.entityId) || Boolean(l.unitPrice)) && l.quotedQuantity && Number(l.quotedQuantity) > 0,
      ).length;
      const bd = (prefetchedActiveReview.buyerDetails ?? {}) as Record<string, string | null | undefined>;
      const docCfg =
        ((prefetchedActiveReview.terms as { documentConfig?: { taxOverride?: { enabled?: boolean; label?: string; ratePct?: number } } } | null)
          ?.documentConfig ?? null);
      const sellerName = prefetchedActiveReview.sellerProfile?.legalName ?? null;
      const ctxParts = [
        `Active quotation review open (rev r${prefetchedActiveReview.revision}, ${verifiedCount}/${actLines.length} verified priced line(s)).`,
        sellerName ? `Seller (our company): "${sellerName}".` : null,
        `Bill To / Buyer Company Name: ${prefetchedActiveReview.buyerName ? `"${prefetchedActiveReview.buyerName}"` : '(NOT SET YET)'}.`,
        bd.contactName ? `Contact Person: "${bd.contactName}".` : null,
        bd.address ? `Billing Address: "${bd.address}".` : null,
        bd.shipToAddress ? `Delivery / Ship-To Address: "${bd.shipToAddress}".` : null,
        bd.phone ? `Buyer Phone: "${bd.phone}".` : null,
        bd.email ? `Buyer Email: "${bd.email}".` : null,
        bd.taxId ? `Buyer GSTIN/Tax ID: "${bd.taxId}".` : null,
        docCfg?.taxOverride?.enabled
          ? `Tax: ${docCfg.taxOverride.label || 'GST'} ${docCfg.taxOverride.ratePct ?? 0}%.`
          : prefetchedActiveReview.totals?.taxConfirmed
            ? `Tax: ${prefetchedActiveReview.totals.taxLabel ?? 'Configured'}.`
            : 'Tax: not applied (before tax).',
        `Active line items (1-based displayed order): ${actLines
          .slice(0, 15)
          .map(
            (l, i) =>
              `#${i + 1} ${l.itemTitle ?? l.requirementText}${l.itemCode ? ` [${l.itemCode}]` : ''} qty=${l.quotedQuantity ?? 'missing'} rate=${l.unitPrice ?? 'unpriced'} disc=${l.discountPct ?? 0}%`,
          )
          .join('; ')}.`,
      ].filter(Boolean) as string[];
      if (unmatched.length > 0) {
        ctxParts.push(
          `Unmatched/missing item(s) awaiting user decision (add price/specs, quote-only, or skip): ${unmatched
            .map((l) => `"${l.itemTitle ?? l.requirementText}"`)
            .join(', ')}.`,
        );
      }
      if (missingQty.length > 0) {
        ctxParts.push(
          `Line(s) still awaiting quantity: ${missingQty.map((l) => `"${l.itemTitle ?? l.requirementText}"`).join(', ')}.`,
        );
      }
      if (unmatched.length === 0 && missingQty.length === 0 && actLines.length > 0) {
        ctxParts.push('All lines are verified and ready for preview edits or confirmation.');
      }
      const otherCases = (ctx.memory.cases ?? []).filter((c) => c.reviewId && c.reviewId !== prefetchedActiveReview.id);
      if (otherCases.length > 0) {
        ctxParts.push(
          `Other earlier quotation cases preserved in this thread: ${otherCases.map((c) => `"${c.label}"`).join(', ')}.`,
        );
      }
      activeReviewContext = ctxParts.join(' ');
    }

    // Parse into validated requirements (with bounded planner deadline, isolated Workspace Knowledge Profile, live active review state & trusted turn clock)
    let workspaceKnowledgeSummary: string | null = null;
    if (
      this.parser.isModelPlannerEnabled &&
      typeof this.retrieval.getWorkspaceKnowledgeProfile === 'function'
    ) {
      try {
        const profile = await telemetry.measure('workspace_knowledge_profile', () =>
          this.retrieval.getWorkspaceKnowledgeProfile(ws, scope.effectiveAudience),
        );
        workspaceKnowledgeSummary = formatWorkspaceKnowledgeProfileForPrompt(profile);
      } catch (err) {
        this.logger.warn(
          { err: err instanceof Error ? err.message : 'unknown' },
          'Workspace knowledge profile fetch failed; continuing planner without profile',
        );
      }
    }

    const parsed = await telemetry.measure('parse_turn', () =>
      this.parser.parseTurn(ctx.message, ctx.attachmentIds, ctx.memory, {
        budget,
        telemetry,
        anchorNowUtc,
        workspaceKnowledgeSummary,
        activeReviewContext,
      }),
    );
    const requirements = parsed.requirements;

    // Multi-case durable ledger state for this turn (each case carries its own immutable 24h UTC window)
    let nextCases: ThreadCasePointer[] = (ctx.memory.cases ?? []).map((c) => ({ ...c }));
    let nextFocusedCaseId: string | null = ctx.memory.focusedCaseId ?? null;
    let nextUndoSnapshots: Record<string, ReviewUndoSnapshot[]> = { ...(ctx.memory.undoSnapshots ?? {}) };

    const upsertThreadCase = (input: {
      caseId?: string | null;
      workflowId: string;
      reviewId: string | null;
      rfqJobId?: string | null;
      draftCode?: string | null;
      buyerName?: string | null;
      buyerCity?: string | null;
      billingAddress?: string | null;
      deliveryAddress?: string | null;
      status: ThreadCasePointer['status'];
      lastEditedLineId?: string | null;
      focus?: boolean;
    }): ThreadCasePointer => {
      const existingIdx = nextCases.findIndex(
        (c) =>
          (input.caseId && c.caseId === input.caseId) ||
          (input.reviewId && c.reviewId === input.reviewId) ||
          (input.rfqJobId && c.rfqJobId === input.rfqJobId),
      );
      if (existingIdx >= 0) {
        const prev = nextCases[existingIdx];
        const nextBuyerName = input.buyerName ?? prev.buyerName;
        const nextBuyerCity = input.buyerCity ?? prev.buyerCity;
        const nextLabel = nextBuyerName
          ? nextBuyerCity
            ? `${nextBuyerName} (${nextBuyerCity})`
            : nextBuyerName
          : prev.label;
        const updated: ThreadCasePointer = {
          ...prev,
          workflowId: input.workflowId || prev.workflowId,
          reviewId: input.reviewId ?? prev.reviewId,
          rfqJobId: input.rfqJobId ?? prev.rfqJobId,
          draftCode: input.draftCode ?? prev.draftCode,
          buyerName: nextBuyerName,
          buyerCity: nextBuyerCity,
          label: nextLabel,
          billingAddress: input.billingAddress ?? prev.billingAddress,
          deliveryAddress: input.deliveryAddress ?? prev.deliveryAddress,
          status: input.status,
          lastEditedLineId: input.lastEditedLineId !== undefined ? input.lastEditedLineId : prev.lastEditedLineId,
          // NEVER extend openedAt or expiresAt on edits, reads, or background completion!
          openedAt: prev.openedAt,
          expiresAt: prev.expiresAt,
        };
        nextCases[existingIdx] = updated;
        if (input.focus !== false) nextFocusedCaseId = updated.caseId;
        return updated;
      }
      const caseId = input.caseId || randomUUID();
      const label =
        input.buyerName
          ? input.buyerCity
            ? `${input.buyerName} (${input.buyerCity})`
            : input.buyerName
          : input.draftCode ?? `Quotation ${nextCases.length + 1}`;
      const created: ThreadCasePointer = {
        caseId,
        workflowId: input.workflowId,
        reviewId: input.reviewId,
        rfqJobId: input.rfqJobId ?? null,
        draftCode: input.draftCode ?? null,
        buyerName: input.buyerName ?? null,
        buyerCity: input.buyerCity ?? null,
        billingAddress: input.billingAddress ?? null,
        deliveryAddress: input.deliveryAddress ?? null,
        label,
        status: input.status,
        openedAt: anchorNowIso,
        expiresAt: computeWorkingFactExpiry(anchorNowUtc).toISOString(),
        lastEditedLineId: input.lastEditedLineId ?? null,
      };
      nextCases = [...nextCases.slice(-11), created];
      if (input.focus !== false) nextFocusedCaseId = created.caseId;
      return created;
    };

    const captureUndoSnapshot = (rev: {
      id: string;
      revision: number;
      buyerName: string | null;
      buyerDetails?: Record<string, unknown> | null;
      lines: Array<{ id: string; quotedQuantity: string | null; discountPct: number | string; excluded: boolean }>;
    }) => {
      const stack = nextUndoSnapshots[rev.id] ?? [];
      nextUndoSnapshots[rev.id] = [
        ...stack.slice(-4),
        {
          capturedAt: anchorNowIso,
          revision: rev.revision,
          buyerName: rev.buyerName,
          buyerDetails: rev.buyerDetails ? { ...rev.buyerDetails } : null,
          lines: rev.lines.map((l) => ({
            lineId: l.id,
            quotedQuantity: l.quotedQuantity,
            discountPct: Number(l.discountPct ?? 0),
            excluded: l.excluded,
          })),
        },
      ];
    };

    // Pre-Handler Multi-Case Interceptor (runs BEFORE retrieval so status queries, hypotheticals,
    // undo, 5-of-10 missing-quantity replies, and scoped EN/HI/Hinglish edits make ZERO discovery/embedding/OCR calls!)
    let preHandledDirectText: string | null = null;
    let preHandledWorkflow: WorkflowInteractionContract | null = null;
    let preHandledActiveReviewId: string | null = ctx.memory.activeReviewId ?? null;
    let nextPendingMissingCatalogItems = ctx.memory.pendingMissingCatalogItems ?? null;
    const isFreshNewQuoteCreation =
      parsed.task === 'start_or_resume_quote' &&
      requirements.some((r) => r.queryMode === 'discovery' || r.structuredSelection) &&
      !/\b(?:continue|resume|skip|drop|ignore|omit|leave\s+out|without|chhod|rehne|baaki|baki|undo|revert|hatao|remove|sirf|only|agar|what\s+if|kya\s+baaki|net\s+kitna|delivery\s+address\s+.*kar|sirf\s+is\s+quote)\b/i.test(
        ctx.message,
      );
    // Independent catalog lookup / fresh product-price question must NEVER be hijacked by an earlier quotation!
    // (e.g. "Give me the price of the automatic sensor-operated tap." -> fresh catalog price lookup, NOT Quotation 2's discounted total!)
    const explicitlyReferencesActiveQuote =
      /\b(?:this\s+quot(?:e|ation)|my\s+quot(?:e|ation)|the\s+quot(?:e|ation)|current\s+quot(?:e|ation)|quot(?:e|ation)\s*\d+|qtn?-[a-z0-9-]+|active\s+quote|net\s+total|grand\s+total|sub[\s-]?total|bill\s+to|ship\s+to|billing\s+address|delivery\s+address|preview|draft\s+pdf)\b/i.test(
        ctx.message,
      );
    const isFreshIndependentCatalogLookup =
      !explicitlyReferencesActiveQuote &&
      (parsed.task === 'exact_lookup' || parsed.task === 'catalog_browse' || parsed.task === 'compare_options') &&
      /^(?:please\s+|pls\s+)?(?:give\s+me|what(?:'s|\s+is)|tell\s+me|show\s+me|find|search|look\s+up|check|suggest|recommend|compare)\b/i.test(
        ctx.message.trim(),
      ) &&
      !/\b(?:add|apply|change|update|remove|delete|drop|undo|revert|skip|confirm|discount|gst|tax|shipping|freight)\b/i.test(
        ctx.message,
      );
    const hasCaseContext = nextCases.length > 0 || Boolean(ctx.memory.activeReviewId);

    if (
      ctx.attachmentIds.length === 0 &&
      hasCaseContext &&
      !isFreshNewQuoteCreation &&
      !isFreshIndependentCatalogLookup &&
      parsed.task !== 'greeting' &&
      parsed.task !== 'platform_help' &&
      parsed.task !== 'schedule_action' &&
      parsed.task !== 'schedule_read'
    ) {
      // Ensure legacy single-review threads participate seamlessly in multi-case routing
      const routingCases: ThreadCasePointer[] =
        nextCases.length > 0
          ? nextCases
          : ctx.memory.activeReviewId
            ? [
                {
                  caseId: ctx.memory.activeCaseId ?? `case_${ctx.memory.activeReviewId}`,
                  workflowId: ctx.memory.activeWorkflowId ?? `wf_${ctx.memory.activeReviewId}`,
                  reviewId: ctx.memory.activeReviewId,
                  label: 'Active quotation',
                  status: 'review_ready',
                  openedAt: ctx.memory.activeReviewSourceAt ?? anchorNowIso,
                  expiresAt: computeWorkingFactExpiry(
                    new Date(ctx.memory.activeReviewSourceAt ?? anchorNowIso),
                  ).toISOString(),
                },
              ]
            : [];

      const routed = resolveTargetCase(ctx.message, routingCases, nextFocusedCaseId, anchorNowUtc);
      if (routed.matchKind === 'expired' && routed.explicitlyNamed && routed.casePointer) {
        preHandledDirectText =
          `The 24-hour working window for **${routed.casePointer.label}** has expired, so it can no longer be resumed or modified implicitly. ` +
          `Any saved quotation record remains viewable in history, or you can send a fresh request to start a new quotation.`;
      } else if (
        (routed.matchKind === 'explicit_live' || routed.matchKind === 'focused_live') &&
        routed.casePointer?.reviewId &&
        scope.actorId
      ) {
        const targetCase = routed.casePointer;
        const targetRev =
          prefetchedActiveReview && prefetchedActiveReview.id === targetCase.reviewId
            ? prefetchedActiveReview
            : await this.quotations
                .getReview(ws, targetCase.reviewId!, scope.effectiveAudience, preActorScope)
                .catch(() => null);
        if (targetRev && targetRev.status !== 'CANCELLED') {
          const activeUnexcluded = targetRev.lines.filter((l) => !l.excluded);
          const missingQtyLines = activeUnexcluded.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
          let scopedPlan: ScopedQuoteEditPlan = parseScopedCaseCommand(
            ctx.message,
            targetRev,
            targetCase.lastEditedLineId ?? null,
          );

          // Unified Context-Aware AI #1 Active-Quote Orchestrator:
          // When deterministic fast-path didn't match an active-quote command and OpenAI is enabled,
          // let AI #1 read the FULL recent conversation history + live active quotation snapshot +
          // isolated workspace knowledge profile to handle indirect human edits (e.g. "You didn't add
          // company name", "No i mean add it into billing address", "yes" confirming a proposed edit)
          // while cleanly letting non-quote questions (company info, policies, catalog, emails, new quotes) pass through!
          if (
            scopedPlan.kind === 'none' &&
            activeReviewContext &&
            this.parser.isModelPlannerEnabled &&
            typeof this.parser.planActiveQuoteFollowupWithAi === 'function' &&
            !isFreshNewQuoteCreation
          ) {
            const aiTimeout = budget.childTimeoutMs(5_500, 800);
            if (aiTimeout !== null) {
              try {
                const aiPlan = await telemetry.measure('active_quote_ai_orchestrator', () =>
                  this.parser.planActiveQuoteFollowupWithAi(ctx.message, ctx.memory, {
                    activeReviewContext: activeReviewContext!,
                    workspaceKnowledgeSummary,
                    timeoutMs: aiTimeout,
                    signal: budget.signal,
                    telemetry,
                  }),
                );
                if (aiPlan) {
                  if (aiPlan.action === 'quote_drop_unresolved') {
                    scopedPlan = { kind: 'drop_unresolved_and_finalize', quantityEdits: [], removals: [] };
                  } else if (aiPlan.action === 'quote_confirm_pdf') {
                    scopedPlan = { kind: 'confirm_preview', quantityEdits: [], removals: [] };
                  } else if (aiPlan.action === 'quote_status_or_math') {
                    scopedPlan = { kind: 'status_query', quantityEdits: [], removals: [] };
                  } else if (aiPlan.action === 'quote_reply' && aiPlan.replyMessage?.trim()) {
                    preHandledDirectText = aiPlan.replyMessage.trim();
                    const gapNow = deriveQuoteGapModel(targetRev);
                    if (gapNow.canGenerate) {
                      preHandledActiveReviewId = targetRev.id;
                      preHandledWorkflow = await this.workflows.computeContractForReview(
                        ws,
                        ctx.threadId,
                        targetRev.id,
                        scope.effectiveAudience,
                        scope.capabilities,
                        { turnId: ctx.turnId, prefetchedReview: targetRev },
                      );
                    }
                  } else if (aiPlan.action === 'clarify_needed' && aiPlan.clarificationMessage?.trim()) {
                    preHandledDirectText = aiPlan.clarificationMessage.trim();
                  } else if (aiPlan.action === 'quote_edit') {
                    const resolveLineFromAi = (ord: number | null, hint: string | null) => {
                      if (ord && Number.isInteger(ord) && ord >= 1) {
                        return activeUnexcluded[ord - 1] ?? activeUnexcluded.find((l) => l.ordinal === ord) ?? null;
                      }
                      if (hint?.trim()) {
                        const needle = hint.trim().toLowerCase();
                        return (
                          activeUnexcluded.find(
                            (l) =>
                              (l.itemCode && l.itemCode.toLowerCase() === needle) ||
                              (l.itemTitle && l.itemTitle.toLowerCase().includes(needle)) ||
                              l.requirementText.toLowerCase().includes(needle),
                          ) ?? null
                        );
                      }
                      return null;
                    };
                    const aiQtyEdits: ScopedQuoteEditPlan['quantityEdits'] = [];
                    for (const qe of aiPlan.lineQuantityEdits ?? []) {
                      const hit = resolveLineFromAi(qe.lineOrdinal, qe.itemHint);
                      if (hit && qe.newQuantity && Number(qe.newQuantity) > 0) {
                        aiQtyEdits.push({
                          lineId: hit.id,
                          ordinal: hit.ordinal,
                          label: hit.itemTitle || hit.requirementText,
                          mode: 'set',
                          value: qe.newQuantity.replace(/,/g, '').trim(),
                          previousQty: hit.quotedQuantity,
                        });
                      }
                    }
                    const aiPriceEdits: NonNullable<ScopedQuoteEditPlan['priceEdits']> = [];
                    for (const pe of aiPlan.linePriceEdits ?? []) {
                      const hit = resolveLineFromAi(pe.lineOrdinal, pe.itemHint);
                      if (hit && pe.newUnitPrice && Number(pe.newUnitPrice.replace(/,/g, '')) >= 0) {
                        aiPriceEdits.push({
                          lineId: hit.id,
                          ordinal: hit.ordinal,
                          label: hit.itemTitle || hit.requirementText,
                          unitPrice: pe.newUnitPrice.replace(/,/g, '').trim(),
                        });
                      }
                    }
                    const aiRemovals: ScopedQuoteEditPlan['removals'] = [];
                    for (const rm of aiPlan.removeLines ?? []) {
                      const hit = resolveLineFromAi(rm.lineOrdinal, rm.itemHint);
                      if (hit) {
                        aiRemovals.push({
                          lineId: hit.id,
                          ordinal: hit.ordinal,
                          label: hit.itemTitle || hit.requirementText,
                        });
                      }
                    }
                    const aiHiddenPatch: Record<string, boolean> = {};
                    for (const s of aiPlan.hideSections ?? []) aiHiddenPatch[s] = true;
                    for (const s of aiPlan.showSections ?? []) aiHiddenPatch[s] = false;
                    const aiCustomFields = (aiPlan.customFieldsToAdd ?? [])
                      .filter((f) => f.label.trim() && f.value.trim())
                      .map((f, idx) => ({
                        id: `cf_${Date.now()}_${idx + 1}`,
                        label: f.label.trim(),
                        value: f.value.trim(),
                        placement: f.placement,
                      }));
                    const aiTaxOverride =
                      aiPlan.taxEnabled !== null
                        ? {
                            enabled: aiPlan.taxEnabled,
                            label:
                              aiPlan.taxLabel?.trim() ||
                              (aiPlan.taxEnabled ? `GST (${aiPlan.taxRatePct ?? 18}%)` : 'Tax excluded'),
                            ratePct: aiPlan.taxEnabled ? (aiPlan.taxRatePct ?? 18) : 0,
                            inclusive: Boolean(aiPlan.taxInclusive),
                          }
                        : null;
                    const aiFreight = aiPlan.freightMode
                      ? {
                          mode: aiPlan.freightMode,
                          amount: aiPlan.freightAmount?.replace(/,/g, '').trim() || '0',
                        }
                      : null;

                    const hasAiField =
                      aiQtyEdits.length > 0 ||
                      aiPriceEdits.length > 0 ||
                      aiRemovals.length > 0 ||
                      Boolean(aiPlan.buyerName?.trim()) ||
                      Boolean(aiPlan.buyerContactName?.trim()) ||
                      Boolean(aiPlan.buyerPhone?.trim()) ||
                      Boolean(aiPlan.buyerEmail?.trim()) ||
                      Boolean(aiPlan.buyerAddress?.trim()) ||
                      Boolean(aiPlan.buyerShipToAddress?.trim()) ||
                      Boolean(aiPlan.buyerTaxId?.trim()) ||
                      aiPlan.discountPct !== null ||
                      Boolean(aiPlan.discountScope) ||
                      Boolean(aiTaxOverride) ||
                      Boolean(aiFreight) ||
                      Boolean(aiPlan.paymentTerms?.trim()) ||
                      aiPlan.validityDays !== null ||
                      Boolean(aiPlan.deliveryTerms?.trim()) ||
                      Boolean(aiPlan.warrantyTerms?.trim()) ||
                      Boolean(aiPlan.notes?.trim()) ||
                      Boolean(aiPlan.documentTitle?.trim()) ||
                      Boolean(aiPlan.greetingText?.trim()) ||
                      aiCustomFields.length > 0 ||
                      Object.keys(aiHiddenPatch).length > 0;

                    if (hasAiField) {
                      scopedPlan = {
                        kind: 'scoped_edit',
                        quantityEdits: aiQtyEdits,
                        priceEdits: aiPriceEdits.length > 0 ? aiPriceEdits : undefined,
                        removals: aiRemovals,
                        buyerName: aiPlan.buyerName?.trim() || null,
                        buyerContactName: aiPlan.buyerContactName?.trim() || null,
                        buyerPhone: aiPlan.buyerPhone?.trim() || null,
                        buyerEmail: aiPlan.buyerEmail?.trim().toLowerCase() || null,
                        billingAddress: aiPlan.buyerAddress?.trim() || null,
                        deliveryAddress: aiPlan.buyerShipToAddress?.trim() || null,
                        buyerTaxId: aiPlan.buyerTaxId?.trim().toUpperCase() || null,
                        discountScope: aiPlan.discountScope ?? null,
                        discountPct: aiPlan.discountPct ?? null,
                        taxOverride: aiTaxOverride,
                        freightCharge: aiFreight,
                        paymentTerms: aiPlan.paymentTerms?.trim() || null,
                        validityDays: aiPlan.validityDays ?? null,
                        deliveryTerms: aiPlan.deliveryTerms?.trim() || null,
                        warrantyTerms: aiPlan.warrantyTerms?.trim() || null,
                        notes: aiPlan.notes?.trim() || null,
                        documentTitle: aiPlan.documentTitle?.trim() || null,
                        greetingText: aiPlan.greetingText?.trim() || null,
                        customFieldsToAdd: aiCustomFields.length > 0 ? aiCustomFields : undefined,
                        hiddenSectionsPatch: Object.keys(aiHiddenPatch).length > 0 ? aiHiddenPatch : undefined,
                      };
                    }
                  }
                }
              } catch (err) {
                this.logger.warn(
                  { err: err instanceof Error ? err.message : 'unknown' },
                  'Active-quote AI orchestrator skipped; continuing standard pipeline',
                );
              }
            }
          }

          // Offline / deterministic fallback for bare affirmative ("yes", "haan", "go ahead") on an open quotation:
          // NEVER fall through to catalog search for "yes"!
          if (
            preHandledDirectText === null &&
            scopedPlan.kind === 'none' &&
            missingQtyLines.length === 0 &&
            isBareAffirmativeReply(ctx.message)
          ) {
            const gapNow = deriveQuoteGapModel(targetRev);
            if (gapNow.canGenerate) {
              preHandledActiveReviewId = targetRev.id;
              preHandledWorkflow = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                targetRev.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId, prefetchedReview: targetRev },
              );
              preHandledDirectText = `Your draft quotation preview for **${targetRev.buyerName ?? targetCase.label}** is ready below — click **Open** to review/edit any field, tell me what to change, or click **Confirm** to generate your downloadable PDF.`;
            } else {
              preHandledDirectText = `Got it — what update would you like me to apply to **${targetRev.buyerName ?? targetCase.label}**?`;
            }
          }

          if (preHandledDirectText !== null) {
            // Handled directly by AI clarification or contextual affirmative fallback above
          } else if (scopedPlan.kind === 'status_query') {
            // Read-only status or net-total query: ZERO DB writes, ZERO focus steal!
            const cur = targetRev.totals?.currency ?? 'INR';
            const subtotalDec = targetRev.totals?.subtotal ? new Decimal(targetRev.totals.subtotal) : null;
            const freightDec =
              targetRev.totals?.freightMode === 'chargeable' &&
              targetRev.totals?.freightAmount &&
              Number(targetRev.totals.freightAmount) > 0
                ? new Decimal(targetRev.totals.freightAmount)
                : null;
            const netAmt =
              targetRev.totals?.grandTotal ??
              (subtotalDec
                ? (freightDec ? subtotalDec.plus(freightDec) : subtotalDec).toFixed(2)
                : null);
            const label = targetRev.buyerName ?? targetCase.buyerName ?? targetCase.label;
            const gapNow = deriveQuoteGapModel(targetRev);
            const wantsPreviewOpen = /\b(?:give|show|send|share|open|view|preview)\b/i.test(ctx.message);
            if (missingQtyLines.length > 0) {
              const missingNames = missingQtyLines.map((l) => l.itemTitle || l.requirementText).join(', ');
              preHandledDirectText =
                `In **${label}**, **${activeUnexcluded.length - missingQtyLines.length} of ${activeUnexcluded.length}** lines have quantities saved. ` +
                `Still pending quantities for **${missingQtyLines.length}** item(s): ${missingNames}.`;
            } else {
              const discPart =
                targetRev.totals?.discountTotal && Number(targetRev.totals.discountTotal) > 0
                  ? ` (after ${formatBriefMoney(targetRev.totals.discountTotal, cur)} discount${freightDec ? ` + ${formatBriefMoney(freightDec.toFixed(2), cur)} freight` : ''})`
                  : freightDec
                    ? ` (incl. ${formatBriefMoney(freightDec.toFixed(2), cur)} freight)`
                    : '';
              if (wantsPreviewOpen && gapNow.canGenerate) {
                preHandledActiveReviewId = targetRev.id;
                preHandledWorkflow = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  targetRev.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId, prefetchedReview: targetRev },
                );
                preHandledDirectText =
                  `Here is your draft quotation for **${label}** (**${activeUnexcluded.length} line(s)**) — **${formatBriefMoney(netAmt, cur)}**` +
                  `${targetRev.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}${discPart}. Click **Open** below to preview or edit any field, or click **Confirm** to generate the PDF.`;
              } else {
                preHandledDirectText =
                  `**${label}** (${activeUnexcluded.length} line(s)) net total is **${formatBriefMoney(netAmt, cur)}**` +
                  `${targetRev.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}${discPart}.`;
              }
            }
          } else if (
            scopedPlan.kind === 'hypothetical_simulate' &&
            scopedPlan.hypotheticalLineId &&
            scopedPlan.hypotheticalQty
          ) {
            // Strictly read-only simulation: ZERO DB writes, draft stays unchanged!
            const sim = simulateLineQuantityChange(targetRev, scopedPlan.hypotheticalLineId, scopedPlan.hypotheticalQty);
            if (sim) {
              const sign = Number(sim.netDelta) >= 0 ? '+' : '';
              preHandledDirectText =
                `If **${sim.lineLabel}** were **${sim.simulatedQty}** (instead of ${sim.previousQty}), ` +
                `subtotal would be **${formatBriefMoney(sim.simulatedSubtotal, sim.currency)}**, ` +
                `discount **${formatBriefMoney(sim.simulatedDiscount, sim.currency)}**, and net **${formatBriefMoney(sim.simulatedNet, sim.currency)}** ` +
                `(${sign}${formatBriefMoney(sim.netDelta, sim.currency)}). Your saved draft remains unchanged at **${sim.previousQty}**.`;
            }
          } else if (scopedPlan.kind === 'undo_last_change' && scope.capabilities.includes('quotes.review')) {
            const stack = nextUndoSnapshots[targetRev.id] ?? [];
            const prevSnap = stack[stack.length - 1] ?? null;
            if (!prevSnap) {
              preHandledDirectText = `There is no previous edit snapshot to undo on **${targetCase.label}**.`;
            } else {
              nextUndoSnapshots[targetRev.id] = stack.slice(0, -1);
              const restored = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, targetRev.id, {
                expectedRevision: targetRev.revision,
                audience: scope.effectiveAudience,
                ...(prevSnap.buyerName !== null ? { buyerName: prevSnap.buyerName } : {}),
                ...(prevSnap.buyerDetails
                  ? {
                      buyerDetails: {
                        address: (prevSnap.buyerDetails.address as string | null | undefined) ?? null,
                        shipToAddress: (prevSnap.buyerDetails.shipToAddress as string | null | undefined) ?? null,
                        contactName: (prevSnap.buyerDetails.contactName as string | null | undefined) ?? null,
                        phone: (prevSnap.buyerDetails.phone as string | null | undefined) ?? null,
                        email: (prevSnap.buyerDetails.email as string | null | undefined) ?? null,
                      },
                    }
                  : {}),
                lineUpdates: prevSnap.lines.map((l) => ({
                  lineId: l.lineId,
                  quotedQuantity: l.quotedQuantity,
                  discountPct: l.discountPct,
                  excluded: l.excluded,
                  excludedAcknowledged: l.excluded,
                })),
              });
              preHandledActiveReviewId = restored.id;
              const restoredBd = (restored.buyerDetails ?? {}) as Record<string, string | null | undefined>;
              upsertThreadCase({
                caseId: targetCase.caseId,
                workflowId: targetCase.workflowId,
                reviewId: restored.id,
                billingAddress: restoredBd.address ?? targetCase.billingAddress ?? null,
                deliveryAddress: restoredBd.shipToAddress ?? targetCase.deliveryAddress ?? null,
                status: deriveQuoteGapModel(restored).canGenerate ? 'draft_created' : 'awaiting_input',
                focus: true,
              });
              const directDraftRes = await tryAuthorizeDirectDraftForTurn(restored, 'undo_last_change', targetCase.workflowId);
              if (directDraftRes) {
                preHandledWorkflow = directDraftRes.workflow;
                preHandledDirectText = `Undid the last change on **${targetCase.label}** (revision r${restored.revision}). ${directDraftRes.summaryText}`;
              } else {
                const cur = restored.totals?.currency ?? 'INR';
                preHandledDirectText = `Undid the last change on **${targetCase.label}** (revision r${restored.revision}; active lines: **${restored.lines.filter((l) => !l.excluded).length}**, net: **${formatBriefMoney(restored.totals?.grandTotal ?? restored.totals?.subtotal, cur)}**).`;
              }
            }
          } else if (
            scopedPlan.kind === 'drop_unresolved_and_finalize' &&
            scope.capabilities.includes('quotes.review')
          ) {
            const skipIds = new Set(scopedPlan.skipTargetLineIds ?? []);
            const unresolvedToDrop = activeUnexcluded.filter((l) =>
              skipIds.size > 0
                ? skipIds.has(l.id)
                : (!l.entityId && !l.unitPrice) ||
                  !l.quotedQuantity ||
                  !Number.isFinite(Number(l.quotedQuantity)) ||
                  Number(l.quotedQuantity) <= 0,
            );
            let workingRev = targetRev;
            const droppedLabels: string[] = [];
            if (unresolvedToDrop.length > 0) {
              captureUndoSnapshot(targetRev);
              for (const ul of unresolvedToDrop) {
                droppedLabels.push(ul.itemTitle ?? ul.itemCode ?? ul.requirementText ?? `Line #${ul.ordinal}`);
              }
              workingRev = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, targetRev.id, {
                expectedRevision: targetRev.revision,
                audience: scope.effectiveAudience,
                lineUpdates: unresolvedToDrop.map((ul) => ({
                  lineId: ul.id,
                  excluded: true,
                  excludedAcknowledged: true,
                })),
              });
            }
            nextPendingMissingCatalogItems = null;
            preHandledActiveReviewId = workingRev.id;
            const remainingActive = workingRev.lines.filter((l) => !l.excluded);
            if (remainingActive.length === 0) {
              preHandledDirectText =
                'There are no verified items left in this quotation. Share the products or catalog codes with quantities to prepare a quote.';
            } else {
              const updGap = deriveQuoteGapModel(workingRev);
              const directDraftRes = updGap.canGenerate
                ? await tryAuthorizeDirectDraftForTurn(workingRev, 'finalize_quotation', targetCase.workflowId)
                : null;
              if (directDraftRes) {
                preHandledWorkflow = directDraftRes.workflow;
                upsertThreadCase({
                  caseId: targetCase.caseId,
                  workflowId: directDraftRes.workflow.workflowId,
                  reviewId: workingRev.id,
                  draftCode: directDraftRes.artifact.draftCode,
                  status: 'draft_created',
                  focus: true,
                });
                preHandledDirectText =
                  droppedLabels.length > 0
                    ? `Skipped the unresolved item(s) (${droppedLabels.join(', ')}) and generated your quotation.\n\n${directDraftRes.summaryText}`
                    : directDraftRes.summaryText;
              } else {
                preHandledWorkflow = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  workingRev.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId, prefetchedReview: workingRev },
                );
                upsertThreadCase({
                  caseId: targetCase.caseId,
                  workflowId: preHandledWorkflow.workflowId,
                  reviewId: workingRev.id,
                  draftCode: null,
                  status: updGap.canGenerate ? 'review_ready' : 'awaiting_input',
                  focus: true,
                });
                const cur = workingRev.totals?.currency ?? 'INR';
                const totalAmt =
                  workingRev.totals?.grandTotal ??
                  (workingRev.totals?.subtotal
                    ? new Decimal(workingRev.totals.subtotal)
                        .plus(
                          workingRev.totals.freightMode === 'chargeable' &&
                            workingRev.totals.freightAmount &&
                            Number(workingRev.totals.freightAmount) > 0
                            ? new Decimal(workingRev.totals.freightAmount)
                            : 0,
                        )
                        .toFixed(2)
                    : null);
                if (updGap.canGenerate) {
                  preHandledDirectText =
                    `${droppedLabels.length > 0 ? `Skipped **${droppedLabels.join(', ')}**. ` : ''}` +
                    `Your draft quotation preview for **${workingRev.buyerName ?? targetCase.label}** is ready with **${remainingActive.length} verified item(s)**` +
                    `${totalAmt && Number(totalAmt) > 0 ? ` — **${formatBriefMoney(totalAmt, cur)}**${workingRev.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}` : ''}. ` +
                    `Click **Open** below to preview or edit any field, send changes in chat, or click **Confirm** to generate your downloadable PDF.`;
                } else {
                  const blockerLineIds = new Set(updGap.commercialBlockers.map((b) => b.lineId).filter(Boolean));
                  const reasons = [
                    ...updGap.commercialBlockers.map((b) => b.message),
                    ...updGap.missingQuantityRows
                      .filter((r) => !blockerLineIds.has(r.lineId))
                      .map((r) => `quantity for ${r.displayName}`),
                    ...updGap.unresolvedMatches
                      .filter((r) => !blockerLineIds.has(r.lineId))
                      .map((r) => `catalog match for ${r.displayName}`),
                  ];
                  preHandledDirectText =
                    `${droppedLabels.length > 0 ? `Skipped **${droppedLabels.join(', ')}**. ` : ''}` +
                    `Remaining item(s) still needing attention:\n${reasons.map((r) => `- ${r}`).join('\n')}\n\n` +
                    `Reply with the missing details or say **"skip"** to exclude them as well.`;
                }
              }
            }
          } else if (scopedPlan.kind === 'confirm_preview' && scope.capabilities.includes('quotes.generate_draft')) {
            const directDraftRes = await tryAuthorizeDirectDraftForTurn(targetRev, 'confirm_preview', targetCase.workflowId);
            if (directDraftRes) {
              preHandledActiveReviewId = targetRev.id;
              preHandledWorkflow = directDraftRes.workflow;
              upsertThreadCase({
                caseId: targetCase.caseId,
                workflowId: directDraftRes.workflow.workflowId,
                reviewId: targetRev.id,
                draftCode: directDraftRes.artifact.draftCode,
                status: 'draft_created',
                focus: true,
              });
              preHandledDirectText = directDraftRes.summaryText;
            } else {
              preHandledActiveReviewId = targetRev.id;
              preHandledWorkflow = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                targetRev.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId, prefetchedReview: targetRev },
              );
              const unresolvedNames = activeUnexcluded
                .filter((l) => (!l.entityId && !l.unitPrice) || !l.quotedQuantity || Number(l.quotedQuantity) <= 0)
                .map((l) => l.itemTitle ?? l.requirementText);
              const verifiedCount = activeUnexcluded.length - unresolvedNames.length;
              preHandledDirectText =
                unresolvedNames.length > 0
                  ? `Before generating the PDF for **${targetCase.label}** (${verifiedCount} verified item(s) ready), **${unresolvedNames.join(', ')}** still needs confirmation. Reply with its **unit price & description** to include it, or say **"skip"** to proceed with the ${verifiedCount} verified item(s).`
                  : `Your draft quotation for **${targetCase.label}** still has items that need attention before generating the PDF.`;
            }
          } else if (scopedPlan.kind === 'scoped_edit' && scope.capabilities.includes('quotes.review')) {
            captureUndoSnapshot(targetRev);
            const computeDisplayTotal = (t: typeof targetRev.totals): Decimal => {
              if (t?.grandTotal) return new Decimal(t.grandTotal);
              const sub = new Decimal(t?.subtotal ?? '0');
              const fr =
                t?.freightMode === 'chargeable' && t?.freightAmount && Number(t.freightAmount) > 0
                  ? new Decimal(t.freightAmount)
                  : new Decimal(0);
              return sub.plus(fr);
            };
            const prevNet = computeDisplayTotal(targetRev.totals);
            const lineUpdates: Array<{
              lineId: string;
              quotedQuantity?: string | null;
              unitPriceOverride?: string | null;
              discountPct?: number;
              excluded?: boolean;
              excludedAcknowledged?: boolean;
            }> = [];
            let editedLineId: string | null = null;
            const changeNotes: string[] = [];

            for (const qe of scopedPlan.quantityEdits) {
              const baseQty = new Decimal(qe.previousQty ?? '0');
              const finalQty =
                qe.mode === 'delta'
                  ? Decimal.max(new Decimal(0), baseQty.plus(new Decimal(qe.value))).toFixed()
                  : qe.value;
              const matchedLine = activeUnexcluded.find((l) => l.id === qe.lineId);
              const codeSuffix =
                matchedLine?.itemCode && !qe.label.includes(matchedLine.itemCode)
                  ? ` (\`${matchedLine.itemCode}\`)`
                  : '';
              const isNoop =
                matchedLine?.quotedQuantity !== null &&
                matchedLine?.quotedQuantity !== undefined &&
                new Decimal(matchedLine.quotedQuantity).eq(new Decimal(finalQty));
              if (!isNoop) {
                lineUpdates.push({ lineId: qe.lineId, quotedQuantity: finalQty });
              }
              editedLineId = qe.lineId;
              changeNotes.push(
                isNoop
                  ? `**${qe.label}**${codeSuffix} is already **${finalQty}**`
                  : `**${qe.label}**${codeSuffix} (${qe.previousQty ?? '—'} → **${finalQty}**)`,
              );
            }
            for (const pe of scopedPlan.priceEdits ?? []) {
              const ex = lineUpdates.find((u) => u.lineId === pe.lineId);
              if (ex) ex.unitPriceOverride = pe.unitPrice;
              else lineUpdates.push({ lineId: pe.lineId, unitPriceOverride: pe.unitPrice });
              editedLineId = pe.lineId;
              changeNotes.push(
                `unit price of **${pe.label}** → **${formatBriefMoney(pe.unitPrice, targetRev.totals?.currency ?? 'INR')}**`,
              );
            }
            for (const rm of scopedPlan.removals) {
              lineUpdates.push({ lineId: rm.lineId, excluded: true, excludedAcknowledged: true });
              changeNotes.push(`removed **${rm.label}**`);
            }
            let orderDiscountPatch:
              | { mode: 'none' | 'percent' | 'fixed'; value: string }
              | undefined;
            if (scopedPlan.discountScope === 'order_total' && typeof scopedPlan.discountPct === 'number') {
              // Remove per-line discounts so each product displays its full gross amount without a DISC. column,
              // and apply the percentage discount once on the overall total sum!
              for (const l of activeUnexcluded) {
                const ex = lineUpdates.find((u) => u.lineId === l.id);
                if (ex) ex.discountPct = 0;
                else lineUpdates.push({ lineId: l.id, discountPct: 0 });
              }
              orderDiscountPatch = { mode: 'percent', value: String(scopedPlan.discountPct) };
              changeNotes.push(
                `removed per-line discounts and applied **${scopedPlan.discountPct}% discount on total sum only**`,
              );
            } else if (scopedPlan.discountScope === 'remove') {
              for (const l of activeUnexcluded) {
                const ex = lineUpdates.find((u) => u.lineId === l.id);
                if (ex) ex.discountPct = 0;
                else lineUpdates.push({ lineId: l.id, discountPct: 0 });
              }
              orderDiscountPatch = { mode: 'none', value: '0' };
              changeNotes.push('removed discount');
            } else if (typeof scopedPlan.discountPct === 'number') {
              for (const l of activeUnexcluded) {
                const ex = lineUpdates.find((u) => u.lineId === l.id);
                if (ex) ex.discountPct = scopedPlan.discountPct;
                else lineUpdates.push({ lineId: l.id, discountPct: scopedPlan.discountPct });
              }
              orderDiscountPatch = { mode: 'none', value: '0' };
              changeNotes.push(`discount set to **${scopedPlan.discountPct}%** per item`);
            }
            for (const ldo of scopedPlan.lineDiscountOverrides ?? []) {
              const ex = lineUpdates.find((u) => u.lineId === ldo.lineId);
              if (ex) ex.discountPct = ldo.discountPct;
              else lineUpdates.push({ lineId: ldo.lineId, discountPct: ldo.discountPct });
              changeNotes.push(`line #${ldo.ordinal} discount overridden to **${ldo.discountPct}%** (non-stacking)`);
            }

            const buyerDetailsPatch: Record<string, string | null> = {};
            if (scopedPlan.deliveryAddress) {
              buyerDetailsPatch.shipToAddress = scopedPlan.deliveryAddress;
              changeNotes.push(`delivery address → **${scopedPlan.deliveryAddress}** (billing address preserved)`);
            }
            if (scopedPlan.billingAddress) {
              buyerDetailsPatch.address = scopedPlan.billingAddress;
              changeNotes.push(`billing address → **${scopedPlan.billingAddress}**`);
            }
            if (scopedPlan.buyerContactName) {
              buyerDetailsPatch.contactName = scopedPlan.buyerContactName;
              changeNotes.push(`contact → **${scopedPlan.buyerContactName}**`);
            }
            if (scopedPlan.buyerPhone) {
              buyerDetailsPatch.phone = scopedPlan.buyerPhone;
              changeNotes.push(`phone → **${scopedPlan.buyerPhone}**`);
            }
            if (scopedPlan.buyerEmail) {
              buyerDetailsPatch.email = scopedPlan.buyerEmail;
              changeNotes.push(`email → **${scopedPlan.buyerEmail}**`);
            }
            if (scopedPlan.buyerTaxId) {
              buyerDetailsPatch.taxId = scopedPlan.buyerTaxId;
              changeNotes.push(`tax ID → **${scopedPlan.buyerTaxId}**`);
            }
            if (scopedPlan.buyerName) {
              changeNotes.push(`buyer name → **${scopedPlan.buyerName}**`);
            }

            const isWorkspaceAdmin =
              scope.capabilities.includes('workspace.update') || scope.capabilities.includes('tax.manage');
            const blockedAdminFields: string[] = [];
            const termsPatch: Record<string, unknown> = {};
            if (scopedPlan.paymentTerms) {
              if (isWorkspaceAdmin) {
                termsPatch.paymentTerms = scopedPlan.paymentTerms;
                changeNotes.push(`payment terms → **${scopedPlan.paymentTerms}**`);
              } else {
                blockedAdminFields.push('Payment Terms');
              }
            }
            if (typeof scopedPlan.validityDays === 'number' && scopedPlan.validityDays >= 1) {
              if (isWorkspaceAdmin) {
                termsPatch.validityDays = scopedPlan.validityDays;
                changeNotes.push(`validity → **${scopedPlan.validityDays} days**`);
              } else {
                blockedAdminFields.push('Quotation Validity');
              }
            }
            if (scopedPlan.deliveryTerms) {
              if (isWorkspaceAdmin) {
                termsPatch.deliveryTerms = scopedPlan.deliveryTerms;
                changeNotes.push(`delivery terms → **${scopedPlan.deliveryTerms}**`);
              } else {
                blockedAdminFields.push('Delivery Terms');
              }
            }
            if (scopedPlan.warrantyTerms) {
              if (isWorkspaceAdmin) {
                termsPatch.warrantyTerms = scopedPlan.warrantyTerms;
                changeNotes.push(`warranty → **${scopedPlan.warrantyTerms}**`);
              } else {
                blockedAdminFields.push('Warranty Terms');
              }
            }
            if (scopedPlan.notes) {
              termsPatch.notes = scopedPlan.notes;
              changeNotes.push(`notes updated`);
            }

            const existingDocCfg =
              ((targetRev.terms as { documentConfig?: Record<string, unknown> } | null)?.documentConfig ?? {}) as {
                customFields?: Array<{ id: string; label: string; value: string; placement: 'header' | 'buyer' | 'summary' | 'footer' }>;
              };
            const docConfigPatch: Record<string, unknown> = {};
            if (scopedPlan.documentTitle) {
              docConfigPatch.documentTitle = scopedPlan.documentTitle;
              changeNotes.push(`document title → **${scopedPlan.documentTitle}**`);
            }
            if (scopedPlan.greetingText) {
              docConfigPatch.greetingText = scopedPlan.greetingText;
              changeNotes.push(`greeting updated`);
            }
            if (scopedPlan.taxOverride) {
              docConfigPatch.taxOverride = scopedPlan.taxOverride;
              changeNotes.push(
                scopedPlan.taxOverride.enabled
                  ? `tax set to **${scopedPlan.taxOverride.label || `${scopedPlan.taxOverride.ratePct}%`}**`
                  : `removed tax/GST`,
              );
            }
            if (scopedPlan.customFieldsToAdd?.length) {
              docConfigPatch.customFields = [
                ...(existingDocCfg.customFields ?? []),
                ...scopedPlan.customFieldsToAdd,
              ];
              changeNotes.push(
                `added field(s): ${scopedPlan.customFieldsToAdd.map((f) => `**${f.label}: ${f.value}**`).join(', ')}`,
              );
            }
            if (scopedPlan.hiddenSectionsPatch && Object.keys(scopedPlan.hiddenSectionsPatch).length > 0) {
              docConfigPatch.hiddenSections = scopedPlan.hiddenSectionsPatch;
              changeNotes.push(`updated visible PDF sections`);
            }

            const freightPatch = scopedPlan.freightCharge
              ? {
                  mode: scopedPlan.freightCharge.mode,
                  amount: scopedPlan.freightCharge.amount ?? '0',
                  currency: targetRev.totals?.currency ?? 'INR',
                  taxable: true,
                  payer: 'buyer' as const,
                }
              : undefined;
            if (scopedPlan.freightCharge) {
              changeNotes.push(
                scopedPlan.freightCharge.mode === 'chargeable'
                  ? `shipping → **${formatBriefMoney(scopedPlan.freightCharge.amount ?? '0', targetRev.totals?.currency ?? 'INR')}**`
                  : `shipping → **${scopedPlan.freightCharge.mode}**`,
              );
            }

            const addLines = scopedPlan.quoteOnlyCustomLine
              ? [
                  {
                    requirementText: `${scopedPlan.quoteOnlyCustomLine.title}${scopedPlan.quoteOnlyCustomLine.note ? ` (${scopedPlan.quoteOnlyCustomLine.note})` : ''}`,
                    entityId: null,
                    itemCode: 'QUOTE-ONLY',
                    itemTitle: scopedPlan.quoteOnlyCustomLine.title,
                    itemKind: 'custom_item' as const,
                    requestedQuantity: scopedPlan.quoteOnlyCustomLine.quantity,
                    quotedQuantity: scopedPlan.quoteOnlyCustomLine.quantity,
                    unit: 'pcs',
                    location: 'default',
                    discountPct: 0,
                    unitPriceOverride: scopedPlan.quoteOnlyCustomLine.unitPrice,
                    currencyOverride: scopedPlan.quoteOnlyCustomLine.currency,
                    excluded: false,
                    excludedAcknowledged: false,
                    overrideReason: scopedPlan.quoteOnlyCustomLine.note
                      ? `Quote-only custom line (${scopedPlan.quoteOnlyCustomLine.note})`
                      : 'Quote-only custom line',
                  },
                ]
              : undefined;
            if (scopedPlan.quoteOnlyCustomLine) {
              changeNotes.push(
                `added quote-only item **${scopedPlan.quoteOnlyCustomLine.quantity} × ${scopedPlan.quoteOnlyCustomLine.title}** at ${formatBriefMoney(scopedPlan.quoteOnlyCustomLine.unitPrice, scopedPlan.quoteOnlyCustomLine.currency)} each (this quote only — not published to catalog)`,
              );
            }

            // Support conversational additional charges (packaging, handling, installation, custom)
            const msgCharges = parseCommercialMessage(ctx.message).facts.additionalCharges ?? [];
            const existingAdditionalCharges = Array.isArray(
              (targetRev.terms as { additionalCharges?: Array<{ id: string; category: string; label: string; amount: string; taxable?: boolean; taxRatePct?: number | null }> } | null)?.additionalCharges,
            )
              ? ((targetRev.terms as { additionalCharges: Array<{ id: string; category: 'shipping' | 'freight' | 'packaging' | 'handling' | 'installation' | 'custom'; label: string; amount: string; currency?: string | null; taxable?: boolean; taxRatePct?: number | null }> }).additionalCharges).map((c) => ({
                  ...c,
                  taxable: c.taxable ?? true,
                }))
              : [];
            let nextAdditionalCharges:
              | Array<{
                  id: string;
                  category: 'shipping' | 'freight' | 'packaging' | 'handling' | 'installation' | 'custom';
                  label: string;
                  amount: string;
                  currency?: string | null;
                  taxable: boolean;
                  taxRatePct?: number | null;
                }>
              | undefined;
            if (msgCharges.length > 0) {
              const merged = [...existingAdditionalCharges];
              for (const mc of msgCharges) {
                const idx = merged.findIndex((c) => c.category === mc.category && c.label.toLowerCase() === mc.label.toLowerCase());
                if (idx >= 0) {
                  merged[idx] = { ...merged[idx], amount: mc.amount };
                } else {
                  merged.push({ ...mc, taxable: mc.taxable ?? true });
                }
                changeNotes.push(`${mc.label} → **${formatBriefMoney(mc.amount, mc.currency ?? targetRev.totals?.currency ?? 'INR')}**`);
              }
              nextAdditionalCharges = merged;
            }

            const hasActualMutation =
              lineUpdates.length > 0 ||
              Boolean(orderDiscountPatch) ||
              Boolean(addLines?.length) ||
              Boolean(scopedPlan.buyerName) ||
              Object.keys(buyerDetailsPatch).length > 0 ||
              Object.keys(termsPatch).length > 0 ||
              Object.keys(docConfigPatch).length > 0 ||
              Boolean(freightPatch) ||
              Boolean(nextAdditionalCharges);

            const updated = hasActualMutation
              ? await this.quotations.patchReview(
                  ws,
                  scope.actorId,
                  scope.effectiveAudience,
                  targetRev.id,
                  {
                    expectedRevision: targetRev.revision,
                    audience: scope.effectiveAudience,
                    editSource: 'ai',
                    ...(scopedPlan.buyerName ? { buyerName: scopedPlan.buyerName } : {}),
                    ...(lineUpdates.length > 0 ? { lineUpdates } : {}),
                    ...(orderDiscountPatch ? { orderDiscount: orderDiscountPatch } : {}),
                    ...(freightPatch ? { freightCharge: freightPatch } : {}),
                    ...(nextAdditionalCharges ? { additionalCharges: nextAdditionalCharges } : {}),
                    ...(addLines ? { addLines } : {}),
                    ...(Object.keys(buyerDetailsPatch).length > 0 ? { buyerDetails: buyerDetailsPatch } : {}),
                    ...(Object.keys(termsPatch).length > 0 ? { terms: termsPatch as never } : {}),
                    ...(Object.keys(docConfigPatch).length > 0 ? { documentConfig: docConfigPatch as never } : {}),
                  },
                  scope.capabilities.includes('conversations.view_all'),
                  { canManageAdminFields: isWorkspaceAdmin },
                )
              : targetRev;
            if (blockedAdminFields.length > 0) {
              changeNotes.push(
                `note: **${blockedAdminFields.join(', ')}** ${blockedAdminFields.length === 1 ? 'is' : 'are'} Admin-controlled and cannot be edited without Workspace Admin permission`,
              );
            }
            preHandledActiveReviewId = updated.id;
            const updGap = deriveQuoteGapModel(updated);
            const cur = updated.totals?.currency ?? 'INR';
            const nextNet = computeDisplayTotal(updated.totals);
            const delta = nextNet.minus(prevNet);
            const deltaSign = delta.gte(0) ? '+' : '';

            let nextDraftCode = targetCase.draftCode ?? null;
            if (hasActualMutation && updGap.canGenerate) {
              const directDraftRes = await tryAuthorizeDirectDraftForTurn(updated, 'scoped_edit', targetCase.workflowId);
              if (directDraftRes) {
                preHandledWorkflow = directDraftRes.workflow;
                nextDraftCode = directDraftRes.artifact.draftCode;
              } else {
                // Preview-first mode: surface updated live Draft Preview Card with Open & Confirm buttons!
                preHandledWorkflow = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  updated.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId, prefetchedReview: updated },
                );
                nextDraftCode = null;
              }
            } else if (!hasActualMutation) {
              preHandledWorkflow = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                updated.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId, prefetchedReview: updated },
              );
            }
            upsertThreadCase({
              caseId: targetCase.caseId,
              workflowId: targetCase.workflowId,
              reviewId: updated.id,
              draftCode: nextDraftCode,
              buyerName: scopedPlan.buyerName ?? targetCase.buyerName ?? null,
              billingAddress: scopedPlan.billingAddress ?? targetCase.billingAddress ?? null,
              deliveryAddress: scopedPlan.deliveryAddress ?? targetCase.deliveryAddress ?? null,
              status: nextDraftCode ? 'draft_created' : updGap.canGenerate ? 'review_ready' : 'awaiting_input',
              lastEditedLineId: editedLineId ?? targetCase.lastEditedLineId ?? null,
              focus: true,
            });
            preHandledDirectText = hasActualMutation
              ? `Updated **${scopedPlan.buyerName ?? targetCase.label}** (r${targetRev.revision} → r${updated.revision}): ${changeNotes.join('; ')}. ` +
                `Net total: **${formatBriefMoney(prevNet.toFixed(2), cur)} → ${formatBriefMoney(nextNet.toFixed(2), cur)}** (${deltaSign}${formatBriefMoney(delta.toFixed(2), cur)})` +
                `${updated.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}.` +
                `${nextDraftCode ? ` Draft **${nextDraftCode}** updated.` : ' Open the preview to edit any field, send more changes in chat, or click **Confirm** to generate the PDF.'}`
              : `No change needed on **${targetCase.label}** (r${updated.revision}): ${changeNotes.join('; ')}. Net total remains **${formatBriefMoney(nextNet.toFixed(2), cur)}**${updated.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}.`;
          } else if (missingQtyLines.length > 0 && scope.capabilities.includes('quotes.review')) {
            // Shared Missing-Field Resolver (5-of-10 ordered list, named partial replies, OR "baaki N each"!)
            const parsedMissing = parseMissingQuantityReply(ctx.message, missingQtyLines);
            if (parsedMissing.kind === 'count_mismatch') {
              const missingNames = missingQtyLines.map((l) => l.itemTitle || l.requirementText).join(', ');
              preHandledDirectText =
                `You sent **${parsedMissing.suppliedCount}** quantity value(s), but **${parsedMissing.expectedCount}** items still need quantities (${missingNames}). ` +
                `Please send all ${parsedMissing.expectedCount} numbers in order, or name each item with its quantity.`;
            } else if (parsedMissing.updates.length > 0) {
              captureUndoSnapshot(targetRev);
              const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, targetRev.id, {
                expectedRevision: targetRev.revision,
                audience: scope.effectiveAudience,
                lineUpdates: parsedMissing.updates.map((u) => ({ lineId: u.lineId, quotedQuantity: u.quantity })),
              });
              preHandledActiveReviewId = updated.id;
              const remainingMissing = updated.lines.filter(
                (l) => !l.excluded && (!l.quotedQuantity || Number(l.quotedQuantity) <= 0),
              );
              const updGap = deriveQuoteGapModel(updated);

              if (remainingMissing.length === 0 && updGap.canGenerate) {
                const directDraftRes = await tryAuthorizeDirectDraftForTurn(
                  updated,
                  'complete_missing_quantities',
                  targetCase.workflowId,
                );
                upsertThreadCase({
                  caseId: targetCase.caseId,
                  workflowId: targetCase.workflowId,
                  reviewId: updated.id,
                  draftCode: directDraftRes?.artifact.draftCode ?? targetCase.draftCode ?? null,
                  status: directDraftRes ? 'draft_created' : 'review_ready',
                  focus: true,
                });
                if (directDraftRes) {
                  preHandledWorkflow = directDraftRes.workflow;
                  preHandledDirectText = directDraftRes.summaryText;
                } else {
                  preHandledWorkflow = await this.workflows.computeContractForReview(
                    ws,
                    ctx.threadId,
                    updated.id,
                    scope.effectiveAudience,
                    scope.capabilities,
                    { turnId: ctx.turnId, prefetchedReview: updated },
                  );
                  const cur = updated.totals?.currency ?? 'INR';
                  preHandledDirectText =
                    `Saved all remaining quantities for **${targetCase.label}** — draft preview ready. ` +
                    `Total: **${formatBriefMoney(updated.totals?.grandTotal ?? updated.totals?.subtotal, cur)}**` +
                    `${updated.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}. Open the preview to edit any field, send changes in chat, or click **Confirm** to generate the PDF.`;
                }
              } else {
                upsertThreadCase({
                  caseId: targetCase.caseId,
                  workflowId: targetCase.workflowId,
                  reviewId: updated.id,
                  status: 'awaiting_input',
                  focus: true,
                });
                const savedPart = parsedMissing.updates.map((u) => `${u.label} (${u.quantity})`).join(', ');
                const remNames = remainingMissing.map((l) => l.itemTitle || l.requirementText).join(', ');
                preHandledDirectText =
                  `Saved ${savedPart} on **${targetCase.label}**. ` +
                  (remainingMissing.length > 0
                    ? `What quantities do you need for the remaining **${remainingMissing.length}** item(s): ${remNames}?`
                    : `All quantities are saved; resolve any remaining item gap to finalize the draft.`);
              }
            } else if (scopedPlan.kind === 'resume_only') {
              preHandledActiveReviewId = targetRev.id;
              upsertThreadCase({
                caseId: targetCase.caseId,
                workflowId: targetCase.workflowId,
                reviewId: targetRev.id,
                status: 'awaiting_input',
                focus: true,
              });
              const remNames = missingQtyLines.map((l) => l.itemTitle || l.requirementText).join(', ');
              preHandledDirectText = `Resumed **${targetCase.label}**. Still waiting for quantities on **${missingQtyLines.length}** item(s): ${remNames}.`;
            }
          } else if (scopedPlan.kind === 'resume_only') {
            preHandledActiveReviewId = targetRev.id;
            preHandledWorkflow = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              targetRev.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId, prefetchedReview: targetRev },
            );
            upsertThreadCase({
              caseId: targetCase.caseId,
              workflowId: preHandledWorkflow.workflowId,
              reviewId: targetRev.id,
              status:
                preHandledWorkflow.state === 'needs_decision' || preHandledWorkflow.state === 'needs_quantities'
                  ? 'awaiting_input'
                  : targetCase.status,
              focus: true,
            });
            const cur = targetRev.totals?.currency ?? 'INR';
            const blockers =
              preHandledWorkflow.state === 'needs_decision'
                ? ((preHandledWorkflow.nextAction?.payload?.blockingDecisions as Array<{ message: string }> | undefined) ?? [])
                : [];
            preHandledDirectText =
              blockers.length > 0
                ? `Resumed **${targetCase.label}** (${activeUnexcluded.length} line(s)). Please resolve: ${blockers.map((b) => b.message).join(' ')}`
                : `Resumed **${targetCase.label}** (${activeUnexcluded.length} line(s), net **${formatBriefMoney(targetRev.totals?.grandTotal ?? targetRev.totals?.subtotal, cur)}**). What would you like to change?`;
          }
        }
      }
    }

    // 1e) Conversational Catalog Learning into pgvector (for genuinely missing products):
    //     When an active review has unmatched lines OR the previous turn recorded unmatched items
    //     and the user replies with a unit price + description/specs (+ optional SKU), save the
    //     product into the workspace's catalog & pgvector index (for authorized Admins/Owners when
    //     not explicitly "quote only") and immediately patch/create the quotation!
    if (
      preHandledDirectText === null &&
      ctx.attachmentIds.length === 0 &&
      scope.actorId &&
      scope.capabilities.includes('quotes.review') &&
      parsed.task !== 'greeting' &&
      parsed.task !== 'platform_help' &&
      parsed.task !== 'schedule_action' &&
      parsed.task !== 'schedule_read'
    ) {
      const candidateReviewId =
        preHandledActiveReviewId ??
        nextCases.find((c) => c.caseId === nextFocusedCaseId)?.reviewId ??
        ctx.memory.activeReviewId ??
        null;
      const openReviewForIntake = candidateReviewId
        ? await this.quotations
            .getReview(ws, candidateReviewId, scope.effectiveAudience, preActorScope)
            .catch(() => null)
        : null;
      const unmatchedReviewLines =
        openReviewForIntake && openReviewForIntake.status !== 'CANCELLED'
          ? openReviewForIntake.lines.filter((l) => !l.excluded && !l.entityId && !l.unitPrice)
          : [];
      const intakeCandidates: UnresolvedCatalogCandidate[] =
        unmatchedReviewLines.length > 0
          ? unmatchedReviewLines.map((l) => ({
              lineId: l.id,
              ordinal: l.ordinal,
              title: l.itemTitle ?? l.requirementText,
              quantity: l.quotedQuantity ?? l.requestedQuantity ?? null,
              unit: l.unit ?? null,
            }))
          : (nextPendingMissingCatalogItems ?? []).map((item, idx) => ({
              lineId: null,
              ordinal: idx + 1,
              title: item.title,
              quantity: item.quantity,
              unit: item.unit,
            }));

      const intake =
        intakeCandidates.length > 0
          ? parseConversationalCatalogIntake(ctx.message, intakeCandidates, ws)
          : null;

      if (intake) {
        const canSaveToCatalog =
          scope.capabilities.includes('knowledge.import') &&
          scope.capabilities.includes('knowledge.publish') &&
          Boolean(this.knowledgePublication);

        let savedEntityId: string | null = null;
        let savedSku = intake.sku;
        let persistedToCatalog = false;
        let vectorIndexed = false;
        let catalogSaveNote = '';

        if (intake.saveToCatalog && canSaveToCatalog && this.knowledgePublication) {
          const idemKey = `chat-intake:${ctx.turnId}:${createHash('sha256')
            .update(`${intake.sku}|${intake.productName}|${intake.unitPrice}`)
            .digest('hex')
            .slice(0, 16)}`;
          try {
            const created = await this.knowledgePublication.submitManual(
              ws,
              scope.actorId,
              {
                kind: 'product',
                sku: intake.sku,
                productName: intake.productName,
                variant: intake.variant,
                unit: intake.unit,
                specsAndConditions: intake.description,
                priceAmount: Number(intake.unitPrice),
                currency: intake.currency,
                onHandQty: intake.onHandQty,
                visibility: 'buyer_facing',
              },
              true,
              idemKey,
              ctx.requestId,
            );
            savedEntityId = created.entityId ?? null;
            savedSku = created.entityKey || intake.sku;
            persistedToCatalog = Boolean(created.published || created.replayed);
            if (created.sourceId && this.knowledgeIndex) {
              const idxRes = await this.knowledgeIndex.indexSourceNow(ws, created.sourceId).catch(() => null);
              vectorIndexed = Boolean(idxRes?.indexed && idxRes.activated);
            }
            this.retrieval.invalidateWorkspaceCache?.(ws);
            catalogSaveNote = vectorIndexed
              ? `Saved **${intake.productName}** (\`${savedSku}\`, ${formatBriefMoney(intake.unitPrice, intake.currency)}/${intake.unit}) to your **Product Catalog & AI search index (pgvector)** for future quotes and searches.`
              : `Saved **${intake.productName}** (\`${savedSku}\`, ${formatBriefMoney(intake.unitPrice, intake.currency)}/${intake.unit}) to your **Product Catalog** (vector indexing queued).`;
          } catch (err) {
            this.logger.warn(
              { err: err instanceof Error ? err.message : 'unknown' },
              'Conversational catalog persistence failed; falling back to quote-only line',
            );
            catalogSaveNote = `Could not persist **${intake.productName}** to the shared catalog right now, so I added it at ${formatBriefMoney(intake.unitPrice, intake.currency)}/${intake.unit} for this quotation.`;
          }
        } else if (!intake.saveToCatalog) {
          catalogSaveNote = `Added **${intake.productName}** at ${formatBriefMoney(intake.unitPrice, intake.currency)}/${intake.unit} for **this quotation only** (not saved to your catalog).`;
        } else {
          catalogSaveNote = `Added **${intake.productName}** at ${formatBriefMoney(intake.unitPrice, intake.currency)}/${intake.unit} for **this quotation only** (permanent catalog additions require Admin/Owner permissions).`;
        }

        if (openReviewForIntake && intake.targetLineId) {
          captureUndoSnapshot(openReviewForIntake);
          const origLine = openReviewForIntake.lines.find((l) => l.id === intake.targetLineId);
          const updated = await this.quotations.patchReview(
            ws,
            scope.actorId,
            scope.effectiveAudience,
            openReviewForIntake.id,
            savedEntityId
              ? {
                  expectedRevision: openReviewForIntake.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: [
                    {
                      lineId: intake.targetLineId,
                      entityId: savedEntityId,
                      unit: intake.unit,
                      overrideReason: `Added to workspace catalog (${savedSku}) via chat`,
                    },
                  ],
                }
              : {
                  expectedRevision: openReviewForIntake.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: [
                    {
                      lineId: intake.targetLineId,
                      excluded: true,
                      excludedAcknowledged: true,
                      overrideReason: 'Replaced with quote-only custom item',
                    },
                  ],
                  addLines: [
                    {
                      requirementText: origLine?.requirementText ?? intake.productName,
                      entityId: null,
                      itemCode: 'QUOTE-ONLY',
                      itemTitle: intake.productName,
                      itemKind: 'custom_item',
                      requestedQuantity: origLine?.requestedQuantity ?? intake.quantity ?? '1',
                      quotedQuantity: origLine?.quotedQuantity ?? intake.quantity ?? '1',
                      unit: intake.unit,
                      location: origLine?.location ?? 'default',
                      discountPct: Number(origLine?.discountPct ?? 0),
                      unitPriceOverride: intake.unitPrice,
                      currencyOverride: intake.currency,
                      excluded: false,
                      excludedAcknowledged: false,
                      overrideReason: `Quote-only custom item (${intake.description.slice(0, 120)})`,
                    },
                  ],
                },
          );
          preHandledActiveReviewId = updated.id;
          nextPendingMissingCatalogItems = null;
          const updGap = deriveQuoteGapModel(updated);
          const targetCase =
            nextCases.find((c) => c.reviewId === updated.id) ??
            nextCases.find((c) => c.caseId === nextFocusedCaseId) ??
            null;
          const wfId = targetCase?.workflowId ?? this.workflows.newWorkflowId();

          if (updGap.canGenerate) {
            const directDraftRes = await tryAuthorizeDirectDraftForTurn(updated, 'catalog_intake_complete', wfId);
            if (directDraftRes) {
              preHandledWorkflow = directDraftRes.workflow;
              upsertThreadCase({
                caseId: targetCase?.caseId,
                workflowId: directDraftRes.workflow.workflowId,
                reviewId: updated.id,
                draftCode: directDraftRes.artifact.draftCode,
                status: 'draft_created',
                focus: true,
              });
              preHandledDirectText = `${catalogSaveNote}\n\n${directDraftRes.summaryText}`;
            } else {
              preHandledWorkflow = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                updated.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId, prefetchedReview: updated },
              );
              upsertThreadCase({
                caseId: targetCase?.caseId,
                workflowId: preHandledWorkflow.workflowId,
                reviewId: updated.id,
                status: 'review_ready',
                focus: true,
              });
              preHandledDirectText = `${catalogSaveNote}\n\nYour draft quotation preview is ready below — click **Open** to inspect or edit any field, or click **Confirm** to generate the PDF.`;
            }
          } else {
            const remUnmatched = updated.lines.filter((l) => !l.excluded && !l.entityId && !l.unitPrice);
            const remQty = updated.lines.filter((l) => !l.excluded && (!l.quotedQuantity || Number(l.quotedQuantity) <= 0));
            const followParts: string[] = [catalogSaveNote];
            if (remUnmatched.length > 0) {
              followParts.push(
                `Still missing catalog details for **${remUnmatched.length}** item(s): ${remUnmatched.map((l) => `**${l.itemTitle ?? l.requirementText}**`).join(', ')}. Share their unit price & short description (or say *"skip"* to generate the quotation now).`,
              );
            }
            if (remQty.length > 0) {
              followParts.push(
                `What quantities do you need for: ${remQty.map((l) => l.itemTitle ?? l.requirementText).join(', ')}?`,
              );
            }
            preHandledDirectText = followParts.join('\n\n');
          }
        } else if (nextPendingMissingCatalogItems && nextPendingMissingCatalogItems.length > 0) {
          const matchedPending = nextPendingMissingCatalogItems.find(
            (p) => p.title.toLowerCase() === intake.productName.toLowerCase(),
          ) ?? nextPendingMissingCatalogItems[0];
          const remainingPending = nextPendingMissingCatalogItems.filter((p) => p !== matchedPending);
          nextPendingMissingCatalogItems = remainingPending.length > 0 ? remainingPending : null;

          const createdRev = await this.quotations.createReview(
            ws,
            scope.actorId,
            scope.effectiveAudience,
            {
              threadId: ctx.threadId,
              audience: scope.effectiveAudience,
              buyerName: matchedPending.buyerName ?? null,
              lines: [
                {
                  requirementText: matchedPending.title,
                  requestedCode: persistedToCatalog ? savedSku : null,
                  entityId: savedEntityId,
                  itemCode: persistedToCatalog ? savedSku : 'QUOTE-ONLY',
                  itemTitle: intake.productName,
                  itemKind: persistedToCatalog ? 'product_variant' : 'custom_item',
                  requestedQuantity: matchedPending.quantity ?? '1',
                  quotedQuantity: matchedPending.quantity ?? '1',
                  unit: intake.unit,
                  location: 'default',
                  discountPct: matchedPending.discountPct ?? 0,
                  unitPriceOverride: savedEntityId ? null : intake.unitPrice,
                  currencyOverride: savedEntityId ? null : intake.currency,
                  excluded: false,
                  excludedAcknowledged: false,
                  overrideReason: persistedToCatalog
                    ? `Added to workspace catalog (${savedSku}) via chat`
                    : `Quote-only custom item (${intake.description.slice(0, 120)})`,
                },
              ],
            },
            false,
            { skipThreadAccessCheck: true },
          );
          preHandledActiveReviewId = createdRev.id;
          const updGap = deriveQuoteGapModel(createdRev);
          const wfId = this.workflows.newWorkflowId();
          const directDraftRes = updGap.canGenerate
            ? await tryAuthorizeDirectDraftForTurn(createdRev, 'catalog_intake_complete', wfId)
            : null;
          upsertThreadCase({
            workflowId: directDraftRes?.workflow.workflowId ?? wfId,
            reviewId: createdRev.id,
            draftCode: directDraftRes?.artifact.draftCode ?? null,
            buyerName: matchedPending.buyerName ?? null,
            status: directDraftRes ? 'draft_created' : 'review_ready',
            focus: true,
          });
          if (directDraftRes) {
            preHandledWorkflow = directDraftRes.workflow;
            preHandledDirectText = `${catalogSaveNote}\n\n${directDraftRes.summaryText}`;
          } else {
            preHandledWorkflow = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              createdRev.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId, prefetchedReview: createdRev },
            );
            preHandledDirectText = `${catalogSaveNote}\n\nYour draft quotation preview with **${intake.productName}** is ready below — click **Open** to edit any field, or click **Confirm** to generate the PDF.`;
          }
        }
      }
    }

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

    // Bounded concurrency (max 8 parallel requirement branches) to protect DB pool & provider quotas
    // while keeping multi-item turns responsive and preserving exact requirement order.
    const runRequirement = async (req: (typeof requirements)[number], idx: number): Promise<RequirementExecutionResult> => {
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
    };

    const MAX_REQ_CONCURRENCY = 3;
    if (preHandledDirectText === null) {
      const settled = new Array<RequirementExecutionResult>(requirements.length);

      // Single-transaction batched SKU pre-resolver for multi-SKU quote turns:
      // Resolves 2..N SKUs (including exact, separator-normalized, OCR O<->0/I<->1,
      // zero-padding, and unambiguous single-char typos) in ONE DB transaction instead
      // of 3*N parallel transactions — preventing Supabase pool saturation (EMAXCONNSESSION)
      // while cutting multi-SKU latency drastically!
      const bulkSkuIndices: number[] = [];
      if (
        ctx.options?.simulateRequirementFailureIndex === undefined &&
        !ctx.onlyRequirementIds &&
        typeof this.retrieval.bulkLookup === 'function'
      ) {
        for (let i = 0; i < requirements.length; i += 1) {
          const r = requirements[i];
          if (
            r.intent === 'quote_workflow' &&
            r.structuredSelection &&
            r.entityRefs.length === 1 &&
            r.entityRefs[0].kind === 'sku_or_code' &&
            !r.entityRefs[0].resolvedEntityId
          ) {
            bulkSkuIndices.push(i);
          }
        }
      }

      if (bulkSkuIndices.length >= 2) {
        const bulkStarted = Date.now();
        try {
          const bulkRes = await this.retrieval.bulkLookup(ws, {
            items: bulkSkuIndices.map((idx) => {
              const r = requirements[idx];
              return {
                ref: r.id,
                query: r.entityRefs[0].raw,
                description: r.rawText,
                quantity: r.quantity ?? undefined,
              };
            }),
            projection: scope.effectiveAudience,
          });
          const bulkDur = Date.now() - bulkStarted;
          const asOfMs = new Date(scope.currentTime).getTime();

          for (let bi = 0; bi < bulkSkuIndices.length; bi += 1) {
            const reqIdx = bulkSkuIndices[bi];
            const req = requirements[reqIdx];
            const hit = bulkRes?.results?.[bi];
            if (!hit) continue;

            if (hit.status === 'matched') {
              const eKind =
                (hit.entity as { entityKind?: string }).entityKind ?? 'product_variant';
              const priceOutcome = selectEligiblePriceObservations(
                hit.prices.map((p) => ({
                  valueState: p.state,
                  amount: p.amount,
                  currency: p.currency,
                  basis: p.basis,
                  priceListScope: p.scope,
                  minQuantity: p.minQuantity,
                  validFrom: p.validFrom ?? null,
                  validTo: p.validTo ?? null,
                  observedAt: p.observedAt ?? null,
                  evidenceId: p.evidenceId,
                })),
                {
                  asOfMs,
                  requestedQty: req.quantity ? new Decimal(req.quantity) : null,
                  buyerScope: req.buyerScope ?? null,
                },
              );
              const supportedClaims: Claim[] = [];
              const conditionalClaims: Claim[] = [];
              const gaps: TurnGap[] = [];
              const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
              const correctionNote = (hit as { correctionReason?: string | null }).correctionReason ?? null;

              if (priceOutcome.status === 'resolved') {
                const chosenP = priceOutcome.chosen;
                const amount = priceOutcome.effectiveAmount;
                supportedClaims.push({
                  requirementId: req.id,
                  subjectId: hit.entity.entityId,
                  subjectCode: hit.entity.code,
                  subjectTitle: hit.entity.title,
                  entityKind: eKind,
                  field: eKind === 'service_offering' ? 'service_rate' : 'price',
                  typedValue: formatBriefMoney(amount, chosenP.currency ?? 'INR'),
                  unit: chosenP.basis,
                  currency: chosenP.currency,
                  basis: chosenP.basis,
                  verdict: 'supported',
                  reason: correctionNote ?? (chosenP.priceListScope ? `Price list: ${chosenP.priceListScope}` : null),
                  evidenceRefs: [
                    {
                      evidenceId: chosenP.evidenceId,
                      entityId: hit.entity.entityId,
                      sourceId: null,
                      sourceVersionId: null,
                      factId: null,
                      locator: null,
                      observedAt: chosenP.observedAt,
                      visibility: 'buyer_facing',
                    },
                  ],
                });
                if (isSelectableCatalogKind(eKind)) {
                  displayedItems.push({
                    entityId: hit.entity.entityId,
                    entityKind: eKind,
                    code: hit.entity.code,
                    title: hit.entity.title,
                    priceAmount: amount,
                    currency: chosenP.currency,
                    basis: chosenP.basis,
                  });
                }
              } else {
                gaps.push({
                  requirementId: req.id,
                  kind:
                    priceOutcome.status === 'stale'
                      ? 'stale_data'
                      : priceOutcome.status === 'conflicting'
                        ? 'conflicting_evidence'
                        : 'identity_found_fact_missing',
                  message: `${hit.entity.code} (${hit.entity.title}): price requires confirmation before quoting.`,
                  retryable: false,
                });
                if (isSelectableCatalogKind(eKind)) {
                  displayedItems.push({
                    entityId: hit.entity.entityId,
                    entityKind: eKind,
                    code: hit.entity.code,
                    title: hit.entity.title,
                  });
                }
              }

              if (req.quantity && hit.stockStatus === 'unknown') {
                gaps.push({
                  requirementId: req.id,
                  kind: 'identity_found_fact_missing',
                  message: `${hit.entity.code}: No quantity was reported for this item.`,
                  retryable: false,
                });
              }

              settled[reqIdx] = {
                requirement: req,
                status:
                  supportedClaims.length > 0 && gaps.length === 0
                    ? 'verified'
                    : supportedClaims.length > 0 || conditionalClaims.length > 0
                      ? 'partial'
                      : 'unverified',
                branchOutcomes: [
                  {
                    requirementId: req.id,
                    route: 'exact',
                    status: 'ok',
                    candidates: 1,
                    coverage: 'complete',
                    duration: bulkDur,
                    safeError: null,
                  },
                ],
                supportedClaims,
                conditionalClaims,
                gaps,
                clarification: null,
                actions: [],
                displayedItems,
                sourceVersions: [],
                recoveryReason: hit.via === 'corrected' ? 'identifier_typo_corrected' : null,
              };
            } else if (hit.status === 'ambiguous') {
              const candList = hit.candidates.slice(0, 5);
              const clarif = `Multiple close catalog codes matched "${req.entityRefs[0].raw}": ${candList.map((c) => `${c.code} (${c.title})`).join(', ')}.`;
              settled[reqIdx] = {
                requirement: req,
                status: 'partial',
                branchOutcomes: [
                  {
                    requirementId: req.id,
                    route: 'exact',
                    status: 'ok',
                    candidates: candList.length,
                    coverage: 'complete',
                    duration: bulkDur,
                    safeError: null,
                  },
                ],
                supportedClaims: [],
                conditionalClaims: [],
                gaps: [
                  {
                    requirementId: req.id,
                    kind: 'ambiguous_identity',
                    message: clarif,
                    retryable: false,
                    candidates: candList,
                  },
                ],
                clarification: clarif,
                actions: [{ kind: 'clarify', label: 'Choose exact item' }],
                displayedItems: [],
                sourceVersions: [],
                recoveryReason: null,
              };
            } else {
              settled[reqIdx] = {
                requirement: req,
                status: 'unverified',
                branchOutcomes: [
                  {
                    requirementId: req.id,
                    route: 'exact',
                    status: 'empty',
                    candidates: 0,
                    coverage: 'complete',
                    duration: bulkDur,
                    safeError: null,
                  },
                ],
                supportedClaims: [],
                conditionalClaims: [],
                gaps: [
                  {
                    requirementId: req.id,
                    kind: 'scoped_exact_absence',
                    message: `No active published record matched "${req.entityRefs[0].raw}" in the ${scope.effectiveAudience} catalog.`,
                    retryable: false,
                  },
                ],
                clarification: null,
                actions: [],
                displayedItems: [],
                sourceVersions: [],
                recoveryReason: null,
              };
            }
          }
        } catch (err) {
          this.logger.warn(
            { err: err instanceof Error ? err.message : 'unknown' },
            'Batched SKU pre-resolver failed; falling back to per-requirement execution',
          );
        }
      }

      const pendingIndices = requirements
        .map((_, idx) => idx)
        .filter((idx) => settled[idx] === undefined);

      let nextCursor = 0;
      const workerCount = Math.min(MAX_REQ_CONCURRENCY, Math.max(1, pendingIndices.length));
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const pos = nextCursor;
            nextCursor += 1;
            if (pos >= pendingIndices.length) break;
            const i = pendingIndices[pos];
            settled[i] = await runRequirement(requirements[i], i);
          }
        }),
      );
      reqResults.push(...settled);
    }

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
    let directResponseText: string | null = preHandledDirectText;
    let workflowContract: WorkflowInteractionContract | null = preHandledWorkflow;
    let nextActiveReviewId: string | null = preHandledActiveReviewId ?? ctx.memory.activeReviewId ?? null;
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
    const isWorkflowDefer = requirements.length === 1 && requirements[0].intent === 'workflow_defer';
    const isWorkflowObjection = requirements.length === 1 && requirements[0].intent === 'workflow_objection';
    const isQuoteDocumentAction =
      requirements.length === 1 &&
      requirements[0].intent === 'quote_document_action' &&
      Boolean(requirements[0].quoteDocumentRef);
    const isPureQuoteStart =
      requirements.length === 1 &&
      requirements[0].intent === 'quote_workflow' &&
      requirements[0].queryMode === 'no_retrieval';
    const isQuoteDiscovery =
      preHandledDirectText === null &&
      requirements.length >= 1 &&
      requirements.every((r) => r.intent === 'quote_workflow') &&
      requirements.some((r) => r.queryMode === 'discovery');
    const isStructuredQuoteLines =
      preHandledDirectText === null &&
      requirements.length > 0 &&
      requirements.every((r) => r.intent === 'quote_workflow' && r.structuredSelection);

    const actorScope: ConversationActorScope | undefined = scope.actorId
      ? { userId: scope.actorId, canViewAll: scope.capabilities.includes('conversations.view_all') }
      : undefined;
    let nextPendingQuoteStart = false;
    let nextPendingQuoteContext: ThreadMemoryState['pendingQuoteContext'] = ctx.memory.pendingQuoteContext ?? null;
    let nextActiveSelection: ActiveSelectionPointer | null = ctx.memory.activeSelection ?? null;
    let nextSelectionHistory: ActiveSelectionPointer[] = ctx.memory.selectionHistory ?? [];
    let nextPriorReviewIds: string[] = ctx.memory.priorReviewIds ?? [];
    let quoteDiscoveryEmittedItems: DisplayedItemMemory[] = [];
    const pushPriorReview = (prevId: string | null | undefined, newId: string | null | undefined) => {
      if (prevId && prevId !== newId && !nextPriorReviewIds.includes(prevId)) {
        nextPriorReviewIds = [...nextPriorReviewIds.slice(-7), prevId];
      }
    };

    if (preHandledDirectText !== null) {
      // Already handled cleanly by Pre-Handler Multi-Case Router (0 discovery/embedding/OCR calls!)
    } else if (isMetaClarify) {
      const currentWf = await this.workflows.getThreadWorkflow(ws, ctx.threadId, scope.effectiveAudience, scope.capabilities);
      directResponseText = this.workflows.explainActiveWorkflowField(
        currentWf.workflow?.nextAction ?? null,
        parsed.language,
      );
      workflowContract = currentWf.workflow;
    } else if (isWorkflowDefer) {
      // User asked us to wait ("no this i'll tell you the product..."): retire irrelevant pending selection panels,
      // keep any confirmed review untouched, make zero searches, and keep pendingQuoteStart ready for their next turn.
      await this.workflows.retireOpenSelectionActions(ws, ctx.threadId);
      workflowContract = null;
      nextPendingQuoteStart = true;
      nextPendingQuoteContext = null;
      nextActiveSelection = null;
      directResponseText =
        parsed.language === 'hinglish' || parsed.language === 'hi'
          ? 'Theek hai, main ruk raha hoon. Jab aap ready hon to product ya service aur quantity bata dijiye, ya RFQ file attach kar dijiye.'
          : 'Got it — I’ll wait. Tell me which product or service and quantity you want to quote (or attach an RFQ) whenever you’re ready.';
    } else if (isWorkflowObjection) {
      // Presentation / cardinality objection ("but i onlt asked for 1 model to add why are you showing 6 models?"):
      // Acknowledge the mismatch, use the earlier named model & verified evidence WITHOUT launching a new discovery session,
      // preserve quantity (e.g. 200) and buyer/address, and resolve to 1 line when uniquely supported!
      const priorCtx = ctx.memory.pendingQuoteContext ?? null;
      const priorQuoteTurn = [...(ctx.memory.recentTurns ?? [])]
        .reverse()
        .find((t) => t.task === 'start_or_resume_quote' && t.messageText.length > 15);
      const sourceText = priorCtx?.rawMessage ?? priorQuoteTurn?.messageText ?? '';
      const parsedPrior = sourceText ? parseCommercialMessage(sourceText) : null;
      const priorStripped = (parsedPrior?.eligibleItemText ?? sourceText)
        .replace(
          /^(?:please\s+|pls\s+)?(?:(?:i|we)\s+(?:need|want|would\s+like)\s+to\s+|(?:can|could)\s+you\s+)?(?:create|make|prepare|generate|draft|start|build)\s+(?:a\s+|an\s+|the\s+|my\s+)?(?:quot(?:e|ation)|qout(?:e|ation)|estimate|proforma)(?:\s+(?:for|of|with))?\s*/i,
          '',
        )
        .trim();
      const priorPlain = priorStripped ? splitPlainOfferingRequirements(priorStripped)[0] : null;
      const targetQuery = priorCtx?.normalizedQuery ?? priorPlain?.query ?? '';
      const preservedQty = priorCtx?.quantity ?? priorPlain?.quantity ?? ctx.memory.activeConstraints?.quantity ?? null;
      const preservedUnit = priorCtx?.unit ?? priorPlain?.unit ?? null;
      const preservedFacts = priorCtx?.commercialFacts ?? parsedPrior?.facts ?? null;
      const targetMeasures = priorCtx?.hardPredicates?.length
        ? priorCtx.hardPredicates.filter((p) => p.kind === 'measure')
        : targetQuery
          ? extractMeasurePredicates(targetQuery)
          : [];

      const priorPool = ctx.memory.displayedLists?.at(-1)?.items ?? [];
      const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
      const targetNorm = normKey(targetQuery);
      const targetCapPred = targetMeasures.find((m) => m.field === 'capacity');
      const targetCapMl = targetCapPred ? convertUnit(targetCapPred.value, targetCapPred.unit ?? 'ml', 'volume')?.value.toNumber() ?? null : null;

      let narrowed = priorPool.filter((it) => {
        if (!targetNorm) return true;
        const titleNorm = normKey(it.title);
        if (titleNorm === targetNorm) return true;
        // If capacity predicate exists, enforce unit-converted capacity compatibility against item title
        if (targetCapMl !== null) {
          const itemVolM = /(\d+(?:\.\d+)?)\s*(ml|l|ltrs?|liters?|litres?)\b/i.exec(it.title);
          if (itemVolM) {
            const itemMl = convertUnit(itemVolM[1], itemVolM[2], 'volume')?.value.toNumber() ?? null;
            if (itemMl !== null && itemMl !== targetCapMl) return false;
          }
        }
        const toks = targetNorm.split(' ').filter((w) => w.length >= 2);
        return toks.length > 0 && toks.every((tok) => titleNorm.includes(tok));
      });
      const exactTitleNarrowed = narrowed.filter((it) => normKey(it.title) === targetNorm);
      if (exactTitleNarrowed.length === 1) narrowed = exactTitleNarrowed;

      if (narrowed.length === 1 && scope.actorId && scope.capabilities.includes('quotes.review')) {
        const only = narrowed[0];
        const initialBuyerDetails: Record<string, string | null> = {};
        if (preservedFacts?.buyerContactName) initialBuyerDetails.contactName = preservedFacts.buyerContactName;
        if (preservedFacts?.buyerPhone) initialBuyerDetails.phone = preservedFacts.buyerPhone;
        if (preservedFacts?.buyerEmail) initialBuyerDetails.email = preservedFacts.buyerEmail;
        if (preservedFacts?.buyerAddress) initialBuyerDetails.address = preservedFacts.buyerAddress;
        if (preservedFacts?.buyerTaxId) initialBuyerDetails.taxId = preservedFacts.buyerTaxId;

        await this.workflows.retireOpenSelectionActions(ws, ctx.threadId);
        const review = await this.quotations.createReview(ws, scope.actorId, scope.effectiveAudience, {
          threadId: ctx.threadId,
          audience: scope.effectiveAudience,
          buyerName: preservedFacts?.buyerName ?? null,
          ...(Object.keys(initialBuyerDetails).length > 0 ? { buyerDetails: initialBuyerDetails } : {}),
          lines: [
            {
              requirementText: targetQuery || only.title,
              requestedCode: only.code,
              entityId: only.entityId,
              itemCode: only.code,
              itemTitle: only.title,
              itemKind: only.entityKind === 'service_offering' ? 'service_offering' : 'product_variant',
              requestedQuantity: preservedQty,
              quotedQuantity: preservedQty,
              unit: preservedUnit,
              location: 'default',
              discountPct: preservedFacts?.discountPct ?? 0,
              excluded: false,
              excludedAcknowledged: false,
            },
          ],
        });
        nextActiveReviewId = review.id;
        nextPendingQuoteContext = null;
        nextExplicitSelected = [
          {
            entityId: only.entityId,
            entityKind: only.entityKind ?? 'product_variant',
            code: only.code,
            title: only.title,
            quantity: preservedQty,
            unit: preservedUnit,
          },
        ];
        workflowContract = await this.workflows.computeContractForReview(
          ws,
          ctx.threadId,
          review.id,
          scope.effectiveAudience,
          scope.capabilities,
          { turnId: ctx.turnId },
        );
        const curCode = review.totals?.currency ?? 'INR';
        const totalAmt = review.totals?.grandTotal ?? review.totals?.subtotal ?? null;
        const missingBuyer =
          workflowContract.nextAction?.kind === 'provide_quote_details'
            ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
            : [];
        const followUpQ =
          missingBuyer.length === 1 && missingBuyer[0] === 'phone'
            ? 'What phone number should I put on the quotation?'
            : missingBuyer.length >= 1
              ? 'Please share the missing client details below.'
              : 'Review the details below when you’re ready.';
        directResponseText =
          `You’re right — I shouldn’t have shown extra models when you asked for one. ` +
          `I’ve narrowed it to **${only.title}** (\`${only.code}\`)${preservedQty ? ` for **${preservedQty}${preservedUnit ? ` ${preservedUnit}` : ''}**` : ''}` +
          `${preservedFacts?.buyerName ? ` for **${preservedFacts.buyerName}**` : ''}.` +
          `${totalAmt && Number(totalAmt) > 0 ? ` The subtotal is **${formatBriefMoney(totalAmt, curCode)}** before tax.` : ''} ${followUpQ}`;
      } else if (narrowed.length > 1) {
        const list = narrowed
          .slice(0, 4)
          .map((m, i) => `${i + 1}. **${m.title}** (\`${m.code}\`)`)
          .join('\n');
        directResponseText = `You’re right — the earlier list included unrelated options. Between these matching variants${preservedQty ? ` (keeping quantity **${preservedQty}**)` : ''}, which one should I quote?\n\n${list}`;
      } else {
        await this.workflows.retireOpenSelectionActions(ws, ctx.threadId);
        nextPendingQuoteStart = true;
        directResponseText =
          'You’re right — I shouldn’t have shown multiple models. Please confirm the exact model name or code you want, and I’ll quote only that item.';
      }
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
      const fallbackDiscountPct = commercialFacts?.discountPct ?? 0;
      const reviewLines = requirements.map((req, idx) => {
        const exec = reqResults[idx];
        const matched = exec?.displayedItems[0] ?? null;
        const skuRaw = req.entityRefs.find((e) => e.kind === 'sku_or_code' || e.kind === 'ordinal_ref')?.raw ?? req.rawText;
        const resolvedId = matched?.entityId ?? req.entityRefs.find((e) => e.resolvedEntityId)?.resolvedEntityId ?? null;
        const matchedKind = matched?.entityKind ?? exec?.supportedClaims[0]?.entityKind ?? 'product_variant';
        const effectiveLineDiscount =
          req.discountPct !== null && req.discountPct !== undefined ? req.discountPct : fallbackDiscountPct;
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
          discountPct: effectiveLineDiscount,
          ...(req.discountAmount ? { discountAmount: req.discountAmount } : {}),
          ...(req.unitPriceOverride ? { unitPriceOverride: req.unitPriceOverride } : {}),
          ...(req.taxRatePct !== null && req.taxRatePct !== undefined ? { taxRatePct: req.taxRatePct } : {}),
          ...(req.hsnSacCode ? { hsnSacCode: req.hsnSacCode } : {}),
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
      if (commercialFacts?.buyerCity) initialBuyerDetails.city = commercialFacts.buyerCity;
      if (commercialFacts?.buyerState) initialBuyerDetails.state = commercialFacts.buyerState;
      if (commercialFacts?.buyerStateCode) initialBuyerDetails.stateCode = commercialFacts.buyerStateCode;
      if (commercialFacts?.buyerPostalCode) initialBuyerDetails.postalCode = commercialFacts.buyerPostalCode;
      if (commercialFacts?.buyerCountry) initialBuyerDetails.country = commercialFacts.buyerCountry;
      if (commercialFacts?.buyerShipToAddress) {
        initialBuyerDetails.shipToAddress = commercialFacts.buyerShipToAddress;
      }
      if (commercialFacts?.buyerShipToName) {
        initialBuyerDetails.shipToName = commercialFacts.buyerShipToName;
      }
      if (commercialFacts?.buyerShipToContactName) initialBuyerDetails.shipToContactName = commercialFacts.buyerShipToContactName;
      if (commercialFacts?.buyerShipToPhone) initialBuyerDetails.shipToPhone = commercialFacts.buyerShipToPhone;
      if (commercialFacts?.buyerShipToTaxId) initialBuyerDetails.shipToTaxId = commercialFacts.buyerShipToTaxId;
      if (commercialFacts?.buyerShipToCity) initialBuyerDetails.shipToCity = commercialFacts.buyerShipToCity;
      if (commercialFacts?.buyerShipToState) initialBuyerDetails.shipToState = commercialFacts.buyerShipToState;
      if (commercialFacts?.buyerShipToStateCode) initialBuyerDetails.shipToStateCode = commercialFacts.buyerShipToStateCode;
      if (commercialFacts?.buyerShipToPostalCode) initialBuyerDetails.shipToPostalCode = commercialFacts.buyerShipToPostalCode;
      if (commercialFacts?.buyerShipToCountry) initialBuyerDetails.shipToCountry = commercialFacts.buyerShipToCountry;
      if (buyerTaxId) initialBuyerDetails.taxId = buyerTaxId; // NEVER stores placeholder like XXXXXXXX as verified!

      if (hasExistingThreadContext) {
        await this.workflows.retireOpenSelectionActions(ws, ctx.threadId);
      }
      const review = await this.quotations.createReview(
        ws,
        scope.actorId,
        scope.effectiveAudience,
        {
          threadId: ctx.threadId,
          audience: scope.effectiveAudience,
          buyerName,
          ...(Object.keys(initialBuyerDetails).length > 0 ? { buyerDetails: initialBuyerDetails } : {}),
          ...(freightCharge ? { freightCharge } : {}),
          ...(commercialFacts?.additionalCharges?.length
            ? {
                additionalCharges: commercialFacts.additionalCharges.map((c) => ({
                  ...c,
                  taxable: c.taxable ?? true,
                })),
              }
            : {}),
          lines: reviewLines,
          ...(commercialFacts?.paymentTerms
            ? {
                terms: {
                  paymentTerms: commercialFacts.paymentTerms,
                },
              }
            : {}),
        },
        false,
        { skipThreadAccessCheck: true },
      );
      pushPriorReview(ctx.memory.activeReviewId, review.id);
      nextActiveReviewId = review.id;
      nextActiveSelection = null;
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
      const gapModel = deriveQuoteGapModel(review);
      const willTryDirectDraft =
        gapModel.canGenerate &&
        process.env.PROXIPILOT_DIRECT_DRAFT_ENABLED !== 'false' &&
        Boolean(scope.actorId) &&
        scope.capabilities.includes('quotes.generate_draft') &&
        !isDirectDraftDeferredByUser(ctx.message) &&
        typeof this.quotations.authorizeAndGenerateDirectDraft === 'function';
      workflowContract = await this.workflows.computeContractForReview(
        ws,
        ctx.threadId,
        review.id,
        scope.effectiveAudience,
        scope.capabilities,
        {
          turnId: ctx.turnId,
          prefetchedReview: review,
          readOnly: willTryDirectDraft,
        },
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
      const directDraftRes =
        workflowContract.state === 'review_ready' && gapModel.canGenerate
          ? await tryAuthorizeDirectDraftForTurn(review, 'create_quotation', workflowContract.workflowId)
          : null;
      if (!directDraftRes && willTryDirectDraft && workflowContract.state === 'review_ready') {
        workflowContract = await this.workflows.computeContractForReview(
          ws,
          ctx.threadId,
          review.id,
          scope.effectiveAudience,
          scope.capabilities,
          { turnId: ctx.turnId, prefetchedReview: review },
        );
      }

      if (directDraftRes) {
        workflowContract = directDraftRes.workflow;
        directResponseText = directDraftRes.summaryText;
      }
      upsertThreadCase({
        workflowId: workflowContract?.workflowId ?? `wf_${review.id}`,
        reviewId: review.id,
        draftCode: directDraftRes?.artifact.draftCode ?? null,
        buyerName,
        billingAddress: buyerAddress,
        deliveryAddress: commercialFacts?.buyerShipToAddress ?? null,
        status: directDraftRes ? 'draft_created' : gapModel.canGenerate ? 'review_ready' : 'awaiting_input',
        focus: true,
      });
      await this.workingContext?.openCase(ws, {
        threadId: ctx.threadId,
        originTurnId: ctx.turnId,
        workflowId: workflowContract?.workflowId ?? `wf_${review.id}`,
        actorUserId: scope.actorId,
        effectiveAudience: scope.effectiveAudience,
        reviewId: review.id,
        requestedOperation: 'create_quotation',
        directDraftAuthorized: Boolean(directDraftRes),
        authorizationMethod: directDraftRes ? 'chat_requested_draft' : 'manual_confirm',
        state: directDraftRes ? 'draft_created' : gapModel.canGenerate ? 'review_ready' : 'awaiting_input',
        sourceAt: anchorNowUtc,
      });
      if (directDraftRes) {
        // Direct draft already created and summarized above
      } else if (workflowContract.state === 'needs_quantities' && !combinedTotal) {
        // Keep chat-only flow without mounting manual quantity forms
        directResponseText = `${formatMissingQuantitiesPrompt(review, gapModel, parsed.language)}${placeholderNote}`.trim();
      } else {
        const ambiguousNotes = reqResults
          .flatMap((r) => r.gaps.filter((g) => g.kind === 'ambiguous_identity').map((g) => g.message))
          .filter(Boolean);
        const branchErrorNotes = reqResults
          .flatMap((r) => r.gaps.filter((g) => g.kind === 'branch_error').map((g) => g.message))
          .filter(Boolean);
        const nextStepQuestion = hasCommercialBlockers
          ? [
              ...ambiguousNotes,
              ...branchErrorNotes,
              `Before generating a PDF, please resolve: ${blockingDecisions.map((b) => b.message).join(' ')}`,
            ]
              .filter(Boolean)
              .join(' ')
          : workflowContract.state === 'needs_quantities'
            ? combinedTotal
              ? `You asked for ${combinedTotal.total}${combinedTotal.unit ? ` ${combinedTotal.unit}` : ''} total across ${combinedTotal.skus.join(' and ')}. How many of each would you like to quote?`
              : 'Please enter the missing quantity for the line(s) below.'
            : missingBuyer.length === 1 && missingBuyer[0] === 'phone'
              ? parsed.language === 'hinglish' || parsed.language === 'hi'
                ? `${buyerName ? `${buyerName} ka` : 'Client ka'} phone number kya hai?`
                : "What's the client's phone number?"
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
      }
    } else if (isQuoteDiscovery) {
      // Unified Conversational Zero-Picker Quotation Engine (Sections 1, 3, 5 & 6):
      //  - Resolves every requested line deterministically via `resolveVariantForDemand`
      //    (exact -> unique proven -> preference -> tenant default -> standard verified match).
      //  - NEVER emits `select_items`, `enter_quantities`, or `provide_quote_details` pickers/forms.
      //  - Preserves ALL lines in exact source order (both resolved and gap/compatibility-pending lines),
      //    both billing & delivery addresses, discount, freight, and payment terms.
      //  - When all lines are verified & complete -> IMMEDIATELY commits one private draft + PDF!
      //  - When quantities are partially missing (e.g. 5 of 10) -> saves all lines & known quantities,
      //    asks ONE short natural-language question naming ONLY the missing quantities in order!
      //  - When zero candidates pass for ALL items -> returns zero alternatives, zero prices, one clear statement!
      const req0 = requirements[0];
      const commercialFacts = requirements.find((r) => r.commercialFacts)?.commercialFacts ?? null;

      const resolvedEntries = requirements.map((req, idx) => {
        const exec = reqResults[idx];
        const hasSearchError = Boolean(
          exec?.status === 'failed' ||
            exec?.gaps.some((g) => g.kind === 'branch_error' || g.kind === 'incomplete_search'),
        );
        const compatGap = exec?.gaps.find((g) => g.kind === 'compatibility_unverified') ?? null;

        // Build verifiable candidates from allEligibleCandidates (preferred) or displayedItems
        const pool =
          exec?.allEligibleCandidates && exec.allEligibleCandidates.length > 0
            ? exec.allEligibleCandidates
                .filter((c) => isSelectableCatalogKind(c.entityKind))
                .map((c) => ({
                  entityId: c.entityId,
                  entityKind: c.entityKind,
                  code: c.code,
                  title: c.title,
                  score: c.score,
                  observations: c.priceAmount
                    ? [{ kind: 'price', amount: c.priceAmount, valueState: 'value' }]
                    : [],
                }))
            : (exec?.displayedItems ?? [])
                .filter((d) => !d.entityKind || isSelectableCatalogKind(d.entityKind))
                .map((d) => ({
                  entityId: d.entityId,
                  entityKind: d.entityKind ?? 'product_variant',
                  code: d.code,
                  title: d.title,
                  score: 1,
                  observations: d.priceAmount
                    ? [{ kind: 'price', amount: d.priceAmount, valueState: 'value' }]
                    : [],
                }));

        const demand = analyzeRequestedDemand(req.normalizedQuery ?? req.rawText);
        const resolution = resolveVariantForDemand({ demand, verifiedCandidates: pool });
        return { req, exec, hasSearchError, compatGap, resolution };
      });

      const resolvedCount = resolvedEntries.filter((e) => e.resolution.status === 'resolved').length;
      const hasSearchError = resolvedEntries.some((e) => e.hasSearchError);

      if (resolvedCount === 0 && hasSearchError) {
        directResponseText =
          'I could not complete the catalog search right now due to a temporary lookup error. Please retry in a moment or share the exact catalog code(s).';
      } else if (resolvedCount === 0) {
        const compatNotes = resolvedEntries.map((e) => e.compatGap?.message).filter(Boolean);
        const canSaveToCatalog =
          scope.capabilities.includes('knowledge.import') &&
          scope.capabilities.includes('knowledge.publish');
        // Distinguish concise concrete product/SKU names vs broad narrative/functional scenarios:
        // NEVER offer to index an abstract goal or multi-item business scenario into pgvector!
        const ABSTRACT_OR_BROAD_NEED_RE =
          /\b(?:we\s+are|i\s+want\s+to|suggest\s+|prepare\s+a\s+quot|find\s+relevant|allows?\s+\w+\s+to|without\s+requiring|improving\s+|managing\s+|organizing\s+|keeping\s+|maintaining\s+|setting\s+up|furnishing\s+|equipping\s+|essential\s+\w+\s+equipment|for\s+all\s+(?:rooms|floors|offices|branches|areas|departments)|(?:products?|items?|solutions?|equipment|services?)\s+for\s+|complete\s+(?:product|service)\s+list)\b/i;
        const concreteMissingReqs = requirements.filter((r) => {
          const label = (r.normalizedQuery ?? r.rawText).trim();
          const wordCount = label.split(/\s+/).filter(Boolean).length;
          return !r.isIndirectNeed && wordCount >= 1 && wordCount <= 8 && !ABSTRACT_OR_BROAD_NEED_RE.test(label);
        });
        if (compatNotes.length === 0 && concreteMissingReqs.length > 0 && concreteMissingReqs.length === requirements.length) {
          nextPendingMissingCatalogItems = concreteMissingReqs.map((r) => ({
            title: (r.normalizedQuery ?? r.rawText).trim(),
            quantity: r.quantity ?? null,
            unit: r.unit ?? null,
            buyerName: commercialFacts?.buyerName ?? req0.buyerName ?? null,
            discountPct: commercialFacts?.discountPct ?? null,
            requestedAt: anchorNowIso,
          }));
        }
        const reqLabels = requirements
          .map((r) => (r.normalizedQuery ?? r.rawText).trim())
          .filter(Boolean);
        const isNarrativeOrBroad = concreteMissingReqs.length !== requirements.length;
        directResponseText =
          compatNotes.length > 0
            ? compatNotes.join(' ')
            : isNarrativeOrBroad
              ? `I searched your organization's catalog but did not find verified products matching ${reqLabels.map((l) => `"${l}"`).join(', ')}. ` +
                `Could you specify which product categories or models from your catalog you want included (or share an exact SKU / product name)?`
              : `I did not find any verified catalog items matching ${reqLabels.map((l) => `"${l}"`).join(', ')}. ` +
                (canSaveToCatalog
                  ? `Please share the **unit price** and a short **description/specs** (plus optional SKU) — I’ll save it to your **Product Catalog & AI search index (pgvector)** for future quotes and prepare your quotation right away (or say *"quote only"* to use it just for this quote).`
                  : `Share an exact catalog code, or tell me the unit price if you want to add it as a quote-only custom item.`);
      } else if (scope.actorId && scope.capabilities.includes('quotes.review')) {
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

        const buyerName = commercialFacts?.buyerName ?? req0.buyerName ?? null;
        const buyerContactName = commercialFacts?.buyerContactName ?? req0.buyerContactName ?? null;
        const buyerPhone = commercialFacts?.buyerPhone ?? req0.buyerPhone ?? null;
        const buyerEmail = commercialFacts?.buyerEmail ?? req0.buyerEmail ?? null;
        const buyerAddress = commercialFacts?.buyerAddress ?? req0.buyerAddress ?? null;
        const buyerTaxId = commercialFacts?.buyerTaxId ?? req0.buyerTaxId ?? null;
        const initialBuyerDetails: Record<string, string | null> = {};
        if (buyerContactName) initialBuyerDetails.contactName = buyerContactName;
        if (buyerPhone) initialBuyerDetails.phone = buyerPhone;
        if (buyerEmail) initialBuyerDetails.email = buyerEmail;
        if (buyerAddress) initialBuyerDetails.address = buyerAddress;
        if (commercialFacts?.buyerShipToAddress) {
          initialBuyerDetails.shipToAddress = commercialFacts.buyerShipToAddress;
        }
        if (commercialFacts?.buyerShipToName) {
          initialBuyerDetails.shipToName = commercialFacts.buyerShipToName;
        }
        if (buyerTaxId) initialBuyerDetails.taxId = buyerTaxId;

        // Commercial quotation safety invariant (Section 15):
        // ONLY verified canonical catalog entities (with a real tenant-verified entityId) may enter
        // normal quotation lines! Never convert an unresolved free-text requirement sentence (e.g.
        // "A system that allows hotel guests to use cards to access their rooms") into a quotation line.
        const reviewLines = resolvedEntries
          .filter(({ req, resolution }) => {
            if (resolution.status === 'resolved') return true;
            // Allow an explicit short SKU / concise named product placeholder ONLY when mixed with
            // other resolved lines in a structured multi-item RFQ (never long narrative/functional sentences!)
            const label = (req.normalizedQuery ?? req.rawText).trim();
            const wordCount = label.split(/\s+/).filter(Boolean).length;
            return (
              !req.isIndirectNeed &&
              resolvedCount > 0 &&
              wordCount <= 8 &&
              !/\b(?:allows?\s+\w+\s+to|system\s+that|find\s+relevant|prepare\s+a\s+quot|suggest\s+matching)\b/i.test(
                label,
              )
            );
          })
          .map(({ req, resolution }) => {
            if (resolution.status === 'resolved') {
              const hit = resolution.chosen;
              return {
                requirementText: req.rawText,
                requestedCode: hit.code,
                entityId: hit.entityId,
                itemCode: hit.code,
                itemTitle: hit.title,
                itemKind: (hit.entityKind === 'service_offering' ? 'service_offering' : 'product_variant') as
                  | 'product_variant'
                  | 'service_offering',
                requestedQuantity: req.quantity ?? null,
                quotedQuantity: req.quantity ?? null,
                unit: req.unit ?? null,
                location: 'default',
                discountPct: commercialFacts?.discountPct ?? 0,
                excluded: false,
                excludedAcknowledged: false,
              };
            }
            return {
              requirementText: req.rawText,
              requestedCode: req.entityRefs[0]?.raw ?? null,
              entityId: null,
              itemCode: null,
              itemTitle: req.normalizedQuery ?? req.rawText,
              itemKind: 'product_variant' as const,
              requestedQuantity: req.quantity ?? null,
              quotedQuantity: req.quantity ?? null,
              unit: req.unit ?? null,
              location: 'default',
              discountPct: commercialFacts?.discountPct ?? 0,
              excluded: false,
              excludedAcknowledged: false,
            };
          });

        if (hasExistingThreadContext) {
          await this.workflows.retireOpenSelectionActions(ws, ctx.threadId);
        }
        const review = await this.quotations.createReview(
          ws,
          scope.actorId,
          scope.effectiveAudience,
          {
            threadId: ctx.threadId,
            audience: scope.effectiveAudience,
            buyerName,
            ...(Object.keys(initialBuyerDetails).length > 0 ? { buyerDetails: initialBuyerDetails } : {}),
            ...(freightCharge ? { freightCharge } : {}),
            ...(commercialFacts?.paymentTerms ? { terms: { paymentTerms: commercialFacts.paymentTerms } } : {}),
            lines: reviewLines,
          },
          false,
          { skipThreadAccessCheck: true },
        );
        pushPriorReview(ctx.memory.activeReviewId, review.id);
        nextActiveReviewId = review.id;
        nextPendingQuoteContext = null;
        nextActiveSelection = null;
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

        const gapModel = deriveQuoteGapModel(review);
        const wfId = this.workflows.newWorkflowId();
        const directDraftRes = gapModel.canGenerate
          ? await tryAuthorizeDirectDraftForTurn(review, 'create_quotation', wfId)
          : null;

        // Infer buyer city cleanly from billing/delivery address for conversational case addressing ("Pune wali", "Bengaluru")
        const cityMatch = /\b([A-Z][a-z]{3,24}),\s*(?:Maharashtra|Karnataka|Tamil\s+Nadu|Gujarat|Telangana|Delhi|West\s+Bengal|Kerala|Uttar\s+Pradesh|Rajasthan|Haryana)\b/.exec(
          `${buyerAddress ?? ''} ${commercialFacts?.buyerShipToAddress ?? ''}`,
        );
        const openedCase = upsertThreadCase({
          workflowId: directDraftRes?.workflow.workflowId ?? wfId,
          reviewId: review.id,
          draftCode: directDraftRes?.artifact.draftCode ?? null,
          buyerName,
          buyerCity: cityMatch?.[1] ?? null,
          billingAddress: buyerAddress,
          deliveryAddress: commercialFacts?.buyerShipToAddress ?? null,
          status: directDraftRes ? 'draft_created' : gapModel.canGenerate ? 'review_ready' : 'awaiting_input',
          focus: true,
        });
        await this.workingContext?.openCase(ws, {
          threadId: ctx.threadId,
          originTurnId: ctx.turnId,
          workflowId: openedCase.workflowId,
          actorUserId: scope.actorId,
          effectiveAudience: scope.effectiveAudience,
          reviewId: review.id,
          requestedOperation: 'create_quotation',
          directDraftAuthorized: Boolean(directDraftRes),
          authorizationMethod: directDraftRes ? 'chat_requested_draft' : 'manual_confirm',
          state: directDraftRes ? 'draft_created' : gapModel.canGenerate ? 'review_ready' : 'awaiting_input',
          sourceAt: anchorNowUtc,
        });

        if (directDraftRes) {
          workflowContract = directDraftRes.workflow;
          directResponseText = directDraftRes.summaryText;
        } else if (gapModel.canGenerate) {
          workflowContract = await this.workflows.computeContractForReview(
            ws,
            ctx.threadId,
            review.id,
            scope.effectiveAudience,
            scope.capabilities,
            { turnId: ctx.turnId, prefetchedReview: review },
          );
          const cur = review.totals?.currency ?? freightCharge?.currency ?? 'INR';
          const totalAmt =
            review.totals?.grandTotal ??
            (review.totals?.subtotal
              ? new Decimal(review.totals.subtotal)
                  .plus(
                    review.totals.freightMode === 'chargeable' &&
                      review.totals.freightAmount &&
                      Number(review.totals.freightAmount) > 0
                      ? new Decimal(review.totals.freightAmount)
                      : 0,
                  )
                  .toFixed(2)
              : null);
          const taxSuffix = review.totals?.taxConfirmed ? ' incl. tax' : ' before tax';
          const lineSummary = review.lines
            .map(
              (l) =>
                `- **${l.itemTitle ?? l.itemCode ?? l.requirementText}** (\`${l.itemCode ?? '—'}\`) · Qty: ${l.quotedQuantity ?? '—'}${l.unit ? ` ${l.unit}` : ''}${l.lineSubtotal && Number(l.lineSubtotal) > 0 ? ` · ${formatBriefMoney(l.lineSubtotal, l.currency ?? cur)}` : ''}`,
            )
            .join('\n');
          directResponseText =
            `I’ve prepared the draft quotation${buyerName ? ` for **${buyerName}**` : ''} with **${review.lines.length} line(s)**` +
            `${totalAmt && Number(totalAmt) > 0 ? ` — **${formatBriefMoney(totalAmt, cur)}**${taxSuffix}` : ''}.\n\n${lineSummary}` +
            `\n\nClick **Open** below to preview or edit any field, send changes here in chat, or click **Confirm** to generate your downloadable PDF.`;
        } else {
          // Conversational-only gap handling: ZERO manual quantity forms or product pickers!
          workflowContract = null;
          const activeLines = review.lines.filter((l) => !l.excluded);
          const knownQtyLines = activeLines.filter((l) => l.quotedQuantity && Number(l.quotedQuantity) > 0);
          const missingQtyLines = activeLines.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
          const unresolvedItemEntries = resolvedEntries.filter((e) => e.resolution.status !== 'resolved');

          const parts: string[] = [];
          const cur = review.totals?.currency ?? freightCharge?.currency ?? 'INR';
          if (knownQtyLines.length > 0) {
            const savedList = knownQtyLines
              .map((l) => `${l.quotedQuantity} × ${l.itemTitle ?? l.requirementText}`)
              .join(', ');
            parts.push(
              `I’ve saved **${activeLines.length} line(s)**${buyerName ? ` for **${buyerName}**` : ''}` +
                `${commercialFacts?.discountPct ? ` (${commercialFacts.discountPct}% discount)` : ''}` +
                ` with **${knownQtyLines.length}** known quantities (${savedList}).`,
            );
          } else {
            const matchedBulletList = activeLines
              .map((l) => {
                const label = l.itemTitle?.trim() || l.itemCode?.trim() || l.requirementText;
                const codeTag = l.itemCode?.trim() ? ` (\`${l.itemCode.trim()}\`)` : '';
                const priceTag =
                  l.unitPrice && Number(l.unitPrice) > 0
                    ? ` — ${formatBriefMoney(l.unitPrice, l.currency ?? cur)}`
                    : '';
                return `- **${label}**${codeTag}${priceTag}`;
              })
              .join('\n');
            parts.push(
              `I matched **${activeLines.length}** verified catalog item(s)${buyerName ? ` for **${buyerName}**` : ''}:\n\n${matchedBulletList}`,
            );
          }

          if (unresolvedItemEntries.length > 0) {
            const canSaveToCatalog =
              scope.capabilities.includes('knowledge.import') &&
              scope.capabilities.includes('knowledge.publish');
            const gapMsgs = unresolvedItemEntries.map((e) => {
              if (e.compatGap) return `**${e.req.normalizedQuery ?? e.req.rawText}**: ${e.compatGap.message}`;
              return `**${e.req.normalizedQuery ?? e.req.rawText}**: no verified catalog match found`;
            });
            const hasConcreteMissing = unresolvedItemEntries.some((e) => {
              if (e.compatGap) return false;
              const lbl = (e.req.normalizedQuery ?? e.req.rawText).trim();
              return !e.req.isIndirectNeed && lbl.split(/\s+/).filter(Boolean).length <= 8;
            });
            parts.push(
              `Needs confirmation:\n${gapMsgs.map((m) => `- ${m}`).join('\n')}` +
                (hasConcreteMissing
                  ? canSaveToCatalog
                    ? `\n\nTo add the missing item(s) to your **Product Catalog & AI search index (pgvector)** for future quotes, reply with the **unit price** and a short **description/specs** (plus optional SKU). Say *"quote only"* to use it only for this quotation, or *"skip"* to generate the quotation with the verified items.`
                    : `\n\nShare an exact catalog code or quote-only unit price (or say *"skip"* to generate the quotation with the verified items).`
                  : ''),
            );
          }

          if (missingQtyLines.length > 0) {
            const missingNames = missingQtyLines
              .map((l) => {
                const title = l.itemTitle?.trim() || l.itemCode?.trim() || l.requirementText || `Line #${l.ordinal}`;
                return l.itemCode?.trim() && !title.includes(l.itemCode.trim())
                  ? `${title} (${l.itemCode.trim()})`
                  : title;
              })
              .join(', ');
            parts.push(
              `What quantities do you need for the remaining **${missingQtyLines.length}** item(s): ${missingNames}? ` +
                `(You can reply with the numbers in order or name each item.)`,
            );
          }

          // Never leave the user at a silent dead-end when all lines & quantities are known
          // but a commercial blocker (e.g. missing catalog unit price or unconfirmed line) prevented draft generation!
          if (missingQtyLines.length === 0 && unresolvedItemEntries.length === 0) {
            const unpricedLines = activeLines.filter((l) => !l.unitPrice || Number(l.unitPrice) <= 0);
            const otherBlockers = (review.unresolvedDecisions ?? []).filter((d) => d.severity === 'blocking');
            if (unpricedLines.length > 0) {
              const unpricedBullets = unpricedLines
                .map((l) => {
                  const lbl = l.itemTitle?.trim() || l.itemCode?.trim() || l.requirementText;
                  const codeTag = l.itemCode?.trim() ? ` (\`${l.itemCode.trim()}\`)` : '';
                  return `- **${lbl}**${codeTag}: no verified unit price in your catalog`;
                })
                .join('\n');
              parts.push(
                `Needs confirmation before generating the draft:\n${unpricedBullets}\n\n` +
                  `Share the unit price(s) to include them, or say *"skip"* to exclude unpriced line(s) and open your quotation preview.`,
              );
            } else if (otherBlockers.length > 0) {
              parts.push(
                `Needs confirmation before generating the draft:\n${otherBlockers.map((b) => `- ${b.message}`).join('\n')}`,
              );
            } else {
              // No real blocker remains — mount the live Draft Preview card immediately!
              workflowContract = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                review.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId, prefetchedReview: review },
              );
              const totalAmt = review.totals?.grandTotal ?? review.totals?.subtotal ?? null;
              const taxSuffix = review.totals?.taxConfirmed ? ' incl. tax' : ' before tax';
              parts.push(
                `${totalAmt && Number(totalAmt) > 0 ? `Total: **${formatBriefMoney(totalAmt, cur)}**${taxSuffix}. ` : ''}` +
                  `Click **Open** below to preview or edit any field, send changes here in chat, or click **Confirm** to generate your downloadable PDF.`,
              );
            }
          }

          directResponseText = parts.join('\n\n');
        }
      }
    } else if (isPureQuoteStart) {
      const req0 = requirements[0];
      const cmd = req0.quoteEditCommand ?? null;
      const isQuoteSelectedCmd = req0.requestedFields.includes('quote_selected');

      // Authoritative pending-selection precedence:
      // When a fresh option list (e.g. Quote B's 10 hand dryers) is pending in `ctx.memory.activeSelection`,
      // list-directed commands ("quantity of all products must be 10...", "10 each", "All except 2 and 4...")
      // MUST target `activeSelection` and NEVER silently mutate an older review (`activeReviewId` = Quote A)!
      const pendingSel = ctx.memory.activeSelection ?? null;
      const wantsEarlierReview = cmd?.targetReviewScope === 'earlier' || Boolean(cmd?.listSelection?.targetEarlierReview);
      const isListSelectionCmd =
        Boolean(cmd) &&
        (cmd!.kind === 'apply_list_selection' ||
          (cmd!.kind === 'update_quantity' && Boolean(cmd!.allPendingQty) && Boolean(pendingSel) && !wantsEarlierReview));

      if (cmd?.kind === 'reconcile_quantity_complaint') {
        // Reconcile the user's "why are you asking for quantity? i already mentioned above..." against committed review / pending selection!
        const activeRev = ctx.memory.activeReviewId
          ? await this.quotations.getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience, actorScope).catch(() => null)
          : null;
        if (activeRev && activeRev.status !== 'CANCELLED') {
          const activeLines = activeRev.lines.filter((l) => !l.excluded);
          const missingQtyLines = activeLines.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);
          workflowContract = await this.workflows.computeContractForReview(
            ws,
            ctx.threadId,
            activeRev.id,
            scope.effectiveAudience,
            scope.capabilities,
            { turnId: ctx.turnId },
          );
          if (missingQtyLines.length === 0 && activeLines.length > 0) {
            const totalUnits = activeLines.reduce((acc, l) => acc + Number(l.quotedQuantity ?? 0), 0);
            const allSame = activeLines.every((l) => l.quotedQuantity === activeLines[0].quotedQuantity);
            const curCode = activeRev.totals?.currency ?? 'INR';
            const totalAmt = activeRev.totals?.grandTotal ?? activeRev.totals?.subtotal ?? null;
            const taxLabel = activeRev.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
            const missingBuyer =
              workflowContract.nextAction?.kind === 'provide_quote_details'
                ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
                : [];
            const nextStepNote =
              missingBuyer.length >= 2
                ? 'I’m not asking for quantities again — I only need the client name and phone number below.'
                : missingBuyer.length === 1
                  ? `I’m not asking for quantities again — I only need the client’s ${missingBuyer[0] === 'buyerName' ? 'name' : 'phone number'} below.`
                  : 'I’m not asking for quantities again — your quotation review is ready below to generate the PDF.';
            directResponseText =
              `All **${activeLines.length}** item(s) are already saved${allSame ? ` at **${activeLines[0].quotedQuantity}** each` : ''} (**${totalUnits} units** total` +
              `${totalAmt && Number(totalAmt) > 0 ? `, **${formatBriefMoney(totalAmt, curCode)}** ${taxLabel}` : ''}). ${nextStepNote}`;
          } else {
            directResponseText = `${activeLines.length - missingQtyLines.length} of ${activeLines.length} line(s) have saved quantities; ${missingQtyLines.length} line(s) still need a quantity below.`;
          }
        } else if (pendingSel && pendingSel.items.length > 0) {
          directResponseText = `I have the **${pendingSel.items.length}** listed option(s) ready, but no quote review has been saved yet. Reply with the quantity (for example, "all ${pendingSel.items.length}, 10 each") and I’ll create the quotation right away.`;
        } else {
          directResponseText = 'No quantities are currently being requested. Tell me which products or services and quantities you want to quote.';
        }
      } else if (isListSelectionCmd && scope.actorId && scope.capabilities.includes('quotes.review')) {
        const listSpec = cmd!.listSelection ?? {
          scope: 'all_listed' as const,
          assertedCount: null,
          excludedOrdinals: [],
          defaultQuantity: cmd!.newQuantity ?? null,
          unit: cmd!.unit ?? null,
          isSharedTotal: false,
          ordinalOverrides: [],
          targetEarlierReview: false,
        };

        // 1) Shared total guard ("10 total across these models") -> NEVER multiply total by row count!
        if (listSpec.isSharedTotal) {
          const targetPool = pendingSel?.items ?? ctx.memory.displayedLists?.at(-1)?.items ?? [];
          const countLabel = targetPool.length > 0 ? `${targetPool.length} listed model(s)` : 'these models';
          directResponseText =
            `You asked for **${listSpec.defaultQuantity ?? ''} total** across ${countLabel}. ` +
            `How would you like to split that quantity across each model? (I won’t multiply the total across every line.)`;
        } else {
          // 2) Resolve authoritative source set: pending activeSelection FIRST, then restatement check on activeReview,
          //    then lineage recovery via selectionHistory / displayedLists.
          let sourceSelection: ActiveSelectionPointer | null = pendingSel;
          let matchedActiveReviewRestatement = false;

          if (!sourceSelection && !wantsEarlierReview && ctx.memory.activeReviewId) {
            const activeRev = await this.quotations
              .getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience, actorScope)
              .catch(() => null);
            if (activeRev && activeRev.status !== 'CANCELLED') {
              const activeLines = activeRev.lines.filter((l) => !l.excluded);
              const countMatches = !listSpec.assertedCount || listSpec.assertedCount === activeLines.length;
              const noNewExclusions = (listSpec.excludedOrdinals?.length ?? 0) === 0;
              const noOverrides = (listSpec.ordinalOverrides?.length ?? 0) === 0;
              if (countMatches && noNewExclusions && noOverrides && activeLines.length > 0) {
                const alreadySameQty =
                  Boolean(listSpec.defaultQuantity) &&
                  activeLines.every((l) => l.quotedQuantity === listSpec.defaultQuantity);
                if (alreadySameQty) {
                  // Idempotent restatement of the already-saved Quote B -> zero new search, zero duplicate review, stable revision!
                  matchedActiveReviewRestatement = true;
                  workflowContract = await this.workflows.computeContractForReview(
                    ws,
                    ctx.threadId,
                    activeRev.id,
                    scope.effectiveAudience,
                    scope.capabilities,
                    { turnId: ctx.turnId },
                  );
                  const totalUnits = activeLines.reduce((acc, l) => acc + Number(l.quotedQuantity ?? 0), 0);
                  const curCode = activeRev.totals?.currency ?? 'INR';
                  const totalAmt = activeRev.totals?.grandTotal ?? activeRev.totals?.subtotal ?? null;
                  const taxLabel = activeRev.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
                  const missingBuyer =
                    workflowContract.nextAction?.kind === 'provide_quote_details'
                      ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
                      : [];
                  const nextAsk =
                    missingBuyer.length >= 2
                      ? 'What client name and phone number should I use?'
                      : missingBuyer.length === 1
                        ? `What is the client’s ${missingBuyer[0] === 'buyerName' ? 'name' : 'phone number'}?`
                        : 'Select **Generate Quotation PDF** below when you’re ready.';
                  directResponseText =
                    `Those **${activeLines.length}** items are already saved at **${listSpec.defaultQuantity}** each (**${totalUnits} units** total` +
                    `${totalAmt && Number(totalAmt) > 0 ? `, **${formatBriefMoney(totalAmt, curCode)}** ${taxLabel}` : ''}). ${nextAsk}`;
                } else if (listSpec.defaultQuantity) {
                  // Same review, updated uniform quantity -> patch in place!
                  matchedActiveReviewRestatement = true;
                  const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                    expectedRevision: activeRev.revision,
                    audience: scope.effectiveAudience,
                    lineUpdates: activeLines.map((l) => ({
                      lineId: l.id,
                      quotedQuantity: listSpec.defaultQuantity!,
                      unit: listSpec.unit ?? l.unit,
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
                  const totalUnits = updated.lines.filter((l) => !l.excluded).reduce((acc, l) => acc + Number(l.quotedQuantity ?? 0), 0);
                  const updTotal = formatBriefMoney(updated.totals?.grandTotal ?? updated.totals?.subtotal, updated.totals?.currency);
                  directResponseText = `Updated all **${activeLines.length}** items to **${listSpec.defaultQuantity}** each (**${totalUnits} units**, **${updTotal}** before tax).`;
                }
              }
            }
          }

          if (!matchedActiveReviewRestatement) {
            // Lineage recovery: if activeSelection is null or count mismatches, look up matching validated set in selectionHistory
            if (
              listSpec.assertedCount &&
              (!sourceSelection || sourceSelection.items.length !== listSpec.assertedCount) &&
              (ctx.memory.selectionHistory?.length ?? 0) > 0
            ) {
              const histMatch = [...(ctx.memory.selectionHistory ?? [])]
                .reverse()
                .find((h) => h.items.length === listSpec.assertedCount);
              if (histMatch) sourceSelection = histMatch;
            }

            let baseItems: Array<{
              ordinal: number;
              entityId: string;
              entityKind?: string;
              code: string;
              title: string;
              unit?: string | null;
            }> = [];

            if (listSpec.scope === 'selected_only') {
              const explicit = ctx.memory.explicitSelectedItems ?? [];
              if (explicit.length === 0) {
                directResponseText =
                  `No rows are currently checked. Select which rows you want${listSpec.defaultQuantity ? ` (I’ll keep **${listSpec.defaultQuantity}** each)` : ''}, or tell me which item numbers to include.`;
              } else {
                baseItems = explicit.map((s, idx) => ({
                  ordinal: idx + 1,
                  entityId: s.entityId,
                  entityKind: s.entityKind,
                  code: s.code,
                  title: s.title,
                  unit: s.unit ?? null,
                }));
              }
            } else {
              const rawList = sourceSelection?.items ?? ctx.memory.displayedLists?.at(-1)?.items ?? [];
              baseItems = rawList.map((d, idx) => ({
                ordinal: d.ordinal ?? idx + 1,
                entityId: d.entityId,
                entityKind: d.entityKind,
                code: d.code,
                title: d.title,
                unit: null,
              }));
              if (listSpec.scope === 'first_n' && listSpec.assertedCount) {
                baseItems = baseItems.slice(0, listSpec.assertedCount);
              }
            }

            if (!directResponseText && baseItems.length > 0) {
              const excludedSet = new Set(listSpec.excludedOrdinals ?? []);
              const surviving = baseItems.filter((it) => !excludedSet.has(it.ordinal));
              const lastOrigOrdinal = surviving.at(-1)?.ordinal ?? baseItems.at(-1)?.ordinal ?? -1;
              const overrideMap = new Map<number, { quantity: string; unit?: string | null }>();
              for (const ov of listSpec.ordinalOverrides ?? []) {
                const resolvedOrd = ov.ordinal === -1 ? lastOrigOrdinal : ov.ordinal;
                overrideMap.set(resolvedOrd, { quantity: ov.quantity, unit: ov.unit });
              }

              const submissionItems = surviving.map((it) => {
                const ov = overrideMap.get(it.ordinal);
                return {
                  entityId: it.entityId,
                  code: it.code,
                  title: it.title,
                  quantity: ov?.quantity ?? listSpec.defaultQuantity ?? null,
                  unit: ov?.unit ?? listSpec.unit ?? it.unit ?? null,
                };
              });

              const useScopedAction =
                Boolean(sourceSelection?.actionId) &&
                sourceSelection?.actionId === ctx.memory.activeSelection?.actionId;

              const startedQuote = await this.workflows.startQuoteFromSelection(
                ws,
                { userId: scope.actorId, capabilities: scope.capabilities },
                ctx.threadId,
                {
                  audience: scope.effectiveAudience,
                  ...(useScopedAction
                    ? { actionId: sourceSelection!.actionId, expectedRevision: sourceSelection!.actionRevision }
                    : {}),
                  idempotencyKey: `chat-sel:${ctx.requestId}`,
                  buyerName: req0.buyerName ?? undefined,
                  items: submissionItems,
                },
                { skipMemoryWrite: true, turnId: ctx.turnId },
              );

              const revB = startedQuote.review;
              pushPriorReview(ctx.memory.activeReviewId, revB.id);
              nextActiveReviewId = revB.id;
              nextActiveSelection = null;
              nextPendingQuoteContext = null;
              nextExplicitSelected = revB.lines
                .filter((l) => Boolean(l.entityId))
                .map((l) => ({
                  entityId: l.entityId!,
                  entityKind: l.itemKind ?? 'product_variant',
                  code: l.itemCode ?? '',
                  title: l.itemTitle ?? l.requirementText,
                  quantity: l.quotedQuantity,
                  unit: l.unit,
                }));
              workflowContract = startedQuote.workflow;

              const activeLines = revB.lines.filter((l) => !l.excluded);
              const totalUnits = activeLines.reduce((acc, l) => acc + Number(l.quotedQuantity ?? 0), 0);
              const allSameQty =
                activeLines.length > 0 && activeLines.every((l) => l.quotedQuantity === activeLines[0].quotedQuantity);
              const curCode = revB.totals?.currency ?? 'INR';
              const totalAmt = revB.totals?.grandTotal ?? revB.totals?.subtotal ?? null;
              const taxLabel = revB.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
              const missingBuyer =
                workflowContract.nextAction?.kind === 'provide_quote_details'
                  ? ((workflowContract.nextAction.payload?.missingFields as string[] | undefined) ?? [])
                  : [];
              const nextQ =
                missingBuyer.length >= 2
                  ? 'What client name and phone number should I use?'
                  : missingBuyer.length === 1 && missingBuyer[0] === 'phone'
                    ? 'What phone number should I put on the quotation?'
                    : missingBuyer.length === 1 && missingBuyer[0] === 'buyerName'
                      ? 'What client name should I put on the quotation?'
                      : workflowContract.state === 'review_ready'
                        ? 'Review the details below and select **Generate Quotation PDF** when you’re ready.'
                        : 'Please review the highlighted item below.';

              const qtyPhrase = allSameQty
                ? `**${activeLines[0].quotedQuantity}** each`
                : `with your specified quantities`;
              const subtotalPhrase =
                totalAmt && Number(totalAmt) > 0
                  ? ` That’s **${totalUnits} units** at **${formatBriefMoney(totalAmt, curCode)}** ${taxLabel}.`
                  : '';
              directResponseText = `I’ve prepared the quote for **${activeLines.length}** item(s), ${qtyPhrase}.${subtotalPhrase} ${nextQ}`;
            } else if (!directResponseText) {
              nextPendingQuoteStart = true;
              directResponseText = 'Which products or services would you like me to include in this quotation?';
            }
          }
        }
      } else if (isQuoteSelectedCmd) {
        // "Quote the selected items": reuse active review if already created, or create 1 review from explicitSelectedItems (ZERO search!)
        if (ctx.memory.activeReviewId) {
          const activeRev = await this.quotations
            .getReview(ws, ctx.memory.activeReviewId, scope.effectiveAudience, actorScope)
            .catch(() => null);
          if (activeRev && activeRev.status !== 'CANCELLED') {
            workflowContract = await this.workflows.computeContractForReview(
              ws,
              ctx.threadId,
              activeRev.id,
              scope.effectiveAudience,
              scope.capabilities,
              { turnId: ctx.turnId },
            );
            const curCode = activeRev.totals?.currency ?? 'INR';
            const totalAmt = activeRev.totals?.grandTotal ?? activeRev.totals?.subtotal ?? null;
            directResponseText =
              workflowContract.state === 'review_ready'
                ? `Your quotation review (**${activeRev.lines.filter((l) => !l.excluded).length} line(s)**${totalAmt ? `, subtotal **${formatBriefMoney(totalAmt, curCode)}**` : ''}) is ready below. Select **Generate Quotation PDF** whenever you’d like to generate it.`
                : `Here is your current quotation review (**${activeRev.lines.filter((l) => !l.excluded).length} line(s)**). Complete the step below to continue.`;
          }
        }
        if (!directResponseText && (ctx.memory.explicitSelectedItems?.length ?? 0) > 0 && scope.actorId && scope.capabilities.includes('quotes.review')) {
          const review = await this.quotations.createReview(ws, scope.actorId, scope.effectiveAudience, {
            threadId: ctx.threadId,
            audience: scope.effectiveAudience,
            lines: ctx.memory.explicitSelectedItems!.map((sel) => ({
              requirementText: `${sel.code} ${sel.title}`.trim(),
              requestedCode: sel.code,
              entityId: sel.entityId,
              itemCode: sel.code,
              itemTitle: sel.title,
              itemKind: sel.entityKind === 'service_offering' ? 'service_offering' : 'product_variant',
              requestedQuantity: sel.quantity ?? null,
              quotedQuantity: sel.quantity ?? null,
              unit: sel.unit ?? null,
              location: 'default',
              discountPct: 0,
              excluded: false,
              excludedAcknowledged: false,
            })),
          });
          nextActiveReviewId = review.id;
          workflowContract = await this.workflows.computeContractForReview(
            ws,
            ctx.threadId,
            review.id,
            scope.effectiveAudience,
            scope.capabilities,
            { turnId: ctx.turnId },
          );
          directResponseText = `Prepared your quotation review for the ${review.lines.length} selected item(s). Continue below.`;
        }
        if (!directResponseText) {
          nextPendingQuoteStart = true;
          directResponseText = 'No items are currently selected yet. Select items from the list or tell me which products/services and quantities to quote.';
        }
      } else if (cmd && ctx.memory.activeReviewId && scope.actorId && scope.capabilities.includes('quotes.review')) {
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
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}.\n\n${formatMissingQuantitiesPrompt(updated, deriveQuoteGapModel(updated), parsed.language)}`;
            } else if (stillMissing.includes('buyerName')) {
              directResponseText = 'Saved the phone number. What’s the client’s name?';
            } else if (stillMissing.includes('phone')) {
              directResponseText = `Updated client name to **${updated.buyerName}**. What’s the client’s phone number?`;
            } else if (workflowContract.state === 'review_ready') {
              const directDraftRes = await tryAuthorizeDirectDraftForTurn(
                updated,
                'complete_missing_buyer_details',
                workflowContract.workflowId,
              );
              if (directDraftRes) {
                workflowContract = directDraftRes.workflow;
                directResponseText = directDraftRes.summaryText;
              } else {
                directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}. Click **Open** below to preview or edit any field, send changes in chat, or click **Confirm** to generate your downloadable PDF.`;
              }
            } else {
              directResponseText = `Saved client details${updated.buyerName ? ` for **${updated.buyerName}**` : ''}. Continue with the remaining step below.`;
            }
          } else if (cmd.kind === 'update_quantity') {
            const activeUnexcluded = activeRev.lines.filter((l) => !l.excluded);
            const missingQtyLines = activeUnexcluded.filter((l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0);

            // Batch "#3 5, #6 8, #10 12" OR relative missing-list ("first two 5 each, last one 12")
            if (
              (cmd.ordinalUpdates && cmd.ordinalUpdates.length > 1) ||
              cmd.missingRelativeUpdates
            ) {
              const lineUpdates: Array<{ lineId: string; quotedQuantity: string; unit?: string | null }> = [];
              if (cmd.ordinalUpdates && cmd.ordinalUpdates.length > 0) {
                for (const u of cmd.ordinalUpdates) {
                  const hit = activeRev.lines.find((l) => l.ordinal === u.ordinal && !l.excluded);
                  if (hit) lineUpdates.push({ lineId: hit.id, quotedQuantity: u.quantity, unit: u.unit ?? hit.unit });
                }
              } else if (cmd.missingRelativeUpdates && missingQtyLines.length > 0) {
                const { firstN, lastN } = cmd.missingRelativeUpdates;
                if (firstN) {
                  for (let idx = 0; idx < Math.min(firstN.count, missingQtyLines.length); idx += 1) {
                    const hit = missingQtyLines[idx];
                    lineUpdates.push({ lineId: hit.id, quotedQuantity: firstN.quantity, unit: firstN.unit ?? hit.unit });
                  }
                }
                if (lastN) {
                  const startIdx = Math.max(0, missingQtyLines.length - lastN.count);
                  for (let idx = startIdx; idx < missingQtyLines.length; idx += 1) {
                    const hit = missingQtyLines[idx];
                    const existingIdx = lineUpdates.findIndex((x) => x.lineId === hit.id);
                    const entry = { lineId: hit.id, quotedQuantity: lastN.quantity, unit: lastN.unit ?? hit.unit };
                    if (existingIdx >= 0) lineUpdates[existingIdx] = entry;
                    else lineUpdates.push(entry);
                  }
                }
              }
              if (lineUpdates.length > 0) {
                const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                  expectedRevision: activeRev.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates,
                });
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  updated.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
                const updGap = deriveQuoteGapModel(updated);
                if (workflowContract.state === 'review_ready' && updGap.canGenerate) {
                  const directDraftRes = await tryAuthorizeDirectDraftForTurn(
                    updated,
                    'complete_missing_quantities',
                    workflowContract.workflowId,
                  );
                  if (directDraftRes) {
                    workflowContract = directDraftRes.workflow;
                    directResponseText = directDraftRes.summaryText;
                  }
                }
                if (!directResponseText) {
                  if (workflowContract.state === 'needs_quantities' && updGap.missingQuantityRows.length > 0) {
                    directResponseText = formatMissingQuantitiesPrompt(updated, updGap, parsed.language);
                  } else {
                    const updTotal = formatBriefMoney(updated.totals?.grandTotal ?? updated.totals?.subtotal, updated.totals?.currency);
                    const taxLabel = updated.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
                    directResponseText = `Updated **${lineUpdates.length} line(s)**. The subtotal is **${updTotal}** ${taxLabel}.`;
                  }
                }
              }
            } else if (cmd.allPendingQty && cmd.newQuantity) {
              const targets =
                cmd.bulkQtyScope === 'all_included'
                  ? activeUnexcluded
                  : cmd.bulkQtyScope === 'missing_only'
                    ? missingQtyLines
                    : missingQtyLines.length > 0
                      ? missingQtyLines
                      : activeUnexcluded;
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
                const updGap = deriveQuoteGapModel(updated);
                const directDraftRes =
                  workflowContract.state === 'review_ready' && updGap.canGenerate
                    ? await tryAuthorizeDirectDraftForTurn(updated, 'complete_missing_quantities', workflowContract.workflowId)
                    : null;
                if (directDraftRes) {
                  workflowContract = directDraftRes.workflow;
                  directResponseText = directDraftRes.summaryText;
                } else {
                  const updTotal = formatBriefMoney(updated.totals?.grandTotal ?? updated.totals?.subtotal, updated.totals?.currency);
                  const taxLabel = updated.totals?.taxConfirmed ? 'incl. tax' : 'before tax';
                  directResponseText =
                    parsed.language === 'hinglish' || parsed.language === 'hi'
                      ? `${targets.length} item(s) ki quantity **${cmd.newQuantity}** set kar di hai. Naya subtotal ${updated.totals?.taxConfirmed ? 'tax ke saath' : 'tax se pehle'} **${updTotal}** hai.`
                      : `Updated ${targets.length} item(s) to **${cmd.newQuantity}** each. The new subtotal is **${updTotal}** ${taxLabel}.`;
                }
              } else {
                directResponseText = 'All active lines already have quantities set. Say "change every line to <qty>" if you want to overwrite existing quantities.';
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
                const updGap = deriveQuoteGapModel(updated);
                if (workflowContract.state === 'needs_quantities' && updGap.missingQuantityRows.length > 0) {
                  const codeLabel = targetLine.itemCode ?? targetLine.itemTitle ?? `Line #${targetLine.ordinal}`;
                  directResponseText = `Saved **#${targetLine.ordinal}** (${codeLabel}) as **${cmd.newQuantity}**.\n\n${formatMissingQuantitiesPrompt(updated, updGap, parsed.language)}`;
                } else {
                  const directDraftRes =
                    workflowContract.state === 'review_ready' && updGap.canGenerate
                      ? await tryAuthorizeDirectDraftForTurn(updated, 'complete_missing_quantities', workflowContract.workflowId)
                      : null;
                  if (directDraftRes) {
                    workflowContract = directDraftRes.workflow;
                    directResponseText = directDraftRes.summaryText;
                  } else {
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
                  }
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
          } else if (cmd.kind === 'remove_item') {
            const activeUnexcluded = activeRev.lines.filter((l) => !l.excluded);
            const targetLine = cmd.targetOrdinal
              ? activeRev.lines.find((l) => l.ordinal === cmd.targetOrdinal && !l.excluded)
              : cmd.targetCode
                ? activeRev.lines.find((l) => !l.excluded && l.itemCode?.toLowerCase() === cmd.targetCode!.toLowerCase())
                : cmd.focusedLine && activeUnexcluded.length === 1
                  ? activeUnexcluded[0]
                  : null;
            if (targetLine) {
              const updated = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                expectedRevision: activeRev.revision,
                audience: scope.effectiveAudience,
                lineUpdates: [{ lineId: targetLine.id, excluded: true, excludedAcknowledged: true }],
              });
              workflowContract = await this.workflows.computeContractForReview(
                ws,
                ctx.threadId,
                updated.id,
                scope.effectiveAudience,
                scope.capabilities,
                { turnId: ctx.turnId },
              );
              const remaining = updated.lines.filter((l) => !l.excluded).length;
              directResponseText = `Removed **${targetLine.itemTitle ?? targetLine.itemCode ?? `Line #${targetLine.ordinal}`}** from the quotation (${remaining} active line(s) remaining).`;
            } else if (activeUnexcluded.length > 1) {
              directResponseText = `Which line would you like to remove? Reply with the item code or line number (1–${activeUnexcluded.length}).`;
            } else {
              directResponseText = 'That item is not in the active quotation review.';
            }
          } else if (cmd.kind === 'drop_unresolved_and_finalize' || cmd.kind === 'finalize_active_quote') {
            let workingRev = activeRev;
            const droppedLabels: string[] = [];
            if (cmd.kind === 'drop_unresolved_and_finalize') {
              const unresolvedLines = activeRev.lines.filter(
                (l) =>
                  !l.excluded &&
                  ((!l.entityId && !l.unitPrice) ||
                    !l.quotedQuantity ||
                    !Number.isFinite(Number(l.quotedQuantity)) ||
                    Number(l.quotedQuantity) <= 0),
              );
              if (unresolvedLines.length > 0) {
                for (const ul of unresolvedLines) {
                  droppedLabels.push(ul.itemTitle ?? ul.itemCode ?? ul.requirementText ?? `Line #${ul.ordinal}`);
                }
                workingRev = await this.quotations.patchReview(ws, scope.actorId, scope.effectiveAudience, activeRev.id, {
                  expectedRevision: activeRev.revision,
                  audience: scope.effectiveAudience,
                  lineUpdates: unresolvedLines.map((ul) => ({
                    lineId: ul.id,
                    excluded: true,
                    excludedAcknowledged: true,
                  })),
                });
              }
            }
            const remainingActive = workingRev.lines.filter((l) => !l.excluded);
            if (remainingActive.length === 0) {
              directResponseText =
                'There are no verified items left in this quotation. Share the products or catalog codes with quantities to prepare a quote.';
            } else {
              const committed = await tryAuthorizeDirectDraftForTurn(
                workingRev,
                'finalize_quotation',
                ctx.memory.activeWorkflowId ?? `wf_${workingRev.id}`,
              );
              if (committed) {
                workflowContract = committed.workflow;
                nextActiveReviewId = workingRev.id;
                directResponseText =
                  droppedLabels.length > 0
                    ? `Skipped the unresolved item(s) (${droppedLabels.join(', ')}) and generated your quotation.\n\n${committed.summaryText}`
                    : committed.summaryText;
              } else {
                workflowContract = await this.workflows.computeContractForReview(
                  ws,
                  ctx.threadId,
                  workingRev.id,
                  scope.effectiveAudience,
                  scope.capabilities,
                  { turnId: ctx.turnId },
                );
                const gap = deriveQuoteGapModel(workingRev);
                const blockerLineIds = new Set(gap.commercialBlockers.map((b) => b.lineId).filter(Boolean));
                const reasons = [
                  ...gap.commercialBlockers.map((b) => b.message),
                  ...gap.missingQuantityRows
                    .filter((r) => !blockerLineIds.has(r.lineId))
                    .map((r) => `quantity for ${r.displayName}`),
                  ...gap.unresolvedMatches
                    .filter((r) => !blockerLineIds.has(r.lineId))
                    .map((r) => `catalog match for ${r.displayName}`),
                ];
                directResponseText =
                  reasons.length > 0
                    ? `Before generating the quotation PDF, please confirm:\n${reasons.map((r) => `- ${r}`).join('\n')}\n\nShare each missing item's **unit price & description** (to save it to your catalog and quote it), or reply **"skip and create quotation"** to generate the PDF with the verified items.`
                    : `${droppedLabels.length > 0 ? `Skipped ${droppedLabels.join(', ')}. ` : ''}Draft quotation preview is ready for **${workingRev.buyerName ?? 'your quotation'}** (${remainingActive.length} item(s), total **${formatBriefMoney(workingRev.totals?.grandTotal ?? workingRev.totals?.subtotal, workingRev.totals?.currency ?? 'INR')}**${workingRev.totals?.taxConfirmed ? ' incl. tax' : ' before tax'}). Click **Open** to preview or edit any field, reply in chat with changes, or click **Confirm** to generate the PDF.`;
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
        nextPendingQuoteStart = true;
        directResponseText =
          'Yes. What would you like to quote? Send the products or services with quantities, or attach an RFQ.';
      }
    }

    // Mixed quote + cover email request ("Quote these three, add ₹500 shipping and write a short cover email"):
    // Append a grounded, copyable cover email draft citing ONLY the verified review lines/totals (never sends email!).
    const wantsCoverEmailDraft =
      Boolean(directResponseText) &&
      Boolean(nextActiveReviewId ?? workflowContract?.reviewId) &&
      /\b(?:write|draft|compose|include|add)\s+(?:a\s+|an\s+)?(?:short\s+|brief\s+|quick\s+|polite\s+|professional\s+)?(?:cover\s+)?(?:e-?mail|message|cover\s+note)\b/i.test(
        ctx.message,
      );
    if (wantsCoverEmailDraft) {
      const targetRevId = nextActiveReviewId ?? workflowContract?.reviewId ?? null;
      const revForEmail = targetRevId
        ? await this.quotations.getReview(ws, targetRevId, scope.effectiveAudience, actorScope).catch(() => null)
        : null;
      if (revForEmail) {
        const activeLines = revForEmail.lines.filter((l) => !l.excluded);
        const cur = revForEmail.totals?.currency ?? 'INR';
        const bulletLines = activeLines
          .map(
            (l) =>
              `- ${l.itemTitle ?? l.itemCode ?? l.requirementText}${l.itemCode ? ` (${l.itemCode})` : ''}${l.quotedQuantity ? ` — Qty: ${l.quotedQuantity}${l.unit ? ` ${l.unit}` : ''}` : ''}${l.unitPrice ? ` @ ${formatBriefMoney(l.unitPrice, l.currency ?? cur)}` : ''}`,
          )
          .join('\n');
        const freightLine =
          revForEmail.totals?.freightMode === 'chargeable' && revForEmail.totals.freightAmount
            ? `\nShipping / freight: ${formatBriefMoney(revForEmail.totals.freightAmount, cur)}`
            : '';
        const totalLine =
          revForEmail.totals?.grandTotal && Number(revForEmail.totals.grandTotal) > 0
            ? `\nEstimated total${revForEmail.totals.taxConfirmed ? ' (incl. tax)' : ' (before tax)'}: ${formatBriefMoney(revForEmail.totals.grandTotal, cur)}`
            : '';
        const greeting = revForEmail.buyerName ? `Dear ${revForEmail.buyerName} team,` : 'Hello,';
        const coverEmailBlock =
          `\n\n---\n### Draft Cover Email (ready to edit or copy — not sent)\n\n` +
          `**Subject:** Quotation for ${activeLines.length} item${activeLines.length === 1 ? '' : 's'}${revForEmail.buyerName ? ` — ${revForEmail.buyerName}` : ''}\n\n` +
          `${greeting}\n\n` +
          `Please find our quotation details below for your review:\n\n` +
          `${bulletLines}${freightLine}${totalLine}\n\n` +
          `Please let us know if you would like any adjustments before we finalize the quotation PDF.\n\n` +
          `Best regards,\nSales Team`;
        directResponseText = `${directResponseText}${coverEmailBlock}`;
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
        pageSize: discoveryWithPool.requirement.requestedCount ?? 10,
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

    const poolVerifiedCount = discoveryWithPool?.allEligibleCandidates
      ? discoveryWithPool.allEligibleCandidates.filter((c) => c.verified).length
      : 0;
    const paginationMatchLabel =
      activeSessionMeta && poolVerifiedCount === activeSessionMeta.totalEligible
        ? 'verified matches'
        : `matching options (${poolVerifiedCount} verified)`;
    const paginationNote =
      activeSessionMeta && activeSessionMeta.remainingCount > 0
        ? `Showing ${activeSessionMeta.shownCount} of ${activeSessionMeta.totalEligible} ${paginationMatchLabel} (${activeSessionMeta.remainingCount} more available — ask "show more" or "aur dikhao" to see the next page).`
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

    const visibleDisplayLimit = discoveryWithPool?.requirement.requestedCount ?? 10;
    const displayedMemory: DisplayedItemMemory[] = shouldExposeBrowseList
      ? selectableDisplayed.slice(0, Math.min(100, visibleDisplayLimit)).map((item, idx) => ({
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
      preHandledDirectText !== null
        ? 'completed'
        : reqResults.length > 0 && failedCount === reqResults.length
          ? 'failed'
          : failedCount > 0 || partialCount > 0 || degraded
            ? 'partial'
            : 'completed';

    // Core invariant: expose read-only browseItems only when presentation enables catalog listing
    // with an explicit catalog_reference block (or no presentation) and no active workflow owns the turn.
    const catalogMode = rendered.presentation?.catalogMode;
    const hasCatalogReferenceBlock =
      !rendered.presentation ||
      rendered.presentation.blocks.some((b) => b.type === 'catalog_reference');
    const visibleBrowseItems =
      !workflowContract &&
      preliminaryBrowseItems.length > 0 &&
      hasCatalogReferenceBlock &&
      (catalogMode === undefined || catalogMode === 'read_only' || catalogMode === 'select_for_quote')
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
      artifacts: !isPureScheduleTurn && turnOwnedArtifacts.length > 0 ? turnOwnedArtifacts : undefined,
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

    const summarizeAnswerForMemory = (raw: string): string => {
      const cleaned = raw.trim();
      if (cleaned.length <= 800) return cleaned;
      // Preserve BOTH the opening summary AND the closing question / CTA so follow-up turns
      // (e.g. "skip", "yes", "10 each") always know exactly what the assistant just asked!
      return `${cleaned.slice(0, 300)}\n...\n${cleaned.slice(-480)}`;
    };

    const nextRecentTurns = [
      ...(ctx.memory.recentTurns ?? []).slice(-5),
      {
        turnId: ctx.turnId,
        task: turnResult.task,
        messageText: ctx.message.slice(0, 320),
        answerSummary: summarizeAnswerForMemory(rendered.answerText),
        language: parsed.language,
        sourceAt: anchorNowIso,
      },
    ];

    const listToPersist = (
      quoteDiscoveryEmittedItems.length > 0 ? quoteDiscoveryEmittedItems : displayedMemory
    ).map((it) => ({ ...it, sourceAt: it.sourceAt ?? anchorNowIso }));
    const shouldAppendDisplayedList =
      (quoteDiscoveryEmittedItems.length > 0 ||
        (displayedMemory.length > 0 &&
          (parsed.task === 'catalog_browse' ||
            parsed.task === 'pagination' ||
            parsed.task === 'exact_lookup' ||
            parsed.task === 'compare_options'))) &&
      !parsed.responseFormat.namesOnly &&
      parsed.responseFormat.maxLines !== 1;

    if (nextActiveSelection) {
      nextActiveSelection = {
        ...nextActiveSelection,
        sourceAt: nextActiveSelection.sourceAt ?? anchorNowIso,
        ...(activeSessionMeta?.sessionId && !nextActiveSelection.resultSessionId
          ? { resultSessionId: activeSessionMeta.sessionId }
          : {}),
      };
    }

    // Preserve original sourceAt timestamps for carried-forward pointers (NEVER extend an earlier fact's 24h clock!)
    const activeReviewChanged = nextActiveReviewId !== ctx.memory.activeReviewId;
    const nextActiveReviewSourceAt = nextActiveReviewId
      ? activeReviewChanged
        ? anchorNowIso
        : (ctx.memory.activeReviewSourceAt ?? anchorNowIso)
      : null;
    const nextPendingQuoteStartSourceAt = nextPendingQuoteStart
      ? ctx.memory.pendingQuoteStart
        ? (ctx.memory.pendingQuoteStartSourceAt ?? anchorNowIso)
        : anchorNowIso
      : null;
    const stampedPendingQuoteContext = nextPendingQuoteContext
      ? { ...nextPendingQuoteContext, sourceAt: nextPendingQuoteContext.sourceAt ?? anchorNowIso }
      : null;
    const stampedLastArtifact = nextLastArtifact
      ? { ...nextLastArtifact, sourceAt: nextLastArtifact.sourceAt ?? anchorNowIso }
      : null;
    const stampedExplicitSelected = nextExplicitSelected?.map((item) => ({
      ...item,
      sourceAt: item.sourceAt ?? anchorNowIso,
    }));
    const stampedConstraints = parsed.updatedConstraints
      ? { ...parsed.updatedConstraints, sourceAt: anchorNowIso }
      : ctx.memory.activeConstraints;

    const nextMemory: ThreadMemoryState = {
      cases: nextCases,
      focusedCaseId: nextFocusedCaseId,
      undoSnapshots: nextUndoSnapshots,
      displayedLists: shouldAppendDisplayedList
        ? [
            ...(ctx.memory.displayedLists ?? []).slice(-3),
            {
              turnId: ctx.turnId,
              label: ctx.message.slice(0, 50),
              categoryLabel: inferredCategoryLabel,
              sourceAt: anchorNowIso,
              items: listToPersist,
            },
          ]
        : ctx.memory.displayedLists ?? [],
      activeSelection: nextActiveSelection,
      selectionHistory: nextSelectionHistory.map((s) => ({ ...s, sourceAt: s.sourceAt ?? anchorNowIso })),
      priorReviewIds: nextPriorReviewIds,
      explicitSelectedItems: stampedExplicitSelected,
      selectedEntityId: ctx.memory.selectedEntityId ?? null,
      selectedCode: ctx.memory.selectedCode ?? null,
      selectedTitle: ctx.memory.selectedTitle ?? null,
      selectedEntitySourceAt: ctx.memory.selectedEntitySourceAt ?? null,
      activeCategoryLabel: inferredCategoryLabel,
      activeResultSessionId: activeSessionMeta?.sessionId ?? ctx.memory.activeResultSessionId ?? null,
      activeCaseId: workflowContract?.caseId ?? ctx.memory.activeCaseId ?? null,
      activeWorkflowId: workflowContract?.workflowId ?? ctx.memory.activeWorkflowId ?? null,
      activeReviewId: nextActiveReviewId,
      activeReviewSourceAt: nextActiveReviewSourceAt,
      pendingQuoteStart: nextPendingQuoteStart,
      pendingQuoteStartSourceAt: nextPendingQuoteStartSourceAt,
      pendingMissingCatalogItems: nextPendingMissingCatalogItems,
      pendingQuoteContext: stampedPendingQuoteContext,
      lastPendingActionId: workflowContract?.nextAction?.id ?? ctx.memory.lastPendingActionId ?? null,
      lastPendingActionKind: workflowContract?.nextAction?.kind ?? ctx.memory.lastPendingActionKind ?? null,
      lastTask: (turnResult.task ?? parsed.task) as TurnTask,
      lastTopic: ctx.message.slice(0, 80),
      lastArtifact: stampedLastArtifact,
      scheduleFocus: scheduleReadOutcome?.nextScheduleFocus ?? ctx.memory.scheduleFocus ?? null,
      recentTurns: nextRecentTurns,
      activeConstraints: stampedConstraints,
    };

    const latencyMs = Date.now() - startedAt;

    // Queue the terminal event row for atomic persistence inside the commit transaction,
    // WITHOUT emitting it on turnEventBus yet! Emitting before COMMIT races with clients
    // calling GET /threads/:id (which would read the stale uncommitted status='running' row).
    const terminalEventSeq = seq;
    seq += 1;
    const terminalEventLabel = turnStatus === 'completed' ? 'Answer verified' : 'Partial answer ready';
    const terminalEventPayload = {
      status: turnStatus,
      revision: ctx.revision,
      supportedClaims: allSupported.length,
      gaps: allGaps.length,
    };
    pendingEvents.push({
      seq: terminalEventSeq,
      eventType: 'completed',
      label: terminalEventLabel,
      payload: terminalEventPayload,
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

    const finalTurnView: PersistedTurnView = persistedRow
      ? {
          ...this.toTurnView(persistedRow),
          ...(turnOwnedArtifacts.length > 0 ? { artifacts: turnOwnedArtifacts } : {}),
        }
      : await this.getTurn(ws, ctx.turnId, scope.effectiveAudience);

    // Emit terminal SSE event strictly AFTER PostgreSQL COMMIT has succeeded, carrying the
    // committed PersistedTurnView so clients can render the reply & PDF in 0ms extra RTT!
    this.turnEventBus.emit(`${ws}:${ctx.turnId}`, {
      seq: terminalEventSeq,
      event_type: 'completed',
      label: terminalEventLabel,
      payload: { ...terminalEventPayload, turn: finalTurnView },
      created_at: new Date().toISOString(),
    });

    this.logger.log(
      { workspace: redact(ws), turn: redact(ctx.turnId), status: turnStatus, latencyMs, reqs: requirements.length },
      'Conversation turn completed',
    );
    return finalTurnView;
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
    return this.database.withTenant(ws, async (tx) => {
      const row = await one<{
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
      );
      if (!row) throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
      if (actor && !actor.canViewAll && row.thread_created_by !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'turn_not_found', 'Turn not found.');
      }
      if (effectiveAudience === 'buyer' && row.effective_audience === 'internal') {
        throw apiError(HttpStatus.FORBIDDEN, 'internal_turn_denied', 'Your role cannot open an internal-audience turn.');
      }
      const events = await q<{ seq: number; event_type: string; label: string; payload: Record<string, unknown>; created_at: string }>(
        tx,
        sql`SELECT seq, event_type, label, payload, created_at
            FROM conversation_turn_events
            WHERE workspace_id = ${ws} AND turn_id = ${turnId} AND seq > ${afterSeq}
            ORDER BY seq ASC
            LIMIT 200`,
      );
      return { turn: this.toTurnView(row), events };
    });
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
    if (cached) {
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
      const snap = await this.helpReadinessInFlight.run(ws, async () => {
        const rechecked = this.helpReadinessCache.get(ws);
        if (rechecked) return rechecked;
        const fresh = await this.database.withTenant(ws, async (tx) => {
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
        this.helpReadinessCache.set(ws, fresh);
        return fresh;
      });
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
