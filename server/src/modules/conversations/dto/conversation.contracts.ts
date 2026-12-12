/**
 * Validated server contracts for durable workspace conversations, retrieval
 * orchestration, claim verification, thread memory, and channel adapters.
 */
import { z } from 'zod';
import type { MeasureOperator } from '../../knowledge/domain/measure-registry.js';
import type { Projection, RetrievalRouteName } from '../../knowledge/services/knowledge-retrieval.service.js';

export type Audience = Projection; // 'buyer' | 'internal'
export type ConversationChannel = 'workspace_chat' | 'whatsapp' | 'email';
export type AnswerLanguage = 'en' | 'hi' | 'hinglish';

export type RequirementIntent =
  | 'acknowledgment'
  | 'price_lookup'
  | 'availability_check'
  | 'variant_count_or_list'
  | 'service_rate_range'
  | 'measure_filter'
  | 'capability_discovery'
  | 'policy_or_sla'
  | 'support_troubleshooting'
  | 'company_info'
  | 'offer_eligibility'
  | 'rfq_attachment'
  | 'general_lookup';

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
  buyerScope?: string | null;
  quantity?: string | null;
  ambiguousReference?: string | null;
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
  answerText: string;
  answerLanguage: AnswerLanguage;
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
}

export interface DisplayedItemMemory {
  ordinal: number;
  entityId: string;
  code: string;
  title: string;
  priceAmount?: string | null;
  currency?: string | null;
  basis?: string | null;
  sourceVersionId?: string | null;
  turnId: string;
}

export interface ThreadMemoryState {
  displayedLists?: Array<{
    turnId: string;
    label: string;
    items: DisplayedItemMemory[];
  }>;
  selectedEntityId?: string | null;
  selectedCode?: string | null;
  selectedTitle?: string | null;
  activeConstraints?: {
    quantity?: string | null;
    priceCeiling?: string | null;
    currency?: string | null;
    exclusions?: string[];
    predicates?: HardPredicate[];
    language?: AnswerLanguage;
  };
}

export const turnInputSchema = z.object({
  requestId: z.string().trim().min(6).max(120),
  threadId: z.string().uuid().optional(),
  parentTurnId: z.string().uuid().nullable().optional(),
  message: z.string().trim().min(1).max(8000),
  attachmentIds: z.array(z.string().uuid()).max(10).default([]),
  requestedAudience: z.enum(['buyer', 'internal']).default('buyer'),
});

export type TurnInput = z.infer<typeof turnInputSchema>;
