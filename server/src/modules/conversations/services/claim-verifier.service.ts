/**
 * Per-requirement retrieval execution and strict business-claim verification.
 *
 * Guarantees:
 *  - Every Requirement gets its own isolated execution and result slot.
 *  - Hard predicates (AND groups, price ceilings, measures, exclusions, basis,
 *    validity, stock sellability) are verified deterministically against active
 *    workspace evidence.
 *  - Separates verified claims (`supported`), conditional claims (`conditional`),
 *    conflicts (`conflicting`), and explicit gaps (`TurnGap`).
 *  - Never upgrades physical-only stock (`on_hand_only`), upper-bound specs
 *    (`up_to`), typical specs (`typical`), or unapproved capabilities into
 *    verified guarantees.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { MeasurePredicate } from '../../knowledge/domain/measure-registry.js';
import type { BillingBasis, Currency } from '../../knowledge/domain/values.js';
import {
  type DiscoveryCandidate,
  KnowledgeRetrievalService,
  priceSubject,
} from '../../knowledge/services/knowledge-retrieval.service.js';
import type {
  BranchOutcome,
  Claim,
  DisplayedItemMemory,
  EvidenceRef,
  HardPredicate,
  Requirement,
  SuggestedAction,
  TrustedScope,
  TurnGap,
} from '../dto/conversation.contracts.js';

export interface RequirementExecutionResult {
  requirement: Requirement;
  status: 'verified' | 'partial' | 'unverified' | 'failed';
  branchOutcomes: BranchOutcome[];
  supportedClaims: Claim[];
  conditionalClaims: Claim[];
  gaps: TurnGap[];
  clarification: string | null;
  actions: SuggestedAction[];
  displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[];
  sourceVersions: string[];
  recoveryReason: string | null;
}

export type ProgressCallback = (label: string, payload?: Record<string, unknown>) => Promise<void>;

function evRef(
  evidenceId: string,
  meta?: Partial<Omit<EvidenceRef, 'evidenceId'>>,
): EvidenceRef {
  return {
    evidenceId,
    sourceId: meta?.sourceId ?? null,
    sourceVersionId: meta?.sourceVersionId ?? null,
    entityId: meta?.entityId ?? null,
    factId: meta?.factId ?? null,
    locator: meta?.locator ?? null,
    observedAt: meta?.observedAt ?? null,
    visibility: meta?.visibility ?? 'buyer_facing',
  };
}

function formatMoney(amount: string | null, currency: string | null, basis?: string | null): string {
  if (amount === null) return 'Unknown';
  const cur = currency === 'INR' ? '₹' : currency ? `${currency} ` : '';
  const suffix = basis ? ` (${basis.replace(/_/g, ' ')})` : '';
  return `${cur}${amount}${suffix}`;
}

@Injectable()
export class ClaimVerifierService {
  private readonly logger = new Logger(ClaimVerifierService.name);

  constructor(
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
  ) {}

  async executeRequirement(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
    options?: { disableSemantic?: boolean; disableCapability?: boolean },
  ): Promise<RequirementExecutionResult> {
    const started = Date.now();

    // Ambiguous follow-up reference (e.g. multiple prior lists) -> ask focused clarification
    if (req.ambiguousReference) {
      return {
        requirement: req,
        status: 'partial',
        branchOutcomes: [],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [
          {
            requirementId: req.id,
            kind: 'ambiguous_reference',
            message: req.ambiguousReference,
            retryable: false,
          },
        ],
        clarification: req.ambiguousReference,
        actions: [{ kind: 'clarify', label: 'Clarify reference' }],
        displayedItems: [],
        sourceVersions: [],
        recoveryReason: null,
      };
    }

    try {
      switch (req.intent) {
        case 'acknowledgment':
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

        case 'price_lookup':
          return await this.verifyPriceLookup(scope, req, onProgress);

        case 'availability_check':
          return await this.verifyAvailability(scope, req, onProgress);

        case 'variant_count_or_list':
          return await this.verifyVariants(scope, req, onProgress);

        case 'service_rate_range':
          return await this.verifyServiceRateRange(scope, req, onProgress);

        case 'measure_filter':
          return await this.verifyMeasureAndDiscovery(scope, req, onProgress, options);

        case 'policy_or_sla':
        case 'support_troubleshooting':
        case 'company_info':
        case 'offer_eligibility':
        case 'capability_discovery':
        case 'general_lookup':
        default:
          return await this.verifyDiscovery(scope, req, onProgress, options);
      }
    } catch (err) {
      this.logger.warn(
        { requirementId: req.id, intent: req.intent, err: err instanceof Error ? err.message : 'unknown' },
        'Requirement execution failed; preserving isolation',
      );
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
            duration: Date.now() - started,
            safeError: 'Lookup failed temporarily for this part of your request.',
          },
        ],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [
          {
            requirementId: req.id,
            kind: 'branch_error',
            message: `Could not complete lookup for "${req.rawText}". You can retry this item.`,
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
  }

  /* ------------------------------------------------ 1. Exact Price ---- */

  private async verifyPriceLookup(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Checking published prices', { requirementId: req.id });
    const started = Date.now();
    const ref = req.entityRefs.find((e) => e.kind !== 'document_ref');
    const queryText = ref?.raw ?? priceSubject(req.rawText) ?? req.rawText;

    // Follow-up on an already-resolved entity ID: recheck live entity + permissions + price
    let lookupQuery = queryText;
    if (ref?.resolvedEntityId) {
      const snap = await this.retrieval.getEntitySnapshot(scope.workspaceId, ref.resolvedEntityId, scope.effectiveAudience);
      if (!snap) {
        return {
          requirement: req,
          status: 'unverified',
          branchOutcomes: [
            { requirementId: req.id, route: 'exact', status: 'empty', candidates: 0, coverage: 'complete', duration: Date.now() - started, safeError: null },
          ],
          supportedClaims: [],
          conditionalClaims: [],
          gaps: [
            {
              requirementId: req.id,
              kind: 'scoped_exact_absence',
              message: `Previously referenced item (${ref.raw}) is no longer active or visible in your current scope.`,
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
      lookupQuery = snap.entity.entity_key;
    }

    const res = await this.retrieval.priceOf(scope.workspaceId, lookupQuery, scope.effectiveAudience, {
      quantity: req.quantity ?? undefined,
      asOf: scope.currentTime,
      buyerScope: req.buyerScope ?? undefined,
    });

    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'exact',
      status: res.status === 'not_found' ? 'empty' : 'ok',
      candidates: res.status === 'ambiguous' ? res.candidates.length : res.status === 'not_found' ? 0 : 1,
      coverage: 'complete',
      duration: Date.now() - started,
      safeError: null,
    };

    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const actions: SuggestedAction[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    let clarification: string | null = null;

    if (res.status === 'not_found') {
      // Exact identifier completed cleanly over active index -> scoped exact absence
      gaps.push({
        requirementId: req.id,
        kind: 'scoped_exact_absence',
        message: `No active published record matched "${queryText}" in the ${scope.effectiveAudience} catalog.`,
        retryable: false,
      });
    } else if (res.status === 'ambiguous') {
      clarification = `${res.reason} Matching items: ${res.candidates.slice(0, 5).map((c) => `${c.code} (${c.title})`).join(', ')}.`;
      gaps.push({
        requirementId: req.id,
        kind: 'ambiguous_identity',
        message: res.reason,
        retryable: false,
        candidates: res.candidates.slice(0, 5),
      });
      actions.push({ kind: 'clarify', label: 'Choose exact item' });
      for (const c of res.candidates.slice(0, 5)) {
        displayedItems.push({ entityId: c.entityId, code: c.code, title: c.title });
      }
    } else if (res.status === 'unknown') {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: `${res.entity.code} (${res.entity.title}) exists, but no current price is published for the ${scope.effectiveAudience} view.`,
        retryable: false,
      });
      displayedItems.push({ entityId: res.entity.entityId, code: res.entity.code, title: res.entity.title });
    } else if (res.status === 'conflicting') {
      for (const c of res.conflicts) {
        conditionalClaims.push({
          requirementId: req.id,
          subjectId: res.entity.entityId,
          subjectCode: res.entity.code,
          subjectTitle: res.entity.title,
          field: 'price',
          typedValue: formatMoney(c.amount, c.currency, c.basis),
          unit: c.basis,
          currency: c.currency,
          basis: c.basis,
          verdict: 'conflicting',
          reason: c.scope ? `Price list: ${c.scope}` : 'Conflicting published source',
          evidenceRefs: [evRef(c.evidenceId, { entityId: res.entity.entityId, observedAt: c.observedAt })],
        });
      }
      gaps.push({
        requirementId: req.id,
        kind: 'conflicting_evidence',
        message: `${res.entity.code}: ${res.reason}`,
        retryable: false,
      });
      clarification = res.reason;
      actions.push({ kind: 'review_conflict', label: 'Escalate conflicting price to reviewer', requiresApproval: true });
      displayedItems.push({ entityId: res.entity.entityId, code: res.entity.code, title: res.entity.title });
    } else if (res.status === 'stale') {
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: res.entity.entityId,
        subjectCode: res.entity.code,
        subjectTitle: res.entity.title,
        field: 'price',
        typedValue: formatMoney(res.price.amount, res.price.currency, res.price.basis),
        unit: res.price.basis,
        currency: res.price.currency,
        basis: res.price.basis,
        verdict: 'stale',
        reason: res.staleReason,
        evidenceRefs: [evRef(res.price.evidenceId, { entityId: res.entity.entityId, observedAt: res.price.observedAt })],
      });
      gaps.push({
        requirementId: req.id,
        kind: 'stale_data',
        message: `${res.entity.code} price is dated/expired (${res.staleReason}); confirm current pricing before quoting.`,
        retryable: false,
      });
      displayedItems.push({
        entityId: res.entity.entityId,
        code: res.entity.code,
        title: res.entity.title,
        priceAmount: res.price.amount,
        currency: res.price.currency,
        basis: res.price.basis,
      });
    } else {
      supportedClaims.push({
        requirementId: req.id,
        subjectId: res.entity.entityId,
        subjectCode: res.entity.code,
        subjectTitle: res.entity.title,
        field: 'price',
        typedValue: formatMoney(res.price.amount, res.price.currency, res.price.basis),
        unit: res.price.basis,
        currency: res.price.currency,
        basis: res.price.basis,
        verdict: 'supported',
        reason: res.price.lineTotal && res.price.requestedQuantity
          ? `Line total for ${res.price.requestedQuantity} units: ${formatMoney(res.price.lineTotal, res.price.currency)}`
          : res.price.scope
            ? `Price list: ${res.price.scope}`
            : null,
        evidenceRefs: [evRef(res.price.evidenceId, { entityId: res.entity.entityId, observedAt: res.price.observedAt })],
      });
      displayedItems.push({
        entityId: res.entity.entityId,
        code: res.entity.code,
        title: res.entity.title,
        priceAmount: res.price.amount,
        currency: res.price.currency,
        basis: res.price.basis,
      });
    }

    // If user also asked for availability in the same clause, verify it independently
    const branchOutcomes: BranchOutcome[] = [branch];
    if (req.requestedFields.includes('availability') && displayedItems.length === 1) {
      const avail = await this.verifyAvailabilityForEntity(scope, req, displayedItems[0].entityId, req.quantity ?? '1', onProgress);
      branchOutcomes.push(...avail.branchOutcomes);
      supportedClaims.push(...avail.supportedClaims);
      conditionalClaims.push(...avail.conditionalClaims);
      gaps.push(...avail.gaps);
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 && gaps.length === 0 ? 'verified' : supportedClaims.length > 0 || conditionalClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes,
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification,
      actions,
      displayedItems,
      sourceVersions: [],
      recoveryReason: null,
    };
  }

  /* ------------------------------------------- 2. Stock / Capacity ---- */

  private async verifyAvailabilityForEntity(
    scope: TrustedScope,
    req: Requirement,
    entityId: string,
    quantity: string,
    onProgress: ProgressCallback,
  ) {
    await onProgress('Checking stock and capacity', { requirementId: req.id });
    const started = Date.now();
    const avail = await this.retrieval.availability(scope.workspaceId, {
      entityId,
      quantity,
      projection: scope.effectiveAudience,
    });
    const branchOutcomes: BranchOutcome[] = [
      {
        requirementId: req.id,
        route: 'exact',
        status: avail.status === 'not_found' ? 'empty' : 'ok',
        candidates: avail.status === 'not_found' ? 0 : 1,
        coverage: 'complete',
        duration: Date.now() - started,
        safeError: null,
      },
    ];
    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];

    if (avail.status === 'sufficient' || avail.status === 'insufficient') {
      supportedClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability',
        typedValue: `${avail.quantity ?? '0'} ${avail.unit ?? 'units'} (${avail.basis}) — ${avail.status === 'sufficient' ? `covers ${avail.requested}` : `short of ${avail.requested}`}`,
        unit: avail.unit,
        verdict: avail.status === 'sufficient' ? 'supported' : 'contradicted',
        reason: avail.location ? `Location: ${avail.location}` : null,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
    } else if (avail.status === 'on_hand_only') {
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability_on_hand',
        typedValue: `${avail.quantity ?? '0'} ${avail.unit ?? 'units'} physical on hand (reservations not deducted)`,
        unit: avail.unit,
        verdict: 'conditional',
        reason: avail.caveat,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      gaps.push({
        requirementId: req.id,
        kind: 'on_hand_stock_only',
        message: `${avail.entity.code} has ${avail.quantity} ${avail.unit ?? 'units'} physical on hand as of ${avail.observedAt}, but reserved units are not deducted. Live sellable stock is unverified.`,
        retryable: false,
      });
    } else if (avail.status === 'unknown') {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: `${avail.entity.code}: ${avail.reason}`,
        retryable: false,
      });
    }
    return { branchOutcomes, supportedClaims, conditionalClaims, gaps };
  }

  private async verifyAvailability(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Checking stock and capacity', { requirementId: req.id });
    const started = Date.now();
    const ref = req.entityRefs.find((e) => e.kind !== 'document_ref');
    const quantity = req.quantity ?? '1';
    const avail = await this.retrieval.availability(scope.workspaceId, {
      entityId: ref?.resolvedEntityId ?? undefined,
      query: ref?.resolvedEntityId ? undefined : (ref?.raw ?? req.rawText),
      quantity,
      projection: scope.effectiveAudience,
    });
    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'exact',
      status: avail.status === 'not_found' ? 'empty' : 'ok',
      candidates: avail.status === 'ambiguous' ? avail.candidates.length : avail.status === 'not_found' ? 0 : 1,
      coverage: 'complete',
      duration: Date.now() - started,
      safeError: null,
    };
    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    let clarification: string | null = null;

    if (avail.status === 'not_found') {
      gaps.push({ requirementId: req.id, kind: 'scoped_exact_absence', message: `No active item matched "${ref?.raw ?? req.rawText}".`, retryable: false });
    } else if (avail.status === 'ambiguous') {
      clarification = `Multiple items match: ${avail.candidates.slice(0, 5).map((c) => `${c.code} (${c.title})`).join(', ')}.`;
      gaps.push({ requirementId: req.id, kind: 'ambiguous_identity', message: clarification, retryable: false, candidates: avail.candidates.slice(0, 5) });
      for (const c of avail.candidates.slice(0, 5)) displayedItems.push({ entityId: c.entityId, code: c.code, title: c.title });
    } else if (avail.status === 'unknown') {
      gaps.push({ requirementId: req.id, kind: 'identity_found_fact_missing', message: avail.reason, retryable: false });
      displayedItems.push({ entityId: avail.entity.entityId, code: avail.entity.code, title: avail.entity.title });
    } else if (avail.status === 'on_hand_only') {
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability_on_hand',
        typedValue: `${avail.quantity} ${avail.unit ?? 'units'} physical on hand`,
        unit: avail.unit,
        verdict: 'conditional',
        reason: avail.caveat,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      gaps.push({
        requirementId: req.id,
        kind: 'on_hand_stock_only',
        message: `${avail.entity.code}: ${avail.caveat}`,
        retryable: false,
      });
      displayedItems.push({ entityId: avail.entity.entityId, code: avail.entity.code, title: avail.entity.title });
    } else if (avail.status === 'sufficient' || avail.status === 'insufficient') {
      supportedClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability',
        typedValue: `${avail.quantity} ${avail.unit ?? 'units'} (${avail.basis}) — ${avail.status === 'sufficient' ? `covers ${avail.requested}` : `insufficient for ${avail.requested}`}`,
        unit: avail.unit,
        verdict: avail.status === 'sufficient' ? 'supported' : 'contradicted',
        reason: avail.location ? `Location: ${avail.location}` : null,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      displayedItems.push({ entityId: avail.entity.entityId, code: avail.entity.code, title: avail.entity.title });
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 && gaps.length === 0 ? 'verified' : supportedClaims.length > 0 || conditionalClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes: [branch],
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification,
      actions: [],
      displayedItems,
      sourceVersions: [],
      recoveryReason: null,
    };
  }

  /* ------------------------------------------- 3. Exhaustive Variants -- */

  private async verifyVariants(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Counting published product variants', { requirementId: req.id });
    const started = Date.now();
    const familyName = req.rawText
      .replace(/\b(how\s+many|kitne|all|list|show|kya|is|product|ke|ki|variants?|hain|hai|\d[\d,]*|models?)\b/gi, ' ')
      .replace(/[?.,!]+/g, '')
      .trim();
    const res = await this.retrieval.variants(scope.workspaceId, {
      family: familyName || req.entityRefs[0]?.raw,
      projection: scope.effectiveAudience,
      limit: 20,
    });
    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'typed_sql',
      status: res.status === 'ok' ? 'ok' : 'empty',
      candidates: res.total,
      coverage: 'complete',
      duration: Date.now() - started,
      safeError: null,
    };
    if (res.status !== 'ok') {
      return {
        requirement: req,
        status: 'unverified',
        branchOutcomes: [branch],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [{ requirementId: req.id, kind: 'scoped_exact_absence', message: `No active product family matched "${familyName || req.rawText}".`, retryable: false }],
        clarification: null,
        actions: [],
        displayedItems: [],
        sourceVersions: [],
        recoveryReason: null,
      };
    }
    return {
      requirement: req,
      status: 'verified',
      branchOutcomes: [branch],
      supportedClaims: [
        {
          requirementId: req.id,
          subjectId: res.familyId,
          subjectCode: familyName || res.familyId,
          subjectTitle: familyName || 'Product family',
          field: 'variant_count',
          typedValue: `${res.total} active variants${res.nextCursor ? ` (showing first ${res.items.length}; cursor available for full pagination)` : ''}`,
          unit: 'variants',
          verdict: 'supported',
          reason: `Sample codes: ${res.items.slice(0, 5).map((i) => i.code).join(', ')}`,
          evidenceRefs: [],
        },
      ],
      conditionalClaims: [],
      gaps: [],
      clarification: null,
      actions: [],
      displayedItems: res.items.slice(0, 10).map((i) => ({ entityId: i.entityId, code: i.code, title: i.title })),
      sourceVersions: [],
      recoveryReason: null,
    };
  }

  /* -------------------------------------- 4. Exhaustive Service Rates -- */

  private async verifyServiceRateRange(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Checking published service rate cards', { requirementId: req.id });
    const started = Date.now();
    const rangePred = req.hardPredicates.find((p) => p.kind === 'price_range');
    const basisPred = req.hardPredicates.find((p) => p.kind === 'basis');
    if (!rangePred || !rangePred.maxValue) {
      return this.verifyDiscovery(scope, req, onProgress);
    }
    const res = await this.retrieval.servicesByRate(scope.workspaceId, {
      min: rangePred.value,
      max: rangePred.maxValue,
      currency: (rangePred.currency ?? 'INR') as Currency,
      basis: (basisPred?.value as BillingBasis | undefined) ?? undefined,
      projection: scope.effectiveAudience,
      asOf: scope.currentTime,
      limit: 25,
    });
    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'typed_sql',
      status: res.total > 0 ? 'ok' : 'empty',
      candidates: res.total,
      coverage: 'complete',
      duration: Date.now() - started,
      safeError: null,
    };
    const supportedClaims: Claim[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    const gaps: TurnGap[] = [];

    if (res.total === 0) {
      gaps.push({
        requirementId: req.id,
        kind: 'no_verified_fit',
        message: `No active services have a published rate between ${formatMoney(rangePred.value, rangePred.currency ?? 'INR')} and ${formatMoney(rangePred.maxValue, rangePred.currency ?? 'INR')}.`,
        retryable: false,
      });
    } else {
      // Keep each billing basis strictly separated!
      for (const grp of res.byBasis) {
        supportedClaims.push({
          requirementId: req.id,
          subjectId: null,
          subjectCode: grp.basis,
          subjectTitle: `Services billed ${grp.basis.replace(/_/g, ' ')}`,
          field: 'service_rate_group',
          typedValue: `${grp.count} service(s) (${formatMoney(grp.minAmount, rangePred.currency ?? 'INR')} – ${formatMoney(grp.maxAmount, rangePred.currency ?? 'INR')}, ${grp.basis.replace(/_/g, ' ')})`,
          unit: grp.basis,
          currency: rangePred.currency ?? 'INR',
          basis: grp.basis,
          verdict: 'supported',
          evidenceRefs: [],
        });
      }
      for (const item of res.items.slice(0, 12)) {
        supportedClaims.push({
          requirementId: req.id,
          subjectId: item.entityId,
          subjectCode: item.code,
          subjectTitle: item.title,
          field: 'service_rate',
          typedValue: formatMoney(item.amount, item.currency, item.basis),
          unit: item.basis,
          currency: item.currency,
          basis: item.basis,
          verdict: 'supported',
          evidenceRefs: [evRef(item.evidenceId, { entityId: item.entityId, observedAt: item.observedAt })],
        });
        displayedItems.push({
          entityId: item.entityId,
          code: item.code,
          title: item.title,
          priceAmount: item.amount,
          currency: item.currency,
          basis: item.basis,
        });
      }
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 ? 'verified' : 'unverified',
      branchOutcomes: [branch],
      supportedClaims,
      conditionalClaims: [],
      gaps,
      clarification: res.byBasis.length > 1 && !basisPred ? 'Multiple billing bases (e.g. hourly vs per-visit/project) matched; specify which billing basis you want.' : null,
      actions: [],
      displayedItems,
      sourceVersions: [],
      recoveryReason: null,
    };
  }

  /* ------------------------------ 5. Measure + Capability Verification -- */

  private async verifyMeasureAndDiscovery(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
    options?: { disableSemantic?: boolean; disableCapability?: boolean },
  ): Promise<RequirementExecutionResult> {
    await onProgress('Verifying technical specifications against requirements', { requirementId: req.id });
    const measurePreds = req.hardPredicates.filter((p) => p.kind === 'measure');
    const started = Date.now();
    const branchOutcomes: BranchOutcome[] = [];
    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];

    // Run discovery in parallel if there is also a need/capability phrase beyond just the measurement
    const searchQuery = req.normalizedQuery?.trim() || req.rawText;
    const extraSemanticQueries =
      req.normalizedQuery && req.normalizedQuery.trim().toLowerCase() !== req.rawText.trim().toLowerCase()
        ? [req.rawText]
        : undefined;

    const discovery = await this.retrieval.discover(scope.workspaceId, {
      query: searchQuery,
      semanticQueries: extraSemanticQueries,
      projection: scope.effectiveAudience,
      categoryHint: req.categoryHint,
      disableSemantic: options?.disableSemantic,
      disableCapability: options?.disableCapability,
      asOf: scope.currentTime,
    });
    for (const r of discovery.routes) {
      branchOutcomes.push({
        requirementId: req.id,
        route: r.route,
        status: r.status,
        candidates: r.hitCount,
        coverage: r.status === 'ok' ? 'partial' : 'none',
        duration: r.durationMs,
        safeError: r.safeError,
      });
    }

    // Evaluate every measure predicate deterministically via the measure registry
    const verifiedEntityIdsByPred: Array<Set<string>> = [];
    const allEvaluated: Map<string, ReturnType<typeof Object.assign>> = new Map();

    for (const mp of measurePreds) {
      const mPred: MeasurePredicate = {
        measureKey: mp.field,
        operator: mp.operator as MeasurePredicate['operator'],
        value: mp.value,
        maxValue: mp.maxValue ?? null,
        unit: mp.unit ?? 'min',
        requiresContinuous: mp.requiresContinuous,
      };
      const evalRes = await this.retrieval.evaluateMeasure(scope.workspaceId, {
        predicate: mPred,
        projection: scope.effectiveAudience,
      });
      branchOutcomes.push({
        requirementId: req.id,
        route: 'typed_sql',
        status: evalRes.considered.length > 0 ? 'ok' : 'empty',
        candidates: evalRes.verified.length,
        coverage: 'complete',
        duration: Date.now() - started,
        safeError: null,
      });

      const okSet = new Set<string>();
      for (const v of evalRes.verified) {
        if (this.isExcluded(v.entityId, v.code, v.title, req.exclusions)) continue;
        okSet.add(v.entityId);
        allEvaluated.set(`${v.entityId}|${mp.field}`, v);
      }
      verifiedEntityIdsByPred.push(okSet);

      // Record non-verified candidates with explicit reasons (upper_bound_only, typical_only, not_continuous)
      for (const c of evalRes.considered) {
        if (c.verdict === 'verified' || c.verdict === 'different_measure' || c.verdict === 'below_threshold' || c.verdict === 'above_threshold') continue;
        if (this.isExcluded(c.entityId, c.code, c.title, req.exclusions)) continue;
        conditionalClaims.push({
          requirementId: req.id,
          subjectId: c.entityId,
          subjectCode: c.code,
          subjectTitle: c.title,
          field: c.fieldKey,
          typedValue: `${c.rawValue ?? c.canonicalValue} (${c.verdict.replace(/_/g, ' ')})`,
          unit: c.canonicalUnit,
          verdict: 'conditional',
          reason: c.reason,
          evidenceRefs: [evRef(c.evidenceId, { entityId: c.entityId })],
        });
      }
    }

    // Intersect verified entity IDs across all AND measure predicates
    let survivingIds: string[] = [];
    if (verifiedEntityIdsByPred.length > 0) {
      survivingIds = [...verifiedEntityIdsByPred[0]].filter((id) =>
        verifiedEntityIdsByPred.every((s) => s.has(id)),
      );
    }

    // Apply explicit price ceiling if present
    const priceCeiling = req.hardPredicates.find((p) => p.kind === 'price_ceiling');
    for (const entityId of survivingIds) {
      const snap = await this.retrieval.getEntitySnapshot(scope.workspaceId, entityId, scope.effectiveAudience);
      if (!snap) continue;
      const priceObs = snap.observations.find((o) => o.kind === 'price' && (o.valueState === 'value' || o.valueState === 'zero'));
      if (priceCeiling && priceObs?.amount) {
        const amt = new Decimal(priceObs.amount);
        const ceil = new Decimal(priceCeiling.value);
        const passes = priceCeiling.operator === '<' ? amt.lessThan(ceil) : amt.lessThanOrEqualTo(ceil);
        if (!passes) continue;
      }

      for (const mp of measurePreds) {
        const v = allEvaluated.get(`${entityId}|${mp.field}`) as
          | { fieldKey: string; rawValue: string | null; canonicalValue: string | null; canonicalUnit: string; reason: string; evidenceId: string }
          | undefined;
        if (!v) continue;
        supportedClaims.push({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          field: v.fieldKey,
          typedValue: v.rawValue ?? `${v.canonicalValue} ${v.canonicalUnit}`,
          unit: v.canonicalUnit,
          verdict: 'supported',
          reason: v.reason,
          evidenceRefs: [evRef(v.evidenceId, { entityId: snap.entity.id, sourceVersionId: snap.entity.source_version_id })],
        });
      }
      if (priceObs) {
        supportedClaims.push({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          field: 'price',
          typedValue: formatMoney(priceObs.valueState === 'zero' ? '0' : priceObs.amount, priceObs.currency, priceObs.basis),
          unit: priceObs.basis,
          currency: priceObs.currency,
          basis: priceObs.basis,
          verdict: 'supported',
          evidenceRefs: [evRef(priceObs.evidenceId, { entityId: snap.entity.id, observedAt: priceObs.observedAt })],
        });
      }
      displayedItems.push({
        entityId: snap.entity.id,
        code: snap.entity.entity_key,
        title: snap.entity.title,
        priceAmount: priceObs?.amount ?? null,
        currency: priceObs?.currency ?? null,
        basis: priceObs?.basis ?? null,
        sourceVersionId: snap.entity.source_version_id,
      });
    }

    if (supportedClaims.length === 0) {
      gaps.push({
        requirementId: req.id,
        kind: 'no_verified_fit',
        message:
          conditionalClaims.length > 0
            ? 'No offering has a verified hard guarantee meeting all stated measurements; only qualified (e.g., "up to" or "typical") specs were found.'
            : 'No published offering verified all stated measurement and budget constraints.',
        retryable: false,
      });
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 ? 'verified' : conditionalClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes,
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification: null,
      actions: [],
      displayedItems,
      sourceVersions: discovery.sourceVersions,
      recoveryReason: discovery.recoveryReason,
    };
  }

  /* ------------------------------------- 6. Capability & General RAG -- */

  private async verifyDiscovery(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
    options?: { disableSemantic?: boolean; disableCapability?: boolean },
  ): Promise<RequirementExecutionResult> {
    const label =
      req.intent === 'policy_or_sla'
        ? 'Checking policies and SLAs'
        : req.intent === 'support_troubleshooting'
          ? 'Checking approved support procedures'
          : req.intent === 'company_info'
            ? 'Checking company profile'
            : 'Searching catalog and capabilities';
    await onProgress(label, { requirementId: req.id });

    const searchQuery = req.normalizedQuery?.trim() || req.rawText;
    const extraSemanticQueries =
      req.normalizedQuery && req.normalizedQuery.trim().toLowerCase() !== req.rawText.trim().toLowerCase()
        ? [req.rawText]
        : undefined;

    const discovery = await this.retrieval.discover(scope.workspaceId, {
      query: searchQuery,
      semanticQueries: extraSemanticQueries,
      projection: scope.effectiveAudience,
      categoryHint: req.categoryHint,
      disableSemantic: options?.disableSemantic,
      disableCapability: options?.disableCapability,
      asOf: scope.currentTime,
    });

    const branchOutcomes: BranchOutcome[] = discovery.routes.map((r) => ({
      requirementId: req.id,
      route: r.route,
      status: r.status,
      candidates: r.hitCount,
      coverage: r.status === 'ok' ? 'partial' : 'none',
      duration: r.durationMs,
      safeError: r.safeError,
    }));

    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    const priceCeiling = req.hardPredicates.find((p) => p.kind === 'price_ceiling');

    const filteredCandidates = discovery.candidates.filter((c) => {
      if (this.isExcluded(c.entityId ?? '', c.code ?? '', c.title ?? '', req.exclusions)) return false;
      // Exclude offerings that explicitly exclude the matched capability!
      if (c.capabilities.some((cap) => cap.polarity === 'excludes')) return false;
      return true;
    });

    for (const cand of filteredCandidates.slice(0, 6)) {
      const evaluated = this.evaluateCandidateAgainstPredicates(cand, req, priceCeiling);
      if (evaluated.rejected) continue;

      if (evaluated.verified) {
        supportedClaims.push(...evaluated.claims);
      } else {
        conditionalClaims.push(...evaluated.claims);
      }
      if (cand.entityId && cand.code && cand.title) {
        const pObs = cand.observations.find((o) => o.kind === 'price' && (o.valueState === 'value' || o.valueState === 'zero'));
        displayedItems.push({
          entityId: cand.entityId,
          code: cand.code,
          title: cand.title,
          priceAmount: pObs?.amount ?? null,
          currency: pObs?.currency ?? null,
          basis: pObs?.basis ?? null,
          sourceVersionId: cand.sourceVersionId,
        });
      }
    }

    if (discovery.degraded) {
      gaps.push({
        requirementId: req.id,
        kind: 'incomplete_search',
        message: 'Semantic search was temporarily unavailable; results reflect exact, structured, capability, and keyword matches only.',
        retryable: true,
      });
    }

    if (supportedClaims.length === 0) {
      const noCapReason =
        req.intent === 'capability_discovery' && discovery.capabilityStatus === 'unmapped'
          ? 'No approved capability link established suitability for this requirement; any listed items are unverified conditional matches only.'
          : conditionalClaims.length > 0
            ? `No fully verified record matched "${req.rawText}"; only conditional candidates were found.`
            : `No verified record matched "${req.rawText}" in the ${scope.effectiveAudience} view.`;
      gaps.push({
        requirementId: req.id,
        kind: req.intent === 'capability_discovery' && discovery.capabilityStatus === 'unmapped' ? 'missing_application_knowledge' : 'no_verified_fit',
        message: noCapReason,
        retryable: discovery.degraded,
      });
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 && !discovery.degraded ? 'verified' : supportedClaims.length > 0 || conditionalClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes,
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification: null,
      actions: discovery.degraded ? [{ kind: 'retry_requirement', label: 'Retry semantic search', targetId: req.id }] : [],
      displayedItems,
      sourceVersions: discovery.sourceVersions,
      recoveryReason: discovery.recoveryReason,
    };
  }

  private evaluateCandidateAgainstPredicates(
    cand: DiscoveryCandidate,
    req: Requirement,
    priceCeiling: HardPredicate | undefined,
  ): { rejected: boolean; verified: boolean; claims: Claim[] } {
    const claims: Claim[] = [];
    let verified = true;

    // Price ceiling check
    const priceObs = cand.observations.find((o) => o.kind === 'price' && (o.valueState === 'value' || o.valueState === 'zero'));
    if (priceCeiling) {
      if (priceObs?.amount) {
        const amt = new Decimal(priceObs.amount);
        const ceil = new Decimal(priceCeiling.value);
        const ok = priceCeiling.operator === '<' ? amt.lessThan(ceil) : amt.lessThanOrEqualTo(ceil);
        if (!ok) return { rejected: true, verified: false, claims: [] };
      } else {
        // Unknown price under an explicit ceiling -> conditional, not verified!
        verified = false;
      }
    }

    // If capability discovery matched an approved link, include the capability claim
    const approvedCap = cand.capabilities.find((c) => c.polarity === 'supports');
    if (approvedCap) {
      claims.push({
        requirementId: req.id,
        subjectId: cand.entityId,
        subjectCode: cand.code,
        subjectTitle: cand.title,
        field: 'capability',
        typedValue: `${approvedCap.conceptLabel} (${approvedCap.role.replace(/_/g, ' ')})`,
        unit: null,
        verdict: verified ? 'supported' : 'conditional',
        reason: Object.keys(approvedCap.conditions ?? {}).length
          ? `Conditions: ${JSON.stringify(approvedCap.conditions)}`
          : null,
        evidenceRefs: [
          evRef(approvedCap.evidenceId, {
            entityId: cand.entityId,
            sourceId: cand.sourceId,
            sourceVersionId: cand.sourceVersionId,
            visibility: cand.visibility ?? 'buyer_facing',
          }),
        ],
      });
    } else if (req.intent === 'capability_discovery' && !cand.routes.exact && !cand.routes.lexical) {
      // Semantic-only hit without approved capability or lexical match stays conditional
      verified = false;
    }

    // Include key factual claims (prioritize specs/policy/category/brand; avoid repeating identical title/SKU)
    const lowTitle = (cand.title ?? '').trim().toLowerCase();
    const lowCode = (cand.code ?? '').trim().toLowerCase();
    const relevantFacts = cand.facts
      .filter((f) => {
        if (f.valueState !== 'value' && f.valueState !== 'zero') return false;
        const txt = (f.valueText ?? '').trim().toLowerCase();
        if (txt && (txt === lowTitle || txt === lowCode) && /(?:^|\.)(name|title|sku|code|item_code)$/i.test(f.fieldKey)) {
          return false;
        }
        return true;
      })
      .slice(0, 3);
    for (const f of relevantFacts) {
      const val = f.valueText ?? (f.valueState === 'zero' ? '0' : f.valueNumeric ?? `${f.rangeMin ?? ''}–${f.rangeMax ?? ''}`);
      if (!val) continue;
      claims.push({
        requirementId: req.id,
        subjectId: cand.entityId,
        subjectCode: cand.code,
        subjectTitle: cand.title,
        field: f.fieldKey,
        typedValue: `${val}${f.unit ? ` ${f.unit}` : ''}`,
        unit: f.unit,
        verdict: verified ? 'supported' : 'conditional',
        evidenceRefs: [
          evRef(f.evidenceId, {
            entityId: cand.entityId,
            factId: f.factId,
            sourceId: cand.sourceId,
            sourceVersionId: cand.sourceVersionId,
            visibility: f.visibility,
          }),
        ],
      });
    }

    if (priceObs) {
      claims.push({
        requirementId: req.id,
        subjectId: cand.entityId,
        subjectCode: cand.code,
        subjectTitle: cand.title,
        field: 'price',
        typedValue: formatMoney(priceObs.valueState === 'zero' ? '0' : priceObs.amount, priceObs.currency, priceObs.basis),
        unit: priceObs.basis,
        currency: priceObs.currency,
        basis: priceObs.basis,
        verdict: verified ? 'supported' : 'conditional',
        evidenceRefs: [
          evRef(priceObs.evidenceId, {
            entityId: cand.entityId,
            sourceId: cand.sourceId,
            sourceVersionId: cand.sourceVersionId,
            observedAt: priceObs.observedAt,
            visibility: priceObs.visibility,
          }),
        ],
      });
    }

    // Fallback to snippet only when entity has no separate fact rows (e.g. reference passage chunk)
    if (claims.length === 0 && cand.contentSnippets.length > 0 && cand.evidenceIds.length > 0) {
      claims.push({
        requirementId: req.id,
        subjectId: cand.entityId,
        subjectCode: cand.code,
        subjectTitle: cand.title,
        field: 'passage',
        typedValue: cand.contentSnippets[0].slice(0, 320),
        unit: null,
        verdict: verified ? 'supported' : 'conditional',
        evidenceRefs: cand.evidenceIds.slice(0, 3).map((eid) =>
          evRef(eid, {
            entityId: cand.entityId,
            sourceId: cand.sourceId,
            sourceVersionId: cand.sourceVersionId,
            visibility: cand.visibility ?? 'buyer_facing',
          }),
        ),
      });
    }

    return { rejected: false, verified, claims };
  }

  private isExcluded(entityId: string, code: string, title: string, exclusions: string[]): boolean {
    if (!exclusions.length) return false;
    const lowCode = code.toLowerCase();
    const lowTitle = title.toLowerCase();
    return exclusions.some((ex) => {
      const e = ex.toLowerCase();
      return e === entityId.toLowerCase() || (e.length >= 2 && (lowCode === e || lowTitle.includes(e)));
    });
  }
}
