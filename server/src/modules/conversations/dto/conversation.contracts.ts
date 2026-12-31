/**
 * Validated server contracts for durable workspace conversations, retrieval
 * orchestration, claim verification, thread memory, and channel adapters.
 */
import { z } from 'zod';
import type { MeasureOperator } from '../../knowledge/domain/measure-registry.js';
import type { Projection, RetrievalRouteName } from '../../knowledge/services/knowledge-retrieval.service.js';
import type { ActiveScheduleContext, SchedulePlan } from '../../schedules/domain/schedule-planner.js';
import type { ScheduleProposalCandidate, ScheduleSourceRef } from '../../schedules/dto/schedule.contracts.js';

export type Audience = Projection; // 'buyer' | 'internal'
export type ConversationChannel = 'workspace_chat' | 'whatsapp' | 'email';
export type AnswerLanguage = 'en' | 'hi' | 'hinglish';

export interface ConversationActorScope {
  userId: string;
  canViewAll: boolean;
}

export type RequirementIntent =
  | 'greeting'
  | 'acknowledgment'
  | 'platform_help'
  | 'workflow_clarify'
  | 'workflow_defer'
  | 'workflow_objection'
  | 'compose_email'
  | 'edit_draft'
  | 'compare_options'
  | 'quote_workflow'
  | 'quote_document_action'
  | 'extreme_price_lookup'
  | 'category_followup'
  | 'price_lookup'
  | 'availability_check'
  | 'variant_count_or_list'
  | 'service_rate_range'
  | 'service_estimate'
  | 'inclusion_check'
  | 'pagination_next'
  | 'rejection_followup'
  | 'measure_filter'
  | 'capability_discovery'
  | 'policy_or_sla'
  | 'support_troubleshooting'
  | 'company_info'
  | 'offer_eligibility'
  | 'attachment_summary'
  | 'rfq_attachment'
  | 'schedule_create'
  | 'schedule_read'
  | 'schedule_update'
  | 'schedule_cancel'
  | 'schedule_complete'
  | 'schedule_snooze'
  | 'schedule_accept_proposal'
  | 'schedule_dismiss_proposal'
  | 'schedule_document_extract'
  | 'general_lookup';

export type TurnTask =
  | 'greeting'
  | 'platform_help'
  | 'company_info'
  | 'support_qa'
  | 'compose_email'
  | 'edit_draft'
  | 'compare_options'
  | 'catalog_browse'
  | 'exact_lookup'
  | 'start_or_resume_quote'
  | 'quote_document_action'
  | 'attachment_summary'
  | 'attachment_rfq'
  | 'schedule_action'
  | 'schedule_read'
  | 'schedule_mixed'
  | 'pagination'
  | 'clarification'
  | 'acknowledgment';

export type PresentationFormatPreference =
  | 'auto'
  | 'paragraph'
  | 'bullet_list'
  | 'ordered_steps'
  | 'table'
  | 'email_draft'
  | 'single_sentence';

export interface ResponseFormatSpec {
  format: PresentationFormatPreference;
  forbidTables: boolean;
  namesOnly: boolean;
  onlyFields?: string[];
  maxLines?: number | null;
  targetItemCount?: number | null;
  tone?: string | null;
  recipientName?: string | null;
  editOperations?: Array<'shorter' | 'warmer' | 'formal' | 'translate' | 'remove_table' | 'add_table' | 'no_prices' | 'add_prices'>;
  includeTableInEmail?: boolean;
  explicitNegatedQuote?: boolean;
  explicitNegatedEmail?: boolean;
}

export type PresentationCatalogMode = 'none' | 'read_only' | 'select_for_quote';

export interface PresentationTableData {
  caption?: string | null;
  headers: string[];
  rows: string[][];
  entityIds?: Array<string | null>;
  evidenceIds?: Array<string | null>;
}

export type PresentationBlock =
  | {
      type: 'paragraph';
      markdown: string;
    }
  | {
      type: 'bullet_list';
      title?: string | null;
      items: string[];
    }
  | {
      type: 'ordered_steps';
      title?: string | null;
      steps: string[];
    }
  | {
      type: 'comparison_table';
      title?: string | null;
      headers: string[];
      rows: string[][];
      entityIds?: Array<string | null>;
      evidenceIds?: Array<string | null>;
    }
  | {
      type: 'email_draft';
      recipient: string | null;
      subject: string;
      toneLabel?: string | null;
      language: AnswerLanguage;
      greeting: string;
      paragraphs: string[];
      inlineTable?: PresentationTableData | null;
      closing: string;
      signOff: string;
      copyText: string;
      referencedEntityIds?: string[];
    }
  | {
      type: 'clarification';
      question: string;
      options?: string[];
    }
  | {
      type: 'catalog_reference';
      title?: string | null;
      mode: PresentationCatalogMode;
      entityIds: string[];
    }
  | {
      type: 'schedule_receipt';
      action: 'created' | 'updated' | 'rescheduled' | 'cancelled' | 'completed' | 'snoozed';
      entryId: string;
      occurrenceKey: string;
      version: number;
      title: string;
      eventKind: string;
      categoryKey: string;
      platformKey: string;
      localStartDate: string;
      localStartTime: string | null;
      durationMinutes: number | null;
      timezone: string;
      readableTime: string;
      reminderText: string | null;
      omittedPastDefaultReminder?: boolean;
      meetingLink?: string | null;
      sourceLocator?: string | null;
      canUndo: boolean;
    }
  | {
      type: 'schedule_proposal';
      proposalId: string;
      revision: number;
      state: 'awaiting_details' | 'pending_consent' | 'accepted' | 'dismissed' | 'expired';
      reasonSummary: string;
      candidate: ScheduleProposalCandidate;
      missingFields: string[];
      sourceRef?: ScheduleSourceRef | null;
      readableTime: string | null;
    }
  | {
      type: 'schedule_agenda';
      title: string;
      dateLabel: string;
      timezone: string;
      items: Array<{
        entryId: string;
        occurrenceKey: string;
        title: string;
        eventKind: string;
        categoryKey: string;
        platformKey: string;
        localStartDate: string;
        localStartTime: string | null;
        readableTime: string;
        reminderEnabled: boolean;
        status: string;
      }>;
    }
  | {
      type: 'schedule_clarification';
      proposalId?: string | null;
      question: string;
      preservedDate?: string | null;
      preservedTitle?: string | null;
      missingFields: string[];
      options?: string[];
    }
  | {
      type: 'schedule_conflict';
      message: string;
      candidate: ScheduleProposalCandidate;
      conflicts: Array<{ startAt: string; endAt: string; title: string | null; isPrivate: boolean }>;
      freeSlots: Array<{ startTime: string; endTime: string; startAt: string; endAt: string }>;
    };

export interface TurnPresentation {
  version: 1;
  task: TurnTask;
  language: AnswerLanguage;
  catalogMode: PresentationCatalogMode;
  blocks: PresentationBlock[];
}

export interface WorkspaceHelpReadiness {
  workspaceId: string;
  companyName: string;
  businessType: 'product' | 'service' | 'hybrid' | null;
  companyInfoReady: boolean;
  catalogReady: boolean;
  policiesReady: boolean;
  taxConfigured: boolean;
  canReadKnowledge: boolean;
  canReviewQuotes: boolean;
  canApproveQuotes: boolean;
  emailDeliveryConnected: boolean;
  schedulesBackendActive: boolean;
  canManageSchedules?: boolean;
  inAppRemindersActive?: boolean;
  externalCalendarSyncConnected?: boolean;
}

export type WorkflowActionKind =
  | 'select_items'
  | 'enter_quantities'
  | 'verify_stock'
  | 'resolve_shortfall'
  | 'provide_quote_details'
  | 'upload_logo'
  | 'review_quote'
  | 'download_draft_pdf'
  | 'recover_legacy_selection';

export interface WorkflowNextAction {
  id: string;
  kind: WorkflowActionKind;
  reason: string;
  lineIds: string[];
  allowedChoices: string[];
  canSkip: boolean;
  dependencyVersion: string;
  payload: Record<string, unknown>;
}

export interface WorkflowInteractionContract {
  workflowId: string;
  caseId?: string | null;
  ownerTurnId?: string | null;
  reviewId: string | null;
  draftId?: string | null;
  revision: number;
  state: 'idle' | 'needs_selection' | 'needs_quantities' | 'needs_decision' | 'review_ready' | 'draft_ready' | 'completed';
  actionState: 'proposed' | 'committed' | 'skipped' | 'superseded';
  nextAction: WorkflowNextAction | null;
  receipt?: Record<string, unknown> | null;
}

export interface TurnOwnedArtifactView {
  id: string;
  ownerTurnId: string;
  caseId: string | null;
  reviewId: string;
  draftVersionId: string;
  draftCode: string;
  versionNumber: number;
  fileName: string;
  buyerName: string | null;
  approvalStatus: string;
  pdfStatus: 'queued' | 'rendering' | 'ready' | 'failed';
  pdfPageCount: number | null;
  pdfSizeBytes: number | null;
  pdfError: string | null;
  generationSource: 'manual_confirm' | 'chat_requested_draft' | 'rfq_requested_draft' | 'legacy_backfill';
  totals?: {
    currency?: string | null;
    subtotal?: string | null;
    grandTotal?: string | null;
    taxConfirmed?: boolean;
  } | null;
  createdAt: string;
}

export interface QuoteGapRow {
  lineId: string;
  ordinal: number;
  displayName: string;
  itemCode: string | null;
  unit: string | null;
  reason: string;
}

export interface QuoteGapModel {
  missingBuyerFields: Array<'buyerName' | 'phone'>;
  missingQuantityRows: QuoteGapRow[];
  unitConflicts: QuoteGapRow[];
  unresolvedMatches: QuoteGapRow[];
  commercialBlockers: Array<{ lineId?: string | null; ordinal?: number | null; code: string; message: string }>;
  warnings: Array<{ lineId?: string | null; ordinal?: number | null; code: string; message: string }>;
  requiredDecisions: Array<{ lineId?: string | null; ordinal?: number | null; code: string; severity: 'blocking' | 'warning'; message: string }>;
  canGenerate: boolean;
  revision: number;
}

export interface AggregateProofReceipt {
  kind: 'min_price' | 'max_price' | 'count';
  scopeLabel: string;
  categoryFilter: string | null;
  roleFilter: string | null;
  verifiedCount: number;
  missingPriceCount: number;
  conflictingCount: number;
  unclassifiedCount: number;
  excludedSparesCount: number;
  completeCoverage: boolean;
  winnerEntityId: string | null;
  winnerCode: string | null;
  winnerPriceAmount: string | null;
  currency: string | null;
  asOf: string;
}

export interface BrowseCatalogItemView {
  entityId: string;
  code: string;
  title: string;
  entityKind: string;
  unitPriceDisplay: string | null;
  unitPriceNumeric: number | null;
  currency: string | null;
  unit: string | null;
  basis: string | null;
  evidenceId: string | null;
  verdict: 'supported' | 'conditional';
}

export type QueryMode = 'no_retrieval' | 'exact' | 'exhaustive' | 'discovery' | 'rfq_batch';

export interface TextSpan {
  start: number;
  end: number;
  text: string;
}

export interface HardPredicate {
  kind: 'price_ceiling' | 'price_range' | 'measure' | 'quantity' | 'basis' | 'location' | 'attribute' | 'capability';
  field: string;
  operator: MeasureOperator | 'in' | 'contains';
  value: string;
  maxValue?: string | null;
  unit?: string | null;
  currency?: string | null;
  requiresContinuous?: boolean;
  orGroup?: string | null;
  explicit: boolean;
}

export interface WholeMessageCommercialFacts {
  buyerName?: string | null;
  buyerContactName?: string | null;
  buyerPhone?: string | null;
  buyerEmail?: string | null;
  buyerAddress?: string | null;
  buyerCity?: string | null;
  buyerState?: string | null;
  buyerStateCode?: string | null;
  buyerPostalCode?: string | null;
  buyerCountry?: string | null;
  buyerShipToAddress?: string | null;
  buyerShipToName?: string | null;
  buyerShipToContactName?: string | null;
  buyerShipToPhone?: string | null;
  buyerShipToTaxId?: string | null;
  buyerShipToCity?: string | null;
  buyerShipToState?: string | null;
  buyerShipToStateCode?: string | null;
  buyerShipToPostalCode?: string | null;
  buyerShipToCountry?: string | null;
  buyerTaxId?: string | null;
  buyerTaxIdPlaceholder?: string | null;
  buyerAmbiguousNote?: string | null;
  freightMode?: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved' | null;
  freightAmount?: string | null;
  freightCurrency?: string | null;
  additionalCharges?: Array<{
    id: string;
    category: 'shipping' | 'freight' | 'packaging' | 'handling' | 'installation' | 'custom';
    label: string;
    amount: string;
    currency?: string | null;
    taxable?: boolean;
    taxRatePct?: number | null;
  }>;
  discountPct?: number | null;
  orderDiscount?: { mode: 'none' | 'percent' | 'fixed'; value: string; label?: string | null } | null;
  paymentTerms?: string | null;
  deliveryTerms?: string | null;
}

export interface QuoteDocumentActionRef {
  action:
    | 'show'
    | 'open'
    | 'download_latest'
    | 'download_previous_approved'
    | 'compare_previous'
    | 'approve'
    | 'issue'
    | 'revise';
  quoteCode?: string | null;
  versionNumber?: number | null;
}

export interface ListSelectionCommand {
  scope: 'all_listed' | 'selected_only' | 'first_n';
  assertedCount?: number | null;
  excludedOrdinals?: number[];
  defaultQuantity?: string | null;
  unit?: string | null;
  isSharedTotal?: boolean;
  ordinalOverrides?: Array<{ ordinal: number; quantity: string; unit?: string | null }>;
  /** True when user explicitly asked to apply against an earlier review rather than a pending list */
  targetEarlierReview?: boolean;
}

export interface QuoteEditCommandIntent {
  kind:
    | 'update_quantity'
    | 'apply_list_selection'
    | 'reconcile_quantity_complaint'
    | 'apply_discount'
    | 'replace_item'
    | 'remove_item'
    | 'update_payment_terms'
    | 'update_freight'
    | 'update_buyer_details'
    | 'finalize_active_quote'
    | 'drop_unresolved_and_finalize';
  focusedLine?: boolean;
  allPendingQty?: boolean;
  /** Distinguishes "Set the rest to 10" (`missing_only`) vs "change every line to 10" (`all_included`). */
  bulkQtyScope?: 'missing_only' | 'all_included';
  targetReviewScope?: 'active' | 'earlier';
  listSelection?: ListSelectionCommand | null;
  targetOrdinal?: number | null;
  targetCode?: string | null;
  replacementCode?: string | null;
  newQuantity?: string | null;
  unit?: string | null;
  ordinalUpdates?: Array<{ ordinal: number; quantity: string; unit?: string | null }> | null;
  missingRelativeUpdates?: {
    firstN?: { count: number; quantity: string; unit?: string | null } | null;
    lastN?: { count: number; quantity: string; unit?: string | null } | null;
  } | null;
  discountPct?: number | null;
  paymentTerms?: string | null;
  freightMode?: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved' | null;
  freightAmount?: string | null;
  freightCurrency?: string | null;
  buyerName?: string | null;
  buyerContactName?: string | null;
  buyerPhone?: string | null;
  buyerEmail?: string | null;
  buyerAddress?: string | null;
  buyerShipToAddress?: string | null;
  buyerShipToName?: string | null;
  buyerTaxId?: string | null;
}

export interface Requirement {
  id: string;
  originalSpans: TextSpan[];
  rawText: string;
  intent: RequirementIntent;
  queryMode: QueryMode;
  requestedFields: string[];
  entityRefs: Array<{
    raw: string;
    kind: 'sku_or_code' | 'entity_id' | 'family' | 'name' | 'ordinal_ref' | 'document_ref';
    resolvedEntityId?: string | null;
  }>;
  hardPredicates: HardPredicate[];
  preferences: Array<{ kind: string; value: string }>;
  alternatives: Array<{ label: string; predicates: HardPredicate[] }>;
  exclusions: string[];
  dependencies: string[];
  categoryHint?: string | null;
  normalizedQuery?: string | null;
  /** Optional workspace-grounded alternate search queries from the knowledge-aware planner. */
  catalogSearchQueries?: string[];
  /** True when the user described a problem/use-case/function without naming the exact product/service. */
  isIndirectNeed?: boolean;
  /** HyDE (Hypothetical Document Embedding): 1-sentence catalog-style spec generated by AI #1 for zero-overlap pgvector retrieval. */
  hypotheticalCatalogText?: string | null;
  /** Confidence that the workspace's isolated taxonomy contains an offering solving this need. */
  taxonomyMatchConfidence?: 'high' | 'medium' | 'low' | 'none' | null;
  buyerScope?: string | null;
  quantity?: string | null;
  unit?: string | null;
  discountPct?: number | null;
  discountAmount?: string | null;
  unitPriceOverride?: string | null;
  taxRatePct?: number | null;
  hsnSacCode?: string | null;
  shippingCharges?: string | null;
  buyerName?: string | null;
  buyerContactName?: string | null;
  buyerPhone?: string | null;
  buyerEmail?: string | null;
  buyerAddress?: string | null;
  buyerShipToAddress?: string | null;
  buyerShipToName?: string | null;
  buyerTaxId?: string | null;
  buyerTaxIdPlaceholder?: string | null;
  commercialFacts?: WholeMessageCommercialFacts | null;
  combinedTotalAllocation?: { total: string; unit: string | null; skus: string[] } | null;
  quantityDistribution?: 'single_model' | 'each_selected' | null;
  requestedCount?: number | null;
  quoteDocumentRef?: QuoteDocumentActionRef | null;
  quoteEditCommand?: QuoteEditCommandIntent | null;
  extremeDirection?: 'min' | 'max' | null;
  ambiguousReference?: string | null;
  structuredSelection?: boolean;
  ordinalEdit?: { ordinal: number; newQuantity: string; unit?: string | null } | null;
  schedulePlan?: SchedulePlan | null;
}

export interface TrustedScope {
  workspaceId: string;
  actorId: string | null;
  effectiveAudience: Audience;
  capabilities: string[];
  currentTime: string;
  channel: ConversationChannel;
}

export interface BranchOutcome {
  requirementId: string;
  route: RetrievalRouteName | 'rfq_batch' | 'no_retrieval';
  status: 'ok' | 'empty' | 'degraded' | 'error' | 'skipped';
  candidates: number;
  coverage: 'complete' | 'partial' | 'none';
  duration: number;
  safeError: string | null;
}

export interface EvidenceRef {
  sourceId: string | null;
  sourceVersionId: string | null;
  entityId: string | null;
  factId: string | null;
  evidenceId: string;
  locator: string | null;
  observedAt: string | null;
  visibility: string;
}

export type ClaimVerdict = 'supported' | 'conditional' | 'contradicted' | 'unknown' | 'conflicting' | 'stale';

export interface Claim {
  requirementId: string;
  subjectId: string | null;
  subjectCode: string | null;
  subjectTitle: string | null;
  entityKind?: string | null;
  field: string;
  typedValue: string;
  unit: string | null;
  currency?: string | null;
  basis?: string | null;
  verdict: ClaimVerdict;
  reason?: string | null;
  evidenceRefs: EvidenceRef[];
}

export type GapKind =
  | 'identity_found_fact_missing'
  | 'ambiguous_identity'
  | 'scoped_exact_absence'
  | 'no_verified_fit'
  | 'incomplete_search'
  | 'stale_data'
  | 'conflicting_evidence'
  | 'missing_application_knowledge'
  | 'on_hand_stock_only'
  | 'ambiguous_reference'
  | 'compatibility_unverified'
  | 'branch_error';

export interface TurnGap {
  requirementId: string;
  kind: GapKind;
  message: string;
  retryable: boolean;
  candidates?: Array<{ entityId: string; code: string; title: string }>;
}

export interface SuggestedAction {
  kind: 'clarify' | 'review_conflict' | 'open_rfq_ledger' | 'export_rfq_csv' | 'create_quote_draft' | 'retry_requirement';
  label: string;
  targetId?: string | null;
  requiresApproval?: boolean;
}

export interface TurnResult {
  revision: number;
  status: 'completed' | 'partial' | 'failed' | 'cancelled';
  task?: TurnTask;
  answerText: string;
  answerLanguage: AnswerLanguage;
  presentation?: TurnPresentation;
  requirements: Requirement[];
  branchOutcomes: BranchOutcome[];
  supportedClaims: Claim[];
  conditionalClaims: Claim[];
  gaps: TurnGap[];
  clarification: string | null;
  actions: SuggestedAction[];
  coverage: {
    totalRequirements: number;
    verifiedRequirements: number;
    partialRequirements: number;
    failedRequirements: number;
    degraded: boolean;
  };
  displayedEntityIds: string[];
  rfqJobId: string | null;
  sourceVersions: string[];
  resultSession?: {
    sessionId: string;
    pageNumber: number;
    totalEligible: number;
    shownCount: number;
    remainingCount: number;
    exhausted: boolean;
    nextCursor: string | null;
    revision: number;
  } | null;
  workflow?: WorkflowInteractionContract | null;
  artifacts?: TurnOwnedArtifactView[];
  browseItems?: BrowseCatalogItemView[];
  aggregateProofs?: AggregateProofReceipt[];
  policyVersion?: string;
}

export interface DisplayedItemMemory {
  ordinal: number;
  entityId: string;
  entityKind?: string;
  code: string;
  title: string;
  priceAmount?: string | null;
  currency?: string | null;
  basis?: string | null;
  sourceVersionId?: string | null;
  turnId: string;
  sourceAt?: string;
}

export interface ThreadArtifactMemory {
  kind: 'email_draft' | 'comparison' | 'summary' | 'explanation';
  revision: number;
  turnId: string;
  sourceAt?: string;
  title?: string | null;
  subject?: string | null;
  recipient?: string | null;
  tone?: string | null;
  language: AnswerLanguage;
  hasTable?: boolean;
  content: string;
  emailDraft?: {
    recipient: string | null;
    subject: string;
    toneLabel?: string | null;
    greeting: string;
    paragraphs: string[];
    inlineTable?: PresentationTableData | null;
    closing: string;
    signOff: string;
    copyText: string;
  } | null;
  referencedEntities: Array<{
    entityId: string;
    entityKind: string;
    code: string;
    title: string;
    priceText?: string | null;
    unit?: string | null;
  }>;
}

export interface ActiveSelectionPointer {
  workflowId: string;
  caseId?: string | null;
  actionId: string;
  actionRevision: number;
  sourceTurnId: string;
  sourceAt?: string;
  expiresAt?: string;
  categoryLabel?: string | null;
  queryLabel?: string | null;
  resultSessionId?: string | null;
  pageNumber?: number;
  items: DisplayedItemMemory[];
  commercialFacts?: WholeMessageCommercialFacts | null;
  requestedQuantity?: string | null;
  requestedUnit?: string | null;
}

export interface ThreadCasePointer {
  caseId: string;
  workflowId: string;
  reviewId: string | null;
  rfqJobId?: string | null;
  draftCode?: string | null;
  buyerName?: string | null;
  buyerCity?: string | null;
  billingAddress?: string | null;
  deliveryAddress?: string | null;
  label: string;
  status: 'awaiting_input' | 'review_ready' | 'draft_created' | 'expired';
  openedAt: string;
  expiresAt: string;
  lastEditedLineId?: string | null;
  lastSummary?: string | null;
}

export interface ReviewUndoSnapshot {
  capturedAt: string;
  revision: number;
  buyerName: string | null;
  buyerDetails: Record<string, unknown> | null;
  lines: Array<{
    lineId: string;
    quotedQuantity: string | null;
    discountPct: number;
    excluded: boolean;
  }>;
}

export interface ThreadMemoryState {
  /** Durable multi-case ledger for this thread — each case carries its own immutable 24h UTC window. */
  cases?: ThreadCasePointer[];
  /** Currently focused foreground case ID (separated from background RFQ completion & per-case lifecycle). */
  focusedCaseId?: string | null;
  /** Per-review undo stack (most recent edit snapshot at tail) for deterministic conversational undo. */
  undoSnapshots?: Record<string, ReviewUndoSnapshot[]>;
  displayedLists?: Array<{
    turnId: string;
    label: string;
    categoryLabel?: string | null;
    sourceAt?: string;
    items: DisplayedItemMemory[];
  }>;
  /** Authoritative pointer to the currently pending option selection (takes precedence over older reviews for list-directed commands). */
  activeSelection?: ActiveSelectionPointer | null;
  /** Short validated lineage of recent option sets for recovery when a user refers back to an earlier listed set. */
  selectionHistory?: ActiveSelectionPointer[];
  /** Earlier review IDs created in this thread so Quote A remains accessible when Quote B begins. */
  priorReviewIds?: string[];
  /** Explicitly selected items (NEVER auto-populated merely from displaying a single browse result). */
  explicitSelectedItems?: Array<{
    entityId: string;
    entityKind?: string;
    code: string;
    title: string;
    quantity?: string | null;
    unit?: string | null;
    sourceAt?: string;
  }>;
  selectedEntityId?: string | null;
  selectedCode?: string | null;
  selectedTitle?: string | null;
  selectedEntitySourceAt?: string | null;
  activeCategoryLabel?: string | null;
  activeResultSessionId?: string | null;
  activeCaseId?: string | null;
  activeWorkflowId?: string | null;
  activeReviewId?: string | null;
  activeReviewSourceAt?: string | null;
  activeFocusLineId?: string | null;
  pendingQuoteStart?: boolean;
  pendingQuoteStartSourceAt?: string | null;
  pendingMissingCatalogItems?: Array<{
    title: string;
    quantity: string | null;
    unit: string | null;
    buyerName?: string | null;
    discountPct?: number | null;
    requestedAt: string;
  }> | null;
  pendingQuoteContext?: {
    rawMessage: string;
    normalizedQuery: string;
    quantity: string | null;
    unit: string | null;
    commercialFacts: WholeMessageCommercialFacts | null;
    hardPredicates: HardPredicate[];
    turnId?: string | null;
    sourceAt?: string;
  } | null;
  lastPendingActionId?: string | null;
  lastPendingActionKind?: WorkflowActionKind | null;
  lastTask?: TurnTask | null;
  lastTopic?: string | null;
  lastArtifact?: ThreadArtifactMemory | null;
  scheduleFocus?: ActiveScheduleContext | null;
  recentTurns?: Array<{
    turnId: string;
    task?: TurnTask;
    messageText: string;
    answerSummary: string;
    language: AnswerLanguage;
    sourceAt?: string;
  }>;
  activeConstraints?: {
    quantity?: string | null;
    priceCeiling?: string | null;
    currency?: string | null;
    exclusions?: string[];
    predicates?: HardPredicate[];
    language?: AnswerLanguage;
    format?: PresentationFormatPreference;
    forbidTables?: boolean;
    sourceAt?: string;
  };
}

export const turnInputSchema = z.object({
  requestId: z.string().trim().min(6).max(120),
  threadId: z.string().uuid().optional(),
  parentTurnId: z.string().uuid().nullable().optional(),
  message: z.string().trim().min(1).max(8000),
  attachmentIds: z.array(z.string().uuid()).max(10).default([]),
  requestedAudience: z.enum(['buyer', 'internal']).default('buyer'),
  async: z.boolean().optional(),
});

export type TurnInput = z.infer<typeof turnInputSchema>;
