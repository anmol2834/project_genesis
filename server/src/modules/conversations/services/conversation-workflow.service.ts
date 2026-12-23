/**
 * Durable conversation workflow state machine & structured command engine
 * (Sections 3, 4, 6 & 7).
 *
 * Guarantees:
 *  - Backend decides `nextAction` (missing nextAction = ordinary chat; browsing
 *    NEVER mounts an inventory editor or order stepper).
 *  - One active `proposed` action per thread; completed/skipped/superseded
 *    actions retire into immutable read-only receipts (`conversation_workflow_actions`).
 *  - Structured review commands patch/create `quote_reviews` directly without
 *    prose round-trips, synthetic chat submissions, or re-running embeddings.
 *  - Skipping a workflow step never requires `stock.verify` and never overwrites
 *    prior stock observations or timestamps.
 *  - Offers read-only recovery preview for older multi-line turns without
 *    backfilling or mutating history on load.
 */
import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, uuidArray } from '../../knowledge/knowledge.db.js';
import { KnowledgeRetrievalService } from '../../knowledge/services/knowledge-retrieval.service.js';
import { CommercialPricingService } from '../../pricing/services/commercial-pricing.service.js';
import { BrandAssetsService } from '../../quotations/services/brand-assets.service.js';
import { QuotationsService } from '../../quotations/services/quotations.service.js';
import type {
  Audience,
  ConversationActorScope,
  QuoteGapModel,
  QuoteGapRow,
  ThreadMemoryState,
  WorkflowActionKind,
  WorkflowInteractionContract,
  WorkflowNextAction,
} from '../dto/conversation.contracts.js';
import { isWithinRolling24Hours } from './working-context.service.js';
import { assertConversationThreadAccess } from '../thread-access.js';
import { extractStructuredLineItems } from './request-parser.service.js';

export const startQuoteFromSelectionSchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(120),
  audience: z.enum(['buyer', 'internal']).default('buyer'),
  buyerName: z.string().trim().max(240).nullable().optional(),
  actionId: z.string().uuid().optional(),
  expectedRevision: z.number().int().min(1).optional(),
  items: z
    .array(
      z.object({
        entityId: z.string().uuid(),
        code: z.string().trim().max(160).nullable().optional(),
        title: z.string().trim().max(300).nullable().optional(),
        quantity: z.string().regex(/^\d+(\.\d+)?$/).nullable().optional(),
        unit: z.string().trim().max(40).nullable().optional(),
      }),
    )
    .min(1)
    .max(500),
});

export const commitWorkflowActionSchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(120),
  expectedRevision: z.number().int().min(1),
  audience: z.enum(['buyer', 'internal']).default('buyer'),
  decision: z.enum([
    'skip',
    'submit_quantities',
    'verify_stock',
    'resolve_shortfall',
    'update_quote_details',
    'restore_legacy_selection',
  ]),
  lineQuantities: z
    .array(
      z.object({
        lineId: z.string().uuid(),
        quotedQuantity: z.string().regex(/^\d+(\.\d+)?$/).nullable().optional(),
        unit: z.string().trim().max(40).nullable().optional(),
        excluded: z.boolean().optional(),
      }),
    )
    .optional(),
  stockUpdates: z
    .array(
      z.object({
        entityId: z.string().uuid(),
        quantity: z.string().regex(/^\d+(\.\d+)?$/),
        location: z.string().trim().min(1).max(120).default('default'),
        basis: z.enum(['available_to_sell', 'physical_on_hand', 'service_capacity']).default('available_to_sell'),
        unit: z.string().trim().min(1).max(40).default('units'),
        expectedRevision: z.number().int().min(0).optional(),
      }),
    )
    .optional(),
  shortfallChoices: z
    .array(
      z.object({
        lineId: z.string().uuid(),
        choice: z.enum(['partial', 'alternative', 'other_location', 'lead_time', 'defer']),
        quotedQuantity: z.string().regex(/^\d+(\.\d+)?$/).optional(),
        location: z.string().trim().max(120).optional(),
        note: z.string().trim().max(300).optional(),
      }),
    )
    .optional(),
  quoteDetails: z
    .object({
      buyerName: z.string().trim().max(240).nullable().optional(),
      contactName: z.string().trim().max(200).nullable().optional(),
      email: z.string().trim().max(200).nullable().optional(),
      phone: z.string().trim().max(40).nullable().optional(),
      address: z.string().trim().max(500).nullable().optional(),
      taxId: z.string().trim().max(80).nullable().optional(),
      validityDays: z.number().int().min(1).max(365).optional(),
      paymentTerms: z.string().trim().max(400).optional(),
      deliveryTerms: z.string().trim().max(400).optional(),
      sellerLogoSkipped: z.boolean().optional(),
    })
    .optional(),
  legacyTurnId: z.string().uuid().optional(),
});

export interface SettledActionReceiptView {
  actionId: string;
  workflowId: string;
  reviewId: string | null;
  kind: WorkflowActionKind;
  state: 'committed' | 'skipped' | 'superseded';
  revision: number;
  summary: string;
  settledAt: string | null;
}

export interface LegacyRecoveryPreview {
  turnId: string;
  createdAt: string;
  rawMessage: string;
  parsedLines: Array<{ sku: string; quantity: string | null; unit: string | null }>;
  laterSelectionNote: string | null;
}

/**
 * Single authoritative gap evaluator (Section 5.3).
 * Used identically by chat prose, compact inline forms, RFQ continuation,
 * and direct-draft authorization so no interface can contradict another.
 */
export function deriveQuoteGapModel(review: {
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
}): QuoteGapModel {
  const activeLines = review.lines.filter((l) => !l.excluded);
  const unresolved = review.unresolvedDecisions ?? [];
  const allBlocking = unresolved.filter((d) => d.severity === 'blocking');
  const warnings = unresolved
    .filter((d) => d.severity === 'warning')
    .map((d) => ({ lineId: d.lineId ?? null, ordinal: d.ordinal ?? null, code: d.code, message: d.message }));

  const missingQuantityRows: QuoteGapRow[] = [];
  const unitConflicts: QuoteGapRow[] = [];
  const unresolvedMatches: QuoteGapRow[] = [];

  for (const l of activeLines) {
    const displayName = l.itemTitle?.trim() || l.itemCode?.trim() || l.requirementText?.trim() || `Item #${l.ordinal}`;
    if (!l.entityId) {
      unresolvedMatches.push({
        lineId: l.id,
        ordinal: l.ordinal,
        displayName,
        itemCode: l.itemCode ?? null,
        unit: l.unit ?? null,
        reason: 'offering_unmatched',
      });
    }
    if (l.unitConflictReason) {
      unitConflicts.push({
        lineId: l.id,
        ordinal: l.ordinal,
        displayName,
        itemCode: l.itemCode ?? null,
        unit: l.unit ?? null,
        reason: l.unitConflictReason,
      });
    } else if (!l.quotedQuantity || Number(l.quotedQuantity) <= 0) {
      missingQuantityRows.push({
        lineId: l.id,
        ordinal: l.ordinal,
        displayName,
        itemCode: l.itemCode ?? null,
        unit: l.unit ?? null,
        reason: 'quantity_missing',
      });
    }
  }

  const commercialBlockers = allBlocking
    .filter((d) => d.code !== 'quantity_missing' && d.code !== 'unit_conflict')
    .map((d) => ({ lineId: d.lineId ?? null, ordinal: d.ordinal ?? null, code: d.code, message: d.message }));

  const bd = (review.buyerDetails ?? {}) as Record<string, unknown>;
  const isAnonymous = bd.anonymousMode === true || bd.anonymousMode === 'true';
  const buyerName = review.buyerName?.trim() || null;
  const buyerPhone = typeof bd.phone === 'string' && bd.phone.trim() ? bd.phone.trim() : null;
  const missingBuyerFields: Array<'buyerName' | 'phone'> = [];
  if (!isAnonymous) {
    if (!buyerName) missingBuyerFields.push('buyerName');
    if (!buyerPhone) missingBuyerFields.push('phone');
  }

  const canGenerate =
    activeLines.length > 0 &&
    missingBuyerFields.length === 0 &&
    missingQuantityRows.length === 0 &&
    unitConflicts.length === 0 &&
    unresolvedMatches.length === 0 &&
    commercialBlockers.length === 0;

  return {
    missingBuyerFields,
    missingQuantityRows,
    unitConflicts,
    unresolvedMatches,
    commercialBlockers,
    warnings,
    requiredDecisions: unresolved.map((d) => ({
      lineId: d.lineId ?? null,
      ordinal: d.ordinal ?? null,
      code: d.code,
      severity: d.severity,
      message: d.message,
    })),
    canGenerate,
    revision: review.revision,
  };
}

@Injectable()
export class ConversationWorkflowService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(QuotationsService) private readonly quotations: QuotationsService,
    @Inject(CommercialPricingService) private readonly pricing: CommercialPricingService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(BrandAssetsService) private readonly brandAssets: BrandAssetsService,
  ) {}

  async computeContractForReview(
    ws: string,
    threadId: string,
    reviewId: string,
    effectiveAudience: Audience,
    capabilities: string[],
    opts?: {
      workflowId?: string;
      caseId?: string | null;
      turnId?: string | null;
      skippedKindsForDep?: Set<string>;
      readOnly?: boolean;
      existingActionId?: string | null;
      prefetchedReview?: Awaited<ReturnType<QuotationsService['getReview']>>;
    },
  ): Promise<WorkflowInteractionContract> {
    const review = opts?.prefetchedReview ?? (await this.quotations.getReview(ws, reviewId, effectiveAudience));
    const workflowId = opts?.workflowId ?? `wf_${review.id}`;
    const caseId = opts?.caseId ?? null;
    const ownerTurnId = opts?.turnId ?? null;
    const depVersion = `r${review.revision}`;
    const canVerifyStock = capabilities.includes('stock.verify');
    const canUpdateLogo = capabilities.includes('workspace.update');
    const skipped = opts?.skippedKindsForDep ?? new Set<string>();
    const gapModel = deriveQuoteGapModel(review);

    const emitAction = (
      kind: WorkflowActionKind,
      revision: number,
      dependencyVersion: string,
      payload: Record<string, unknown>,
    ): Promise<WorkflowNextAction> => {
      const enrichedPayload: Record<string, unknown> = { ...payload, gapModel };
      if (opts?.readOnly) {
        return Promise.resolve({
          id: opts.existingActionId ?? 'readonly',
          kind,
          reason: String(enrichedPayload.reason ?? kind),
          lineIds: Array.isArray(enrichedPayload.lineIds) ? (enrichedPayload.lineIds as string[]) : [],
          allowedChoices: Array.isArray(enrichedPayload.allowedChoices) ? (enrichedPayload.allowedChoices as string[]) : [],
          canSkip: Boolean(enrichedPayload.canSkip),
          dependencyVersion,
          payload: enrichedPayload,
        });
      }
      return this.proposeAction(ws, {
        threadId,
        turnId: ownerTurnId,
        caseId,
        reviewId,
        workflowId,
        kind,
        effectiveAudience,
        revision,
        dependencyVersion,
        payload: enrichedPayload,
      });
    };

    // 1) If a committed draft already exists for this review, surface download_draft_pdf in chat!
    if (review.status === 'DRAFT_CREATED' && review.drafts.length > 0) {
      const latest = review.drafts[0];
      const action = await emitAction('download_draft_pdf', review.revision, `${depVersion}:draft:${latest.id}`, {
          reason: 'draft_pdf_generated',
          lineIds: review.lines.filter((l) => !l.excluded).map((l) => l.id),
          allowedChoices: ['download_pdf', 'retry_pdf', 'open_review'],
          canSkip: false,
          draftId: latest.id,
          draftCode: latest.draftCode,
          versionNumber: latest.versionNumber,
          templateId: latest.templateId,
          approvalStatus: latest.approvalStatus,
          pdfStatus: latest.pdfStatus,
          pdfPageCount: latest.pdfPageCount,
          pdfSizeBytes: latest.pdfSizeBytes,
          pdfError: latest.pdfError,
          totals: latest.totals,
      });
      return {
        workflowId,
        caseId,
        ownerTurnId,
        reviewId: review.id,
        draftId: latest.id,
        revision: review.revision,
        state: 'draft_ready',
        actionState: 'proposed',
        nextAction: action,
      };
    }

    const activeLines = review.lines.filter((l) => !l.excluded);

    // 1b) Blocking commercial safety checks: ANY blocking decision other than missing quantity / unit conflict
    //     (including offering_unmatched, price_missing, price_stale, price_conflicting, price_ineligible,
    //     price_restricted, visibility_revoked, substitution_unaccepted, specification_mismatch,
    //     mixed_currencies, freight_unresolved, rfq_line_pending, rfq_line_failed, etc.) MUST block review_ready!
    const allBlockingDecisions = review.unresolvedDecisions.filter((d) => d.severity === 'blocking');
    const blockingDecisions = allBlockingDecisions.filter(
      (d) => d.code !== 'quantity_missing' && d.code !== 'unit_conflict',
    );
    if (blockingDecisions.length > 0) {
      const affectedLineIds = activeLines
        .filter((l) => blockingDecisions.some((d) => d.ordinal === l.ordinal))
        .map((l) => l.id);
      const action = await emitAction('review_quote', review.revision, `${depVersion}:blocking`, {
        reason: blockingDecisions[0].code,
        lineIds: affectedLineIds,
        allowedChoices: ['edit_review', 'accept_substitution', 'exclude_line'],
        canSkip: false,
        reviewId: review.id,
        revision: review.revision,
        blockingCount: allBlockingDecisions.length,
        blockingDecisions,
        unresolvedDecisions: review.unresolvedDecisions,
        totals: review.totals,
      });
      return {
        workflowId,
        caseId,
        ownerTurnId,
        reviewId: review.id,
        revision: review.revision,
        state: 'needs_decision',
        actionState: 'proposed',
        nextAction: action,
      };
    }

    // 2) Missing quantities or unit conflicts (highest priority blocking decision)
    const qtyOrUnitMissing = activeLines.filter(
      (l) => !l.quotedQuantity || Number(l.quotedQuantity) <= 0 || Boolean(l.unitConflictReason),
    );
    if (qtyOrUnitMissing.length > 0) {
      const savedLinesCount = activeLines.length - qtyOrUnitMissing.length;
      const action = await emitAction('enter_quantities', review.revision, `${depVersion}:qty`, {
          reason: qtyOrUnitMissing.some((l) => l.unitConflictReason)
            ? 'unit_conflict_or_quantity_missing'
            : 'quantity_missing',
          lineIds: qtyOrUnitMissing.map((l) => l.id),
          allowedChoices: ['submit_quantities', 'exclude_line'],
          canSkip: false,
          totalActiveLines: activeLines.length,
          savedLinesCount,
          lines: qtyOrUnitMissing.map((l) => ({
            lineId: l.id,
            ordinal: l.ordinal,
            entityId: l.entityId,
            itemCode: l.itemCode,
            itemTitle: l.itemTitle || l.requirementText,
            requestedQuantity: l.requestedQuantity,
            quotedQuantity: l.quotedQuantity,
            unit: l.unit,
            billingBasis: l.billingBasis,
            unitPrice: l.unitPrice,
            currency: l.currency,
            unitConflictReason: l.unitConflictReason,
          })),
      });
      return {
        workflowId,
        caseId,
        ownerTurnId,
        reviewId: review.id,
        revision: review.revision,
        state: 'needs_quantities',
        actionState: 'proposed',
        nextAction: action,
      };
    }

    // 3) Stock is ADVISORY for rough quotations on physical goods only (omitted on services; never blocks with a stock form!)
    const stockAdvisories = activeLines
      .filter(
        (l) =>
          l.itemKind === 'product_variant' &&
          (l.stockStatus === 'insufficient' ||
            l.stockStatus === 'stale' ||
            l.stockStatus === 'conflict_erp' ||
            l.stockStatus === 'on_hand_only' ||
            l.stockStatus === 'unverified'),
      )
      .map((l) => ({
        lineId: l.id,
        ordinal: l.ordinal,
        itemCode: l.itemCode,
        itemTitle: l.itemTitle || l.requirementText,
        quotedQuantity: l.quotedQuantity,
        unit: l.unit,
        stockStatus: l.stockStatus,
        note:
          l.stockStatus === 'insufficient'
            ? (review.unresolvedDecisions.find((u) => u.ordinal === l.ordinal && u.code === 'stock_insufficient')?.message ??
              'Availability subject to confirmation (requested quantity exceeds verified stock).')
            : 'Availability subject to confirmation.',
      }));

    // 4) Minimal personalized buyer details: require ONLY client name and client phone number (unless anonymous mode enabled)
    const bd = (review.buyerDetails ?? {}) as Record<string, unknown>;
    const isAnonymousQuote = bd.anonymousMode === true || bd.anonymousMode === 'true';
    const currentBuyerName = review.buyerName?.trim() || null;
    const currentBuyerPhone = typeof bd.phone === 'string' && bd.phone.trim() ? bd.phone.trim() : null;
    const missingFields: Array<'buyerName' | 'phone'> = [];
    if (!isAnonymousQuote) {
      if (!currentBuyerName) missingFields.push('buyerName');
      if (!currentBuyerPhone) missingFields.push('phone');
    }

    if (missingFields.length > 0 && !skipped.has(`provide_quote_details:${depVersion}`)) {
      const action = await emitAction('provide_quote_details', review.revision, `${depVersion}:details`, {
        reason: missingFields.length === 1 && missingFields[0] === 'phone' ? 'client_phone_missing' : 'client_details_missing',
        lineIds: activeLines.map((l) => l.id),
        allowedChoices: ['update_quote_details'],
        canSkip: false,
        reviewId: review.id,
        revision: review.revision,
        missingFields,
        buyerName: currentBuyerName,
        buyerPhone: currentBuyerPhone,
        stockAdvisories,
        lines: activeLines.map((l) => ({
          lineId: l.id,
          ordinal: l.ordinal,
          itemCode: l.itemCode,
          itemTitle: l.itemTitle || l.requirementText,
          quotedQuantity: l.quotedQuantity,
          unit: l.unit,
          unitPrice: l.unitPrice,
          currency: l.currency,
          lineSubtotal: l.lineSubtotal,
        })),
        totals: review.totals,
      });
      return {
        workflowId,
        caseId,
        ownerTurnId,
        reviewId: review.id,
        revision: review.revision,
        state: 'needs_decision',
        actionState: 'proposed',
        nextAction: action,
      };
    }

    // 5) Review is ready! Compact summary + 1-click Generate draft PDF
    const logoRes = await this.brandAssets.resolveSellerLogo(ws, review.sellerLogoAssetId);
    const shouldPromptLogo = logoRes.status === 'absent' && !review.sellerLogoSkipped && !skipped.has(`upload_logo:${depVersion}`);
    const action = await emitAction('review_quote', review.revision, `${depVersion}:review`, {
        reason: 'review_ready_for_confirmation',
        lineIds: activeLines.map((l) => l.id),
        allowedChoices: ['edit_review', 'change_template', 'confirm_draft'],
        canSkip: false,
        reviewId: review.id,
        revision: review.revision,
        templateId: review.templateId,
        templateVersion: review.templateVersion,
        templateSelectionReason: review.templateSelectionReason,
        logoStatus: logoRes.status,
        logoError: logoRes.status === 'transient_error' ? logoRes.message : null,
        shouldPromptLogo,
        canUploadLogo: canUpdateLogo,
        canVerifyStock,
        sellerLogoSkipped: review.sellerLogoSkipped,
        buyerNameMissing: !currentBuyerName,
        buyerPhoneMissing: !currentBuyerPhone,
        freightUnresolved: review.unresolvedDecisions.some((d) => d.code === 'freight_unresolved'),
        blockingCount: review.unresolvedDecisions.filter((d) => d.severity === 'blocking').length,
        unresolvedDecisions: review.unresolvedDecisions,
        stockAdvisories,
        totals: review.totals,
    });

    return {
      workflowId,
      caseId,
      ownerTurnId,
      reviewId: review.id,
      revision: review.revision,
      state: 'review_ready',
      actionState: 'proposed',
      nextAction: action,
    };
  }

  /** Retires irrelevant open selection panels (e.g. when user defers: "no, I'll tell you") without touching any confirmed review. */
  async retireOpenSelectionActions(ws: string, threadId: string): Promise<void> {
    await this.database.withTenant(ws, async (tx) => {
      await tx.execute(sql`
        UPDATE conversation_workflow_actions
        SET state = 'superseded', settled_at = now(), updated_at = now()
        WHERE workspace_id = ${ws}
          AND thread_id = ${threadId}
          AND action_kind = 'select_items'
          AND state = 'proposed'`);
    });
  }

  async proposeAction(
    ws: string,
    input: {
      threadId: string;
      turnId?: string | null;
      caseId?: string | null;
      reviewId?: string | null;
      workflowId: string;
      kind: WorkflowActionKind;
      effectiveAudience: Audience;
      revision: number;
      dependencyVersion: string;
      payload: Record<string, unknown>;
      expiresAt?: Date | null;
    },
  ): Promise<WorkflowNextAction> {
    const expiresAtIso = (input.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000)).toISOString();
    return this.database.withTenant(ws, async (tx) => {
      // Supersede prior open proposed actions in this thread & audience scope so at most ONE active control exists
      await tx.execute(sql`
        UPDATE conversation_workflow_actions
        SET state = 'superseded', settled_at = now(), updated_at = now()
        WHERE workspace_id = ${ws}
          AND thread_id = ${input.threadId}
          AND effective_audience = ${input.effectiveAudience}
          AND state = 'proposed'`);

      const row = await one<{ id: string }>(
        tx,
        sql`INSERT INTO conversation_workflow_actions (
              workspace_id, thread_id, turn_id, review_id, workflow_id, action_kind,
              state, effective_audience, revision, dependency_version, payload_json,
              case_id, expires_at
            ) VALUES (
              ${ws}, ${input.threadId}, ${input.turnId ?? null}, ${input.reviewId ?? null},
              ${input.workflowId}, ${input.kind}, 'proposed', ${input.effectiveAudience},
              ${input.revision}, ${input.dependencyVersion}, ${jsonb(input.payload)},
              ${input.caseId ?? null}, ${expiresAtIso}::timestamptz
            ) RETURNING id`,
      );

      return {
        id: row!.id,
        kind: input.kind,
        reason: String(input.payload.reason ?? input.kind),
        lineIds: Array.isArray(input.payload.lineIds) ? (input.payload.lineIds as string[]) : [],
        allowedChoices: Array.isArray(input.payload.allowedChoices) ? (input.payload.allowedChoices as string[]) : [],
        canSkip: Boolean(input.payload.canSkip),
        dependencyVersion: input.dependencyVersion,
        payload: input.payload,
      };
    });
  }

  /**
   * PURE read model for loading the active workflow state of a thread (Sections 3, 4 & 7).
   * Zero database writes on GET/load/poll! Enforces rolling 24-hour expiry on open proposed
   * actions and never triggers automatic legacy restoration after expiry.
   */
  async getThreadWorkflow(
    ws: string,
    threadId: string,
    effectiveAudience: Audience,
    capabilities: string[],
    actor?: ConversationActorScope,
  ): Promise<{
    workflow: WorkflowInteractionContract | null;
    settledReceipts: SettledActionReceiptView[];
    legacyRecoveryPreview: LegacyRecoveryPreview | null;
    canWrite: boolean;
  }> {
    const threadAccess = await assertConversationThreadAccess(this.database, ws, threadId, actor, 'read');
    const canWrite = !actor || threadAccess.createdBy === actor.userId;
    const nowUtc = new Date();

    const rows = await this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        turn_id: string | null;
        case_id?: string | null;
        review_id: string | null;
        workflow_id: string;
        action_kind: WorkflowActionKind;
        state: 'proposed' | 'committed' | 'skipped' | 'superseded';
        effective_audience: Audience;
        revision: number;
        dependency_version: string;
        payload_json: Record<string, unknown>;
        receipt_json: Record<string, unknown> | null;
        created_at?: string | null;
        expires_at?: string | null;
        settled_at: string | null;
      }>(
        tx,
        sql`SELECT id, turn_id, case_id, review_id, workflow_id, action_kind, state, effective_audience,
                   revision, dependency_version, payload_json, receipt_json, created_at, expires_at, settled_at
            FROM conversation_workflow_actions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId}
              ${effectiveAudience === 'buyer' ? sql`AND effective_audience = 'buyer'` : sql``}
            ORDER BY created_at DESC
            LIMIT 25`,
      ),
    );

    const activeRow =
      rows.find((r) => {
        if (r.state !== 'proposed') return false;
        // Rolling 24h read cutoff: expired proposed actions are NEVER surfaced as active editable controls
        if (r.expires_at && Date.parse(r.expires_at) <= nowUtc.getTime()) return false;
        if (r.created_at && !isWithinRolling24Hours(r.created_at, nowUtc, r.expires_at)) return false;
        return true;
      }) ?? null;

    let workflow: WorkflowInteractionContract | null = null;
    if (activeRow) {
      // PURE read projection (readOnly: true ALWAYS -> zero DB writes on GET/load/poll!)
      if (activeRow.review_id && (activeRow.action_kind === 'download_draft_pdf' || activeRow.action_kind === 'review_quote')) {
        const skippedSet = new Set(
          rows
            .filter((r) => r.state === 'skipped' && r.workflow_id === activeRow.workflow_id)
            .map((r) => `${r.action_kind}:${r.dependency_version.split(':')[0]}`),
        );
        workflow = await this.computeContractForReview(ws, threadId, activeRow.review_id, effectiveAudience, capabilities, {
          workflowId: activeRow.workflow_id,
          caseId: activeRow.case_id ?? null,
          turnId: activeRow.turn_id ?? null,
          skippedKindsForDep: skippedSet,
          readOnly: true,
          existingActionId: activeRow.id,
        });
      } else {
        const p = activeRow.payload_json ?? {};
        workflow = {
          workflowId: activeRow.workflow_id,
          caseId: activeRow.case_id ?? null,
          ownerTurnId: activeRow.turn_id ?? null,
          reviewId: activeRow.review_id,
          draftId: typeof p.draftId === 'string' ? p.draftId : null,
          revision: activeRow.revision,
          state:
            activeRow.action_kind === 'download_draft_pdf'
              ? 'draft_ready'
              : activeRow.action_kind === 'review_quote'
                ? 'review_ready'
                : activeRow.action_kind === 'enter_quantities'
                  ? 'needs_quantities'
                  : activeRow.action_kind === 'select_items'
                    ? 'needs_selection'
                    : 'needs_decision',
          actionState: 'proposed',
          nextAction: {
            id: activeRow.id,
            kind: activeRow.action_kind,
            reason: String(p.reason ?? activeRow.action_kind),
            lineIds: Array.isArray(p.lineIds) ? (p.lineIds as string[]) : [],
            allowedChoices: Array.isArray(p.allowedChoices) ? (p.allowedChoices as string[]) : [],
            canSkip: Boolean(p.canSkip),
            dependencyVersion: activeRow.dependency_version,
            payload: p,
          },
        };
      }
    }

    // Scope settled receipts strictly to the focused active workflow/review so receipts from an earlier quote
    // NEVER bleed onto a fresh Quote B selection panel or unrelated lookup reply!
    const focusedWorkflowId = activeRow?.workflow_id ?? workflow?.workflowId ?? null;
    const focusedReviewId = activeRow?.review_id ?? workflow?.reviewId ?? null;
    const settledReceipts: SettledActionReceiptView[] = focusedWorkflowId
      ? rows
          .filter((r) => {
            if (r.state !== 'committed' && r.state !== 'skipped') return false;
            if (r.workflow_id === focusedWorkflowId) return true;
            if (focusedReviewId && r.review_id === focusedReviewId) return true;
            return false;
          })
          .slice(0, 10)
          .map((r) => ({
            actionId: r.id,
            workflowId: r.workflow_id,
            reviewId: r.review_id,
            kind: r.action_kind,
            state: r.state as 'committed' | 'skipped',
            revision: r.revision,
            summary: String(r.receipt_json?.summary ?? `${r.action_kind.replace(/_/g, ' ')} ${r.state}`),
            settledAt: r.settled_at,
          }))
      : [];

    // Section 7: Never offer automatic legacy restoration from raw turns (history is display-only!)
    return { workflow, settledReceipts, legacyRecoveryPreview: null, canWrite };
  }

  /**
   * Directly creates a Quote Review from explicitly selected UI items (Section 4).
   * Zero prose round-trips, zero submitPrompt, zero extra embedding searches.
   */
  async startQuoteFromSelection(
    ws: string,
    actor: { userId: string; capabilities: string[] },
    threadId: string,
    input: z.infer<typeof startQuoteFromSelectionSchema>,
    opts?: { skipMemoryWrite?: boolean; turnId?: string | null },
  ) {
    await assertConversationThreadAccess(
      this.database,
      ws,
      threadId,
      { userId: actor.userId, canViewAll: actor.capabilities.includes('conversations.view_all') },
      'write',
    );
    // Idempotent replay by idempotencyKey: never create duplicate reviews on retry / double-click
    const existingByIdem = await this.database.withTenant(ws, (tx) =>
      one<{ id: string; review_id: string | null }>(
        tx,
        sql`SELECT id, review_id
            FROM conversation_workflow_actions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId} AND idempotency_key = ${input.idempotencyKey}
            LIMIT 1`,
      ),
    );
    if (existingByIdem?.review_id) {
      const existingReview = await this.quotations.getReview(ws, existingByIdem.review_id, input.audience);
      const existingWf = await this.getThreadWorkflow(ws, threadId, input.audience, actor.capabilities);
      return {
        review: existingReview,
        workflow:
          existingWf.workflow ??
          (await this.computeContractForReview(ws, threadId, existingReview.id, input.audience, actor.capabilities)),
        idempotentReplay: true,
      };
    }

    // If an originating select_items actionId was supplied, validate ownership/state/revision and recover server-owned commercial facts
    let carriedFacts: Record<string, unknown> | null = null;
    let carriedUnit: string | null = null;
    let settledSelectActionId: string | null = null;
    let inheritedWorkflowId: string | undefined = undefined;
    if (input.actionId) {
      const selectAction = await this.database.withTenant(ws, (tx) =>
        one<{
          id: string;
          workflow_id: string;
          action_kind: WorkflowActionKind;
          state: string;
          effective_audience: Audience;
          revision: number;
          payload_json: Record<string, unknown>;
        }>(
          tx,
          sql`SELECT id, workflow_id, action_kind, state, effective_audience, revision, payload_json
              FROM conversation_workflow_actions
              WHERE workspace_id = ${ws} AND thread_id = ${threadId} AND id = ${input.actionId}`,
        ),
      );
      if (!selectAction || selectAction.action_kind !== 'select_items') {
        throw apiError(HttpStatus.NOT_FOUND, 'workflow_action_not_found', 'Selection action not found for this thread.');
      }
      inheritedWorkflowId = selectAction.workflow_id;
      if (selectAction.state !== 'proposed') {
        throw apiError(
          HttpStatus.CONFLICT,
          'workflow_action_already_settled',
          `This selection action has already been ${selectAction.state}. Refresh to see the current step.`,
        );
      }
      if (selectAction.effective_audience !== input.audience) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'workflow_audience_mismatch',
          'Selection action does not match the authorized audience scope.',
        );
      }
      if (input.expectedRevision !== undefined && selectAction.revision !== input.expectedRevision) {
        throw apiError(
          HttpStatus.CONFLICT,
          'workflow_revision_conflict',
          `Workflow revision changed (current ${selectAction.revision}, expected ${input.expectedRevision}).`,
        );
      }
      const p = selectAction.payload_json ?? {};
      // Validate that every submitted entityId belongs to this specific selection action's proposed items
      // (prevents injecting arbitrary live entities into a scoped selection action while keeping ad-hoc callers working).
      const allowedActionItems = Array.isArray(p.items)
        ? new Set(
            (p.items as Array<{ entityId?: string }>)
              .map((it) => (typeof it?.entityId === 'string' ? it.entityId : ''))
              .filter(Boolean),
          )
        : null;
      if (allowedActionItems && allowedActionItems.size > 0) {
        const unexpected = input.items.find((it) => !allowedActionItems.has(it.entityId));
        if (unexpected) {
          throw apiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'selection_item_out_of_scope',
            `Selected item "${unexpected.title || unexpected.code || unexpected.entityId}" is not part of this selection action.`,
          );
        }
      }
      if (p.commercialFacts && typeof p.commercialFacts === 'object') {
        carriedFacts = p.commercialFacts as Record<string, unknown>;
      }
      if (typeof p.requestedUnit === 'string' && p.requestedUnit.trim()) {
        carriedUnit = p.requestedUnit.trim();
      }
      settledSelectActionId = selectAction.id;
    }

    const requestedIds = input.items.map((item) => item.entityId);
    const liveEntities = await this.database.withTenant(ws, (tx) =>
      q<{ id: string; entity_kind: string; entity_key: string; title: string; visibility: string }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, e.visibility
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws}
              AND e.id = ANY(${uuidArray(requestedIds)})
              AND e.status = 'active'
              AND s.deleted_at IS NULL
              ${input.audience === 'buyer' ? sql`AND e.visibility <> 'internal_only' AND s.visibility <> 'internal_only'` : sql``}`,
      ),
    );
    const liveById = new Map(liveEntities.map((e) => [e.id, e]));
    const allowedKinds = new Set(['product_variant', 'service_offering', 'product_family', 'offer']);
    for (const item of input.items) {
      const live = liveById.get(item.entityId);
      if (!live) {
        throw apiError(
          HttpStatus.NOT_FOUND,
          'quote_item_not_found',
          `Item "${item.title || item.code || item.entityId}" is no longer active or permitted in your current scope.`,
        );
      }
      if (!allowedKinds.has(live.entity_kind)) {
        throw apiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'non_quotable_entity_kind',
          `"${live.title}" (${live.entity_kind.replace(/_/g, ' ')}) is informational knowledge and cannot be quoted as a product or service.`,
        );
      }
    }

    const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const carriedBuyerName = strOrNull(carriedFacts?.buyerName);
    const carriedBuyerDetails: Record<string, string | null> = {};
    const cContact = strOrNull(carriedFacts?.buyerContactName);
    const cPhone = strOrNull(carriedFacts?.buyerPhone);
    const cEmail = strOrNull(carriedFacts?.buyerEmail);
    const cAddress = strOrNull(carriedFacts?.buyerAddress);
    const cTaxId = strOrNull(carriedFacts?.buyerTaxId);
    if (cContact) carriedBuyerDetails.contactName = cContact;
    if (cPhone) carriedBuyerDetails.phone = cPhone;
    if (cEmail) carriedBuyerDetails.email = cEmail;
    if (cAddress) carriedBuyerDetails.address = cAddress;
    if (cTaxId) carriedBuyerDetails.taxId = cTaxId;

    const cFreightMode = strOrNull(carriedFacts?.freightMode) as
      | 'included'
      | 'chargeable'
      | 'waived'
      | 'inapplicable'
      | 'unresolved'
      | null;
    const carriedFreight = cFreightMode
      ? {
          mode: cFreightMode,
          amount: strOrNull(carriedFacts?.freightAmount) ?? '0',
          currency: strOrNull(carriedFacts?.freightCurrency) ?? 'INR',
          taxable: true,
          payer: 'buyer' as const,
        }
      : undefined;
    const carriedPaymentTerms = strOrNull(carriedFacts?.paymentTerms);
    const carriedDiscountPct =
      typeof carriedFacts?.discountPct === 'number' && Number.isFinite(carriedFacts.discountPct)
        ? carriedFacts.discountPct
        : 0;

    // Atomically claim the proposed select_items action BEFORE creating the review so competing tabs cannot create duplicate reviews
    if (settledSelectActionId) {
      const claimed = await this.database.withTenant(
        ws,
        (tx) =>
          one<{ id: string }>(
            tx,
            sql`UPDATE conversation_workflow_actions
                SET state = 'committed',
                    idempotency_key = ${input.idempotencyKey},
                    actor_user_id = ${actor.userId},
                    settled_at = now(),
                    updated_at = now()
                WHERE workspace_id = ${ws}
                  AND id = ${settledSelectActionId}
                  AND state = 'proposed'
                RETURNING id`,
          ),
        { userId: actor.userId },
      );
      if (!claimed) {
        throw apiError(
          HttpStatus.CONFLICT,
          'workflow_action_already_settled',
          'This selection action was already submitted by another request. Refresh to see the active quotation review.',
        );
      }
    }

    const review = await this.quotations.createReview(ws, actor.userId, input.audience, {
      threadId,
      buyerName: input.buyerName ?? carriedBuyerName ?? null,
      ...(Object.keys(carriedBuyerDetails).length > 0 ? { buyerDetails: carriedBuyerDetails } : {}),
      ...(carriedFreight ? { freightCharge: carriedFreight } : {}),
      ...(carriedPaymentTerms ? { terms: { paymentTerms: carriedPaymentTerms } } : {}),
      audience: input.audience,
      lines: input.items.map((item) => {
        const live = liveById.get(item.entityId)!;
        return {
          requirementText: live.title
            ? `${live.title}${live.entity_key ? ` (${live.entity_key})` : ''}${item.quantity ? ` x ${item.quantity}` : ''}`
            : item.code || item.entityId,
          entityId: live.id,
          itemCode: live.entity_key ?? item.code ?? null,
          itemTitle: live.title ?? item.title ?? null,
          itemKind: live.entity_kind === 'service_offering' ? 'service_offering' : 'product_variant',
          requestedQuantity: item.quantity ?? null,
          quotedQuantity: item.quantity ?? null,
          unit: item.unit ?? carriedUnit ?? null,
          location: 'default',
          discountPct: carriedDiscountPct,
          excluded: false,
          excludedAcknowledged: false,
        };
      }),
    });

    if (settledSelectActionId) {
      await this.database.withTenant(
        ws,
        async (tx) => {
          await tx.execute(sql`
            UPDATE conversation_workflow_actions
            SET review_id = ${review.id},
                receipt_json = ${jsonb({
                  summary: `Started quote review with ${review.lines.length} selected item(s).`,
                  decision: 'start_quote',
                  settledBy: actor.userId,
                  settledAt: new Date().toISOString(),
                })},
                updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${settledSelectActionId}`);
        },
        { userId: actor.userId },
      );
    }

    const workflow = await this.computeContractForReview(ws, threadId, review.id, input.audience, actor.capabilities, {
      ...(inheritedWorkflowId ? { workflowId: inheritedWorkflowId } : {}),
      ...(opts?.turnId ? { turnId: opts.turnId } : {}),
    });

    if (!opts?.skipMemoryWrite) {
      const nowIso = new Date().toISOString();
      await this.database.withTenant(
        ws,
        async (tx) => {
          const th = await one<{ memory_state: ThreadMemoryState; active_revision?: number }>(
            tx,
            sql`SELECT memory_state, active_revision FROM conversation_threads WHERE workspace_id = ${ws} AND id = ${threadId} FOR UPDATE`,
          );
          const prevMem = th?.memory_state ?? {};
          const expectedRev = Number(th?.active_revision ?? 1);
          const prevRev = prevMem.activeReviewId;
          const nextPrior =
            prevRev && prevRev !== review.id
              ? [...new Set([...(prevMem.priorReviewIds ?? []), prevRev])].slice(-8)
              : prevMem.priorReviewIds ?? [];
          const nextMem: ThreadMemoryState = {
            ...prevMem,
            pendingQuoteStart: false,
            pendingQuoteStartSourceAt: null,
            activeSelection: null,
            activeReviewId: review.id,
            activeReviewSourceAt: nowIso,
            priorReviewIds: nextPrior,
            activeWorkflowId: workflow.workflowId,
            lastPendingActionId: workflow.nextAction?.id ?? null,
            lastPendingActionKind: workflow.nextAction?.kind ?? null,
            explicitSelectedItems: review.lines.map((l) => ({
              entityId: l.entityId ?? '',
              entityKind: l.itemKind ?? 'product_variant',
              code: l.itemCode ?? '',
              title: l.itemTitle ?? l.requirementText,
              quantity: l.quotedQuantity,
              unit: l.unit,
              sourceAt: nowIso,
            })),
          };
          await tx.execute(sql`
            UPDATE conversation_threads
            SET memory_state = ${jsonb(nextMem)},
                active_revision = active_revision + 1,
                memory_expires_at = now() + interval '24 hours',
                updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${threadId} AND active_revision = ${expectedRev}`);
        },
        { userId: actor.userId },
      );
    }

    return { review, workflow };
  }

  /**
   * Commits a structured action (skip, submit_quantities, verify_stock,
   * resolve_shortfall, update_quote_details, restore_legacy_selection).
   */
  async commitAction(
    ws: string,
    actor: { userId: string; capabilities: string[] },
    threadId: string,
    actionId: string,
    input: z.infer<typeof commitWorkflowActionSchema>,
  ) {
    await assertConversationThreadAccess(
      this.database,
      ws,
      threadId,
      { userId: actor.userId, canViewAll: actor.capabilities.includes('conversations.view_all') },
      'write',
    );
    // 1) Idempotent replay check
    const existingByIdem = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        review_id: string | null;
        workflow_id: string;
        action_kind: WorkflowActionKind;
        state: string;
        receipt_json: Record<string, unknown> | null;
      }>(
        tx,
        sql`SELECT id, review_id, workflow_id, action_kind, state, receipt_json
            FROM conversation_workflow_actions
            WHERE workspace_id = ${ws} AND idempotency_key = ${input.idempotencyKey}`,
      ),
    );
    if (existingByIdem) {
      const current = await this.getThreadWorkflow(ws, threadId, input.audience, actor.capabilities);
      return {
        idempotentReplay: true,
        receipt: existingByIdem.receipt_json,
        workflow: current.workflow,
      };
    }

    // 2) Restore legacy multi-line turn when explicitly requested by the user
    if (input.decision === 'restore_legacy_selection') {
      if (!input.legacyTurnId) {
        throw apiError(HttpStatus.BAD_REQUEST, 'missing_legacy_turn_id', 'legacyTurnId is required to restore a historical selection.');
      }
      const turn = await this.database.withTenant(ws, (tx) =>
        one<{ message_text: string }>(
          tx,
          sql`SELECT message_text FROM conversation_turns WHERE workspace_id = ${ws} AND thread_id = ${threadId} AND id = ${input.legacyTurnId}`,
        ),
      );
      if (!turn) throw apiError(HttpStatus.NOT_FOUND, 'legacy_turn_not_found', 'Historical turn not found.');
      const pairs = extractStructuredLineItems(turn.message_text);
      if (pairs.length === 0) {
        throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'no_structured_lines', 'No SKU-quantity pairs found in that turn.');
      }
      const resolvedLines: Array<{
        requirementText: string;
        entityId: string | null;
        itemCode: string;
        itemTitle: string | null;
        itemKind: 'product_variant' | 'service_offering' | 'custom_item';
        requestedQuantity: string | null;
        quotedQuantity: string | null;
        unit: string | null;
        location: string;
        discountPct: number;
        excluded: boolean;
        excludedAcknowledged: boolean;
      }> = [];
      for (const p of pairs) {
        const priceRes = await this.retrieval.priceOf(ws, p.sku, input.audience, { quantity: p.quantity ?? undefined });
        const ent = 'entity' in priceRes && priceRes.entity ? priceRes.entity : null;
        const entKind = ent && 'entityKind' in ent ? ent.entityKind : 'product_variant';
        resolvedLines.push({
          requirementText: `${p.sku}${p.quantity ? ` — Qty: ${p.quantity}` : ''}`,
          entityId: ent?.entityId ?? null,
          itemCode: ent?.code ?? p.sku,
          itemTitle: ent?.title ?? null,
          itemKind: entKind === 'service_offering' ? 'service_offering' : 'product_variant',
          requestedQuantity: p.quantity,
          quotedQuantity: p.quantity,
          unit: p.unit,
          location: 'default',
          discountPct: 0,
          excluded: false,
          excludedAcknowledged: false,
        });
      }
      const review = await this.quotations.createReview(ws, actor.userId, input.audience, {
        threadId,
        audience: input.audience,
        lines: resolvedLines,
      });
      const workflow = await this.computeContractForReview(ws, threadId, review.id, input.audience, actor.capabilities);
      return {
        idempotentReplay: false,
        receipt: { summary: `Restored all ${resolvedLines.length} lines into quote review.` },
        review,
        workflow,
      };
    }

    // 3) Load target proposed action (preserving originating turn_id and case_id!)
    const actionRow = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        turn_id: string | null;
        case_id?: string | null;
        review_id: string | null;
        workflow_id: string;
        action_kind: WorkflowActionKind;
        state: string;
        revision: number;
        dependency_version: string;
        payload_json: Record<string, unknown>;
        expires_at?: string | null;
        created_at?: string | null;
      }>(
        tx,
        sql`SELECT id, turn_id, case_id, review_id, workflow_id, action_kind, state, revision, dependency_version, payload_json, expires_at, created_at
            FROM conversation_workflow_actions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId} AND id = ${actionId}`,
      ),
    );
    if (!actionRow) {
      throw apiError(HttpStatus.NOT_FOUND, 'workflow_action_not_found', 'Workflow action not found.');
    }
    if (actionRow.state !== 'proposed') {
      throw apiError(
        HttpStatus.CONFLICT,
        'workflow_action_already_settled',
        `This workflow action has already been ${actionRow.state}. Refresh to see the current step.`,
      );
    }
    const nowUtc = new Date();
    if (
      (actionRow.expires_at && Date.parse(actionRow.expires_at) <= nowUtc.getTime()) ||
      (actionRow.created_at && !isWithinRolling24Hours(actionRow.created_at, nowUtc, actionRow.expires_at))
    ) {
      throw apiError(
        HttpStatus.GONE,
        'workflow_action_expired',
        'This working prompt has expired after 24 hours. Start a fresh request to continue.',
      );
    }
    if (actionRow.revision !== input.expectedRevision) {
      throw apiError(
        HttpStatus.CONFLICT,
        'workflow_revision_conflict',
        `Workflow revision changed (current ${actionRow.revision}, expected ${input.expectedRevision}).`,
      );
    }

    const reviewId = actionRow.review_id;
    let receiptSummary = '';
    const skippedKindsForDep = new Set<string>();

    if (input.decision === 'skip') {
      // Skip is a workflow decision available WITHOUT stock.verify and preserves prior stock & timestamps!
      const depPrefix = actionRow.dependency_version.split(':')[0];
      skippedKindsForDep.add(`${actionRow.action_kind}:${depPrefix}`);
      receiptSummary = `Skipped ${actionRow.action_kind.replace(/_/g, ' ')} step (previous observations preserved).`;
    } else if (input.decision === 'submit_quantities') {
      if (!reviewId || !input.lineQuantities?.length) {
        throw apiError(HttpStatus.BAD_REQUEST, 'missing_line_quantities', 'Provide at least one line quantity update.');
      }
      const allowedLineIds = Array.isArray(actionRow.payload_json?.lineIds)
        ? new Set((actionRow.payload_json.lineIds as unknown[]).filter((x): x is string => typeof x === 'string'))
        : null;
      if (allowedLineIds && allowedLineIds.size > 0) {
        const foreign = input.lineQuantities.find((l) => !allowedLineIds.has(l.lineId));
        if (foreign) {
          throw apiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'workflow_line_out_of_scope',
            'One or more submitted line IDs do not belong to the active quantity prompt.',
          );
        }
      }
      await this.quotations.patchReview(ws, actor.userId, input.audience, reviewId, {
        expectedRevision: actionRow.revision,
        audience: input.audience,
        lineUpdates: input.lineQuantities.map((l) => ({
          lineId: l.lineId,
          quotedQuantity: l.quotedQuantity,
          unit: l.unit,
          excluded: l.excluded,
          excludedAcknowledged: Boolean(l.excluded),
        })),
      });
      receiptSummary = `Saved quantities for ${input.lineQuantities.length} line(s).`;
    } else if (input.decision === 'verify_stock') {
      if (!actor.capabilities.includes('stock.verify')) {
        throw apiError(HttpStatus.FORBIDDEN, 'stock_verify_denied', 'Your role does not permit updating inventory counts.');
      }
      if (!input.stockUpdates?.length) {
        throw apiError(HttpStatus.BAD_REQUEST, 'empty_stock_updates', 'Provide at least one explicit stock count or choose Skip.');
      }
      await this.pricing.recordStockDecisionsBatch(
        ws,
        actor.userId,
        input.stockUpdates.map((u, idx) => ({
          entityId: u.entityId,
          action: 'continue' as const,
          quantity: u.quantity,
          location: u.location,
          basis: u.basis,
          unit: u.unit,
          expectedRevision: u.expectedRevision,
          idempotencyKey: `${input.idempotencyKey}_${idx}`,
          threadId,
        })),
      );
      if (reviewId) {
        // Re-evaluate review against fresh stock without losing line edits
        await this.quotations.patchReview(ws, actor.userId, input.audience, reviewId, {
          expectedRevision: actionRow.revision,
          audience: input.audience,
        });
      }
      receiptSummary = `Verified available stock for ${input.stockUpdates.length} item(s).`;
    } else if (input.decision === 'resolve_shortfall') {
      if (!reviewId || !input.shortfallChoices?.length) {
        throw apiError(HttpStatus.BAD_REQUEST, 'missing_shortfall_choices', 'Select a shortfall resolution choice.');
      }
      await this.quotations.patchReview(ws, actor.userId, input.audience, reviewId, {
        expectedRevision: actionRow.revision,
        audience: input.audience,
        lineUpdates: input.shortfallChoices.map((c) => ({
          lineId: c.lineId,
          shortfallResolution: c.choice,
          quotedQuantity: c.choice === 'partial' && c.quotedQuantity ? c.quotedQuantity : undefined,
          location: c.choice === 'other_location' && c.location ? c.location : undefined,
          overrideReason: c.note ?? `Shortfall decision: ${c.choice}`,
        })),
      });
      receiptSummary = `Recorded shortfall resolution for ${input.shortfallChoices.length} line(s).`;
    } else if (input.decision === 'update_quote_details') {
      if (!reviewId || !input.quoteDetails) {
        throw apiError(HttpStatus.BAD_REQUEST, 'missing_quote_details', 'Provide quote detail fields to save.');
      }
      const d = input.quoteDetails;
      const sparseBuyerDetails: Record<string, string | null> = {};
      if (d.contactName !== undefined) sparseBuyerDetails.contactName = d.contactName;
      if (d.email !== undefined) sparseBuyerDetails.email = d.email;
      if (d.phone !== undefined) sparseBuyerDetails.phone = d.phone;
      if (d.address !== undefined) sparseBuyerDetails.address = d.address;
      if (d.taxId !== undefined) sparseBuyerDetails.taxId = d.taxId;
      const sparseTerms: Record<string, string | number> = {};
      if (d.validityDays !== undefined) sparseTerms.validityDays = d.validityDays;
      if (d.paymentTerms !== undefined) sparseTerms.paymentTerms = d.paymentTerms;
      if (d.deliveryTerms !== undefined) sparseTerms.deliveryTerms = d.deliveryTerms;
      await this.quotations.patchReview(ws, actor.userId, input.audience, reviewId, {
        expectedRevision: actionRow.revision,
        audience: input.audience,
        ...(d.buyerName !== undefined ? { buyerName: d.buyerName } : {}),
        ...(Object.keys(sparseBuyerDetails).length > 0 ? { buyerDetails: sparseBuyerDetails } : {}),
        ...(Object.keys(sparseTerms).length > 0 ? { terms: sparseTerms } : {}),
        ...(d.sellerLogoSkipped !== undefined ? { sellerLogoSkipped: d.sellerLogoSkipped } : {}),
      });
      // Never embed raw phone numbers into receipts or audit metadata
      receiptSummary = 'Saved client details.';
    }

    const receipt = {
      summary: receiptSummary,
      decision: input.decision,
      settledBy: actor.userId,
      settledAt: new Date().toISOString(),
    };

    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_workflow_actions
          SET state = ${input.decision === 'skip' ? 'skipped' : 'committed'},
              receipt_json = ${jsonb(receipt)},
              idempotency_key = ${input.idempotencyKey},
              actor_user_id = ${actor.userId},
              settled_at = now(),
              updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${actionRow.id}`);
        await audit(tx, {
          workspaceId: ws,
          userId: actor.userId,
          action: `conversation.workflow.${input.decision}`,
          targetType: 'conversation_workflow_action',
          targetId: actionRow.id,
          metadata: { threadId, reviewId, summary: receiptSummary },
        });
      },
      { userId: actor.userId },
    );

    // Load all skipped actions for this workflow so previously skipped steps do not loop back
    const priorSkipped = await this.database.withTenant(ws, (tx) =>
      q<{ action_kind: string; dependency_version: string }>(
        tx,
        sql`SELECT action_kind, dependency_version
            FROM conversation_workflow_actions
            WHERE workspace_id = ${ws} AND thread_id = ${threadId} AND workflow_id = ${actionRow.workflow_id} AND state = 'skipped'`,
      ),
    );
    for (const s of priorSkipped) {
      skippedKindsForDep.add(`${s.action_kind}:${s.dependency_version.split(':')[0]}`);
    }

    const nextWorkflow = reviewId
      ? await this.computeContractForReview(ws, threadId, reviewId, input.audience, actor.capabilities, {
          workflowId: actionRow.workflow_id,
          caseId: actionRow.case_id ?? null,
          turnId: actionRow.turn_id ?? null,
          skippedKindsForDep,
        })
      : null;

    return {
      idempotentReplay: false,
      receipt,
      workflow: nextWorkflow,
    };
  }

  /** Generates a concise contextual explanation for meta-questions like "which stock quantity you want?". */
  explainActiveWorkflowField(
    activeAction: WorkflowNextAction | null,
    language: 'en' | 'hi' | 'hinglish',
  ): string {
    if (!activeAction) {
      if (language === 'hi') {
        return 'ब्राउज़ करने के लिए आपको स्टॉक मात्रा दर्ज करने की आवश्यकता नहीं है। कोटेशन बनाने के लिए बस मॉडल और वांछित मात्रा बताएं।';
      }
      if (language === 'hinglish') {
        return 'Browse karne ke liye aapko stock quantity dalne ki zaroorat nahi hai. Quote banane ke liye bas product model aur kitni quantity chahiye woh bataiye.';
      }
      return "You don't need to enter stock to browse. For a quote, I need the model and how many you want.";
    }

    if (activeAction.kind === 'select_items') {
      const itemCount = Array.isArray(activeAction.payload?.items) ? activeAction.payload.items.length : 0;
      return itemCount > 0
        ? `I’m waiting for which of the ${itemCount} listed option(s) to include and the quantity for each — you can reply in chat (for example, "all ${itemCount}, 10 each") or select them below.`
        : 'Select which model(s) and quantities you want to include in this quotation, or reply with them in chat.';
    }
    if (activeAction.kind === 'enter_quantities') {
      return 'Please enter the customer order quantity (and unit if prompted) for each selected line so I can compute accurate totals and prepare your quote review.';
    }
    if (activeAction.kind === 'provide_quote_details') {
      const missing = Array.isArray(activeAction.payload?.missingFields) ? (activeAction.payload.missingFields as string[]) : [];
      const fieldsLabel = missing.length > 0 ? missing.map((f) => (f === 'buyerName' ? 'client name' : f)).join(' and ') : 'client details';
      return `Your line quantities are already saved. I only need the missing ${fieldsLabel} before preparing the final quotation PDF.`;
    }
    if (activeAction.kind === 'verify_stock') {
      return 'We are confirming how many sellable units are currently available in inventory for the items in your quote review. You can enter the verified count or click "Skip for now" to proceed conditionally.';
    }
    if (activeAction.kind === 'resolve_shortfall') {
      return 'One or more requested quantities exceed verified available stock. Choose whether to quote the available partial quantity, check another warehouse, pick an alternative, or defer.';
    }
    if (activeAction.kind === 'review_quote') {
      return 'Your quote review and quantities are already saved. Inspect the lines and totals below, then select "Generate Quotation PDF" when ready.';
    }
    return 'Tell me which product or service and how many units you want to quote, and I’ll prepare the quotation right away.';
  }

  /** Builds a full-UUID workflow ID helper (never keyed on 8-char prefixes). */
  newWorkflowId(): string {
    return `wf_${randomUUID()}`;
  }
}
