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
import {
  BUILTIN_MEASURES,
  convertUnit,
  evaluateMeasureFact,
  type MeasurePredicate,
} from '../../knowledge/domain/measure-registry.js';
import type { BillingBasis, Currency } from '../../knowledge/domain/values.js';
import {
  type DiscoveryCandidate,
  KnowledgeRetrievalService,
  priceSubject,
} from '../../knowledge/services/knowledge-retrieval.service.js';
import { inferOfferingRole } from '../../knowledge/services/knowledge-capability.service.js';
import {
  analyzeRequestedDemand,
  expandQuerySynonymsForSearch,
  verifyCandidateRelevance,
} from '../../knowledge/domain/relevance-verifier.js';
import {
  formatStockShortfallPrompt,
  type PriceObservationCandidate,
  selectEligiblePriceObservations,
} from '../../pricing/dto/pricing.contracts.js';
import { CommercialPricingService } from '../../pricing/services/commercial-pricing.service.js';
import type {
  AggregateProofReceipt,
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
import type { StoredResultCandidate } from './result-session.service.js';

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
  allEligibleCandidates?: StoredResultCandidate[];
  aggregateProof?: AggregateProofReceipt | null;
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
  let displayAmount = amount.trim();
  const parsed = Number(displayAmount.replace(/,/g, ''));
  if (Number.isFinite(parsed)) {
    const isWhole = Math.abs(parsed - Math.round(parsed)) < 1e-6;
    const locale = currency === 'INR' ? 'en-IN' : 'en-US';
    displayAmount = new Intl.NumberFormat(locale, {
      minimumFractionDigits: isWhole ? 0 : 2,
      maximumFractionDigits: isWhole ? 0 : 4,
    }).format(parsed);
  }
  const cur = currency === 'INR' ? '₹' : currency ? `${currency} ` : '';
  const suffix = basis ? ` (${basis.replace(/_/g, ' ')})` : '';
  return `${cur}${displayAmount}${suffix}`;
}

const SELECTABLE_CATALOG_KINDS = new Set([
  'product_variant',
  'service_offering',
  'product_family',
  'offer',
]);

export function isSelectableCatalogKind(entityKind: string | null | undefined): boolean {
  return Boolean(entityKind && SELECTABLE_CATALOG_KINDS.has(entityKind));
}

@Injectable()
export class ClaimVerifierService {
  private readonly logger = new Logger(ClaimVerifierService.name);

  constructor(
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(CommercialPricingService) private readonly pricing: CommercialPricingService,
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
        case 'greeting':
        case 'acknowledgment':
        case 'platform_help':
        case 'attachment_summary':
        case 'workflow_clarify':
        case 'workflow_defer':
        case 'workflow_objection':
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

        case 'edit_draft':
          if (req.queryMode === 'no_retrieval' || req.entityRefs.filter((e) => e.kind !== 'document_ref').length === 0) {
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
          return await this.verifyMultiEntityLookupOrCompare(scope, req, onProgress, true);

        case 'compose_email':
          if (req.queryMode === 'no_retrieval') {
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
          if (req.entityRefs.some((e) => e.kind !== 'document_ref')) {
            return await this.verifyMultiEntityLookupOrCompare(scope, req, onProgress, true);
          }
          return await this.verifyEmailContext(scope, req, onProgress, options);

        case 'compare_options':
          if (req.entityRefs.filter((e) => e.kind !== 'document_ref').length > 0) {
            return await this.verifyMultiEntityLookupOrCompare(scope, req, onProgress, false);
          }
          return await this.verifyDiscovery(scope, req, onProgress, options);

        case 'price_lookup':
        case 'quote_workflow': {
          const nonDocRefs = req.entityRefs.filter((e) => e.kind !== 'document_ref');
          if (nonDocRefs.length > 1) {
            return await this.verifyMultiEntityLookupOrCompare(scope, req, onProgress, false);
          }
          if (nonDocRefs.length === 1) {
            return await this.verifyPriceLookup(scope, req, onProgress);
          }
          if (req.intent === 'quote_workflow' && req.queryMode === 'discovery') {
            const hasMeasurePredicate = req.hardPredicates.some((p) => p.kind === 'measure');
            if (hasMeasurePredicate) {
              return await this.verifyMeasureAndDiscovery(scope, req, onProgress, options);
            }
            return await this.verifyDiscovery(scope, req, onProgress, options);
          }
          // Natural-language price lookups WITHOUT an exact SKU/code (e.g. "Give me the price of the automatic sensor-operated tap",
          // "What is the price of a commercial hand dryer?") MUST run hybrid discovery instead of demanding a product identifier!
          if (req.intent === 'price_lookup') {
            const descriptiveText = (req.normalizedQuery ?? req.rawText ?? '')
              .replace(
                /\b(?:what|which|give|tell|show|find|get|check|please|pls|me|us|the|a|an|of|for|is|are|price|prices|pricing|rate|rates|cost|costs|mrp|daam|dam|kimat|keemat|kitna|kitne|ka|ki|ke|quote|quotation|current|latest|unit|units|pcs|pieces)\b/gi,
                ' ',
              )
              .replace(/[^a-z0-9\s]+/gi, ' ')
              .trim();
            const hasDescriptiveSubject =
              req.queryMode === 'discovery' ||
              Boolean(req.catalogSearchQueries?.length) ||
              Boolean(req.hypotheticalCatalogText?.trim()) ||
              descriptiveText.length >= 3;
            if (hasDescriptiveSubject) {
              return await this.verifyDiscovery(scope, req, onProgress, options);
            }
            return {
              requirement: req,
              status: 'unverified',
              branchOutcomes: [
                {
                  requirementId: req.id,
                  route: 'no_retrieval',
                  status: 'empty',
                  candidates: 0,
                  coverage: 'partial',
                  duration: 0,
                  safeError: null,
                },
              ],
              supportedClaims: [],
              conditionalClaims: [],
              gaps: [
                {
                  requirementId: req.id,
                  kind: 'ambiguous_reference',
                  message: 'No product or service identifier was resolved for this price request.',
                  retryable: false,
                },
              ],
              clarification: 'Which product or service would you like the price for?',
              actions: [],
              displayedItems: [],
              sourceVersions: [],
              recoveryReason: null,
            };
          }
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

        case 'extreme_price_lookup':
          return await this.verifyExtremePrice(scope, req, onProgress);

        case 'availability_check':
          return await this.verifyAvailability(scope, req, onProgress);

        case 'variant_count_or_list':
          return await this.verifyVariants(scope, req, onProgress);

        case 'service_rate_range':
          return await this.verifyServiceRateRange(scope, req, onProgress);

        case 'service_estimate':
          return await this.verifyServiceEstimate(scope, req, onProgress);

        case 'inclusion_check':
          return await this.verifyInclusionCheck(scope, req, onProgress);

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

  /* ------------------------------------ Multi-Entity Snapshot & Compare -- */

  private async verifyMultiEntityLookupOrCompare(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
    suppressDisplayedSelection: boolean,
  ): Promise<RequirementExecutionResult> {
    await onProgress(
      req.intent === 'compare_options' ? 'Comparing verified item specifications & pricing' : 'Checking selected items',
      { requirementId: req.id },
    );
    const started = Date.now();
    const refs = req.entityRefs.filter((e) => e.kind !== 'document_ref');
    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    const sourceVersions = new Set<string>();
    const asOfMs = new Date(scope.currentTime).getTime();

    for (const ref of refs) {
      let snap = ref.resolvedEntityId
        ? await this.retrieval.getEntitySnapshot(scope.workspaceId, ref.resolvedEntityId, scope.effectiveAudience)
        : null;
      if (!snap && ref.raw) {
        const resolved = await this.retrieval.resolve(scope.workspaceId, ref.raw, scope.effectiveAudience);
        const targetId = resolved[0]?.id ?? null;
        if (targetId) {
          snap = await this.retrieval.getEntitySnapshot(scope.workspaceId, targetId, scope.effectiveAudience);
        }
      }
      if (!snap) {
        gaps.push({
          requirementId: req.id,
          kind: 'scoped_exact_absence',
          message: `No active item matched "${ref.raw}" in your ${scope.effectiveAudience} view.`,
          retryable: false,
        });
        continue;
      }

      if (snap.entity.source_version_id) sourceVersions.add(snap.entity.source_version_id);
      const entityKind = snap.entity.entity_kind;

      // Resolve eligible price observation
      const priceOutcome = selectEligiblePriceObservations(
        snap.observations
          .filter((o) => o.kind === 'price')
          .map((o) => ({
            valueState: o.valueState,
            amount: o.amount,
            currency: o.currency,
            basis: o.basis,
            priceListScope: o.scope,
            minQuantity: o.minQuantity,
            validFrom: o.validFrom,
            validTo: o.validTo,
            observedAt: o.observedAt,
            evidenceId: o.evidenceId,
          })),
        {
          asOfMs,
          requestedQty: req.quantity ? new Decimal(req.quantity) : null,
          buyerScope: req.buyerScope ?? null,
        },
      );
      const resolvedPrice = priceOutcome.status === 'resolved' ? priceOutcome : null;

      // Pick key descriptive facts for comparisons and structured projections
      const keyFacts = snap.facts
        .filter((f) => f.valueState === 'value' || f.valueState === 'zero')
        .filter((f) => {
          const val = (f.valueText ?? '').trim().toLowerCase();
          return val !== snap!.entity.title.trim().toLowerCase() && val !== snap!.entity.entity_key.trim().toLowerCase();
        })
        .slice(0, 4);

      for (const f of keyFacts) {
        const typedValue = f.valueText ?? (f.valueState === 'zero' ? '0' : f.valueNumeric ?? `${f.rangeMin ?? ''}–${f.rangeMax ?? ''}`);
        if (!typedValue) continue;
        supportedClaims.push({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          entityKind,
          field: f.fieldKey,
          typedValue: `${typedValue}${f.unit ? ` ${f.unit}` : ''}`,
          unit: f.unit,
          verdict: 'supported',
          evidenceRefs: [
            evRef(f.evidenceId, {
              entityId: snap.entity.id,
              factId: f.factId,
              sourceId: snap.entity.owner_source_id,
              sourceVersionId: snap.entity.source_version_id,
              visibility: f.visibility,
            }),
          ],
        });
      }

      if (resolvedPrice) {
        supportedClaims.push({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          entityKind,
          field: entityKind === 'service_offering' ? 'service_rate' : 'price',
          typedValue: formatMoney(resolvedPrice.effectiveAmount, resolvedPrice.chosen.currency, resolvedPrice.chosen.basis),
          unit: resolvedPrice.chosen.basis,
          currency: resolvedPrice.chosen.currency,
          basis: resolvedPrice.chosen.basis,
          verdict: 'supported',
          evidenceRefs: [
            evRef(resolvedPrice.chosen.evidenceId, {
              entityId: snap.entity.id,
              sourceId: snap.entity.owner_source_id,
              sourceVersionId: snap.entity.source_version_id,
              observedAt: resolvedPrice.chosen.observedAt,
              visibility: snap.entity.visibility,
            }),
          ],
        });
      } else if (snap.entity.evidence_id && keyFacts.length === 0) {
        supportedClaims.push({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          entityKind,
          field: 'summary',
          typedValue: snap.entity.summary || snap.entity.title,
          unit: null,
          verdict: 'supported',
          evidenceRefs: [
            evRef(snap.entity.evidence_id, {
              entityId: snap.entity.id,
              sourceId: snap.entity.owner_source_id,
              sourceVersionId: snap.entity.source_version_id,
              visibility: snap.entity.visibility,
            }),
          ],
        });
      }

      if (!suppressDisplayedSelection && isSelectableCatalogKind(entityKind)) {
        displayedItems.push({
          entityId: snap.entity.id,
          entityKind,
          code: snap.entity.entity_key,
          title: snap.entity.title,
          priceAmount: resolvedPrice?.effectiveAmount ?? null,
          currency: resolvedPrice?.chosen.currency ?? null,
          basis: resolvedPrice?.chosen.basis ?? null,
          sourceVersionId: snap.entity.source_version_id,
        });
      }
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 && gaps.length === 0 ? 'verified' : supportedClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes: [
        {
          requirementId: req.id,
          route: 'exact',
          status: supportedClaims.length > 0 ? 'ok' : 'empty',
          candidates: displayedItems.length || supportedClaims.length,
          coverage: 'complete',
          duration: Date.now() - started,
          safeError: null,
        },
      ],
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification: null,
      actions: [],
      displayedItems,
      sourceVersions: [...sourceVersions],
      recoveryReason: null,
    };
  }

  /* ------------------------------------ Outreach Email Grounding Context -- */

  private async verifyEmailContext(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
    options?: { disableSemantic?: boolean; disableCapability?: boolean },
  ): Promise<RequirementExecutionResult> {
    await onProgress('Gathering company overview for email draft', { requirementId: req.id });
    const started = Date.now();
    const supportedClaims: Claim[] = [];
    const sourceVersions = new Set<string>();
    const branchOutcomes: BranchOutcome[] = [];

    try {
      const [companyDiscovery, catalogHighlights] = await Promise.all([
        this.retrieval.discover(scope.workspaceId, {
          query: 'company profile overview products services',
          projection: scope.effectiveAudience,
          categoryHint: 'company-info',
          entityKinds: ['company_profile'],
          k: 3,
          disableSemantic: options?.disableSemantic,
          disableCapability: true,
          asOf: scope.currentTime,
        }),
        this.retrieval.discover(scope.workspaceId, {
          query: 'product service catalog highlights',
          projection: scope.effectiveAudience,
          categoryHint: 'products-services',
          entityKinds: ['product_variant', 'service_offering', 'product_family'],
          k: 4,
          disableSemantic: options?.disableSemantic,
          disableCapability: true,
          asOf: scope.currentTime,
        }),
      ]);

      for (const r of companyDiscovery.routes) {
        branchOutcomes.push({
          requirementId: req.id,
          route: r.route,
          status: r.status,
          candidates: r.hitCount,
          coverage: 'partial',
          duration: r.durationMs,
          safeError: r.safeError,
        });
      }

      const combinedCands = [
        ...(companyDiscovery.candidates ?? []).slice(0, 1),
        ...(catalogHighlights.candidates ?? []).slice(0, 3),
      ];
      for (const cand of combinedCands) {
        if (cand.sourceVersionId) sourceVersions.add(cand.sourceVersionId);
        const evalRes = this.evaluateCandidateAgainstPredicates(cand, req, undefined, scope.currentTime);
        for (const cl of evalRes.claims.slice(0, 2)) {
          supportedClaims.push({ ...cl, entityKind: cand.entityKind });
        }
      }
    } catch {
      branchOutcomes.push({
        requirementId: req.id,
        route: 'no_retrieval',
        status: 'ok',
        candidates: 0,
        coverage: 'partial',
        duration: Date.now() - started,
        safeError: null,
      });
    }

    // Never expose catalog pickers or store company_profile in displayedItems from an email draft request!
    return {
      requirement: req,
      status: 'verified',
      branchOutcomes: branchOutcomes.length
        ? branchOutcomes
        : [{ requirementId: req.id, route: 'no_retrieval', status: 'ok', candidates: 0, coverage: 'complete', duration: Date.now() - started, safeError: null }],
      supportedClaims,
      conditionalClaims: [],
      gaps: [],
      clarification: null,
      actions: [],
      displayedItems: [],
      sourceVersions: [...sourceVersions],
      recoveryReason: null,
    };
  }

  /* -------------------------------------------- 1b. Exhaustive Min/Max -- */

  private async verifyExtremePrice(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Comparing all eligible catalog prices', { requirementId: req.id });
    const started = Date.now();
    const direction = req.extremeDirection ?? 'min';
    const wantsComplete = /\b(complete|finished|equipment|full\s+unit|machine|standalone)\b/i.test(req.rawText);
    const wantsSpares = /\b(spare|replacement\s*part|accessory|accessories|component)\b/i.test(req.rawText);

    const res = await this.retrieval.findExtremePriceInScope(scope.workspaceId, {
      topicQuery: req.normalizedQuery?.trim() || req.rawText,
      direction,
      projection: scope.effectiveAudience,
      requireCompleteEquipment: wantsComplete,
      includeSpares: wantsSpares,
      quantity: req.quantity ?? null,
      buyerScope: req.buyerScope ?? null,
      asOf: scope.currentTime,
    });

    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'typed_sql',
      status: res.winners.length > 0 ? 'ok' : 'empty',
      candidates: res.proof.verifiedCount,
      coverage: res.proof.completeCoverage ? 'complete' : 'partial',
      duration: Date.now() - started,
      safeError: null,
    };

    const supportedClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];
    const sourceVersions = new Set<string>();

    const coverageSummary = res.proof.completeCoverage
      ? `Verified across all ${res.proof.verifiedCount} eligible ${res.proof.scopeLabel} item(s)${res.proof.excludedSparesCount > 0 ? ` (${res.proof.excludedSparesCount} spare/accessory item(s) excluded)` : ''}.`
      : `Lowest among the options I could verify (${res.proof.verifiedCount} verified; ${res.proof.missingPriceCount} missing price, ${res.proof.conflictingCount} conflicting, ${res.proof.unclassifiedCount} unclassified role).`;

    for (const w of res.winners) {
      if (w.sourceVersionId) sourceVersions.add(w.sourceVersionId);
      supportedClaims.push({
        requirementId: req.id,
        subjectId: w.entityId,
        subjectCode: w.code,
        subjectTitle: w.title,
        field: 'price',
        typedValue: formatMoney(w.priceAmount, w.currency, w.basis),
        unit: w.basis,
        currency: w.currency,
        basis: w.basis,
        verdict: 'supported',
        reason: `${direction === 'min' ? (res.proof.completeCoverage ? 'Lowest-priced verified match' : 'Lowest among the options I could verify') : 'Highest-priced verified match'} · ${coverageSummary}`,
        evidenceRefs: [evRef(w.evidenceId, { entityId: w.entityId, observedAt: w.observedAt, sourceVersionId: w.sourceVersionId })],
      });
      displayedItems.push({
        entityId: w.entityId,
        entityKind: w.entityKind,
        code: w.code,
        title: w.title,
        priceAmount: w.priceAmount,
        currency: w.currency,
        basis: w.basis,
        sourceVersionId: w.sourceVersionId,
      });
    }

    if (!res.proof.completeCoverage) {
      gaps.push({
        requirementId: req.id,
        kind: 'incomplete_search',
        message: coverageSummary,
        retryable: false,
      });
    }

    if (res.winners.length === 0) {
      gaps.push({
        requirementId: req.id,
        kind: 'no_verified_fit',
        message: `No eligible ${res.proof.scopeLabel} item with a verified price was found in the ${scope.effectiveAudience} catalog.`,
        retryable: false,
      });
    }

    return {
      requirement: req,
      status: res.winners.length > 0 ? (res.proof.completeCoverage ? 'verified' : 'partial') : 'unverified',
      branchOutcomes: [branch],
      supportedClaims,
      conditionalClaims: [],
      gaps,
      clarification: null,
      actions: [],
      displayedItems,
      allEligibleCandidates: res.allRanked.map((c) => ({
        entityId: c.entityId,
        code: c.code,
        title: c.title,
        entityKind: c.entityKind,
        verified: true,
        reason: null,
        score: 1,
        priceAmount: c.priceAmount,
        currency: c.currency,
        basis: c.basis,
        evidenceId: c.evidenceId,
        sourceVersionId: c.sourceVersionId,
      })),
      aggregateProof: res.proof,
      sourceVersions: [...sourceVersions],
      recoveryReason: null,
    };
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
      // If the user asked for the price of a descriptive/possibly misspelled product name (not a strict SKU code),
      // seamlessly fall back to hybrid lexical+pg_trgm+pgvector discovery instead of dead-ending!
      const isPlainDescriptiveQuery =
        req.intent === 'price_lookup' &&
        ref?.kind !== 'sku_or_code' &&
        !/^[A-Za-z]{2,6}[-_/]?\d{2,}[A-Za-z0-9-]*$/.test(queryText.trim()) &&
        queryText.trim().length >= 4;
      if (isPlainDescriptiveQuery) {
        return await this.verifyDiscovery(scope, req, onProgress);
      }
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
        const cKind = (c as { entityKind?: string }).entityKind ?? 'product_variant';
        if (isSelectableCatalogKind(cKind)) {
          displayedItems.push({ entityId: c.entityId, entityKind: cKind, code: c.code, title: c.title });
        }
      }
    } else if (res.status === 'ineligible') {
      gaps.push({
        requirementId: req.id,
        kind: 'no_verified_fit',
        message: `${res.entity.code} (${res.entity.title}): ${res.reason}`,
        retryable: false,
      });
      const eKind = (res.entity as { entityKind?: string }).entityKind ?? 'product_variant';
      if (isSelectableCatalogKind(eKind)) {
        displayedItems.push({ entityId: res.entity.entityId, entityKind: eKind, code: res.entity.code, title: res.entity.title });
      }
    } else if (res.status === 'unknown') {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: `${res.entity.code} (${res.entity.title}) exists, but no current price is published for the ${scope.effectiveAudience} view.`,
        retryable: false,
      });
      const eKind = (res.entity as { entityKind?: string }).entityKind ?? 'product_variant';
      if (isSelectableCatalogKind(eKind)) {
        displayedItems.push({ entityId: res.entity.entityId, entityKind: eKind, code: res.entity.code, title: res.entity.title });
      }
    } else if (res.status === 'conflicting') {
      const eKind = (res.entity as { entityKind?: string }).entityKind ?? 'product_variant';
      for (const c of res.conflicts) {
        conditionalClaims.push({
          requirementId: req.id,
          subjectId: res.entity.entityId,
          subjectCode: res.entity.code,
          subjectTitle: res.entity.title,
          entityKind: eKind,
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
      if (isSelectableCatalogKind(eKind)) {
        displayedItems.push({ entityId: res.entity.entityId, entityKind: eKind, code: res.entity.code, title: res.entity.title });
      }
    } else if (res.status === 'stale') {
      const eKind = (res.entity as { entityKind?: string }).entityKind ?? 'product_variant';
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: res.entity.entityId,
        subjectCode: res.entity.code,
        subjectTitle: res.entity.title,
        entityKind: eKind,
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
      if (isSelectableCatalogKind(eKind)) {
        displayedItems.push({
          entityId: res.entity.entityId,
          entityKind: eKind,
          code: res.entity.code,
          title: res.entity.title,
          priceAmount: res.price.amount,
          currency: res.price.currency,
          basis: res.price.basis,
        });
      }
    } else {
      const eKind = (res.entity as { entityKind?: string }).entityKind ?? 'product_variant';
      const correctionNote = (res as { correctionReason?: string | null }).correctionReason ?? null;
      const baseReason = res.price.lineTotal && res.price.requestedQuantity
        ? `Line total for ${res.price.requestedQuantity} units: ${formatMoney(res.price.lineTotal, res.price.currency)}`
        : res.price.scope
          ? `Price list: ${res.price.scope}`
          : null;
      const combinedReason = [correctionNote, baseReason].filter(Boolean).join(' · ') || null;
      supportedClaims.push({
        requirementId: req.id,
        subjectId: res.entity.entityId,
        subjectCode: res.entity.code,
        subjectTitle: res.entity.title,
        entityKind: eKind,
        field: eKind === 'service_offering' ? 'service_rate' : 'price',
        typedValue: formatMoney(res.price.amount, res.price.currency, res.price.basis),
        unit: res.price.basis,
        currency: res.price.currency,
        basis: res.price.basis,
        verdict: 'supported',
        reason: combinedReason,
        evidenceRefs: [evRef(res.price.evidenceId, { entityId: res.entity.entityId, observedAt: res.price.observedAt })],
      });
      if (isSelectableCatalogKind(eKind)) {
        displayedItems.push({
          entityId: res.entity.entityId,
          entityKind: eKind,
          code: res.entity.code,
          title: res.entity.title,
          priceAmount: res.price.amount,
          currency: res.price.currency,
          basis: res.price.basis,
        });
      }
    }

    // If user also asked for availability in the same clause (or requested a quote with quantity), verify it independently
    const branchOutcomes: BranchOutcome[] = [branch];
    const shouldCheckStock =
      (req.requestedFields.includes('availability') || (req.intent === 'quote_workflow' && Boolean(req.quantity))) &&
      displayedItems.length === 1;
    if (shouldCheckStock) {
      const priceCtx =
        res.status === 'ok'
          ? { unitPrice: res.price.amount, currency: res.price.currency, basis: res.price.basis }
          : null;
      const avail = await this.verifyAvailabilityForEntity(
        scope,
        req,
        displayedItems[0].entityId,
        req.quantity ?? '1',
        onProgress,
        priceCtx,
      );
      branchOutcomes.push(...avail.branchOutcomes);
      supportedClaims.push(...avail.supportedClaims);
      conditionalClaims.push(...avail.conditionalClaims);
      gaps.push(...avail.gaps);
      if (!clarification && avail.clarification) clarification = avail.clarification;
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
    priceCtx?: { unitPrice: string | null; currency: string | null; basis: string | null } | null,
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
    let clarification: string | null = null;

    if (avail.status === 'sufficient' || avail.status === 'insufficient') {
      const shortfallPrompt =
        avail.status === 'insufficient'
          ? formatStockShortfallPrompt({
              unitPrice: priceCtx?.unitPrice ?? null,
              currency: priceCtx?.currency ?? null,
              basis: priceCtx?.basis ?? null,
              available: avail.quantity ?? '0',
              requested: avail.requested,
              unit: avail.unit,
            })
          : null;
      supportedClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability',
        typedValue: `${avail.quantity ?? '0'} ${avail.unit ?? 'units'} (${avail.basis}) — ${avail.status === 'sufficient' ? `covers ${avail.requested}` : `short of ${avail.requested}`}`,
        unit: avail.unit,
        verdict: avail.status === 'sufficient' ? 'supported' : 'contradicted',
        reason: shortfallPrompt ?? (avail.location ? `Location: ${avail.location}` : null),
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      if (shortfallPrompt) {
        clarification = shortfallPrompt;
        gaps.push({
          requirementId: req.id,
          kind: 'no_verified_fit',
          message: shortfallPrompt,
          retryable: false,
        });
      }
    } else if (avail.status === 'stale') {
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability',
        typedValue: `${avail.quantity ?? '0'} ${avail.unit ?? 'units'} (stale — last verified ${avail.observedAt})`,
        unit: avail.unit,
        verdict: 'stale',
        reason: avail.caveat,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      gaps.push({
        requirementId: req.id,
        kind: 'stale_data',
        message: `${avail.entity.code}: ${avail.caveat ?? 'Stock verification is stale; confirm before committing.'}`,
        retryable: false,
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
        message: `${avail.entity?.code ?? entityId}: ${avail.reason ?? 'Live sellable stock is unverified.'}`,
        retryable: false,
      });
    }
    return { branchOutcomes, supportedClaims, conditionalClaims, gaps, clarification };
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
    } else if (avail.status === 'stale') {
      conditionalClaims.push({
        requirementId: req.id,
        subjectId: avail.entity.entityId,
        subjectCode: avail.entity.code,
        subjectTitle: avail.entity.title,
        field: 'availability',
        typedValue: `${avail.quantity ?? '0'} ${avail.unit ?? 'units'} (stale — last verified ${avail.observedAt})`,
        unit: avail.unit,
        verdict: 'stale',
        reason: avail.caveat,
        evidenceRefs: [evRef(avail.evidenceId, { entityId: avail.entity.entityId, observedAt: avail.observedAt })],
      });
      gaps.push({
        requirementId: req.id,
        kind: 'stale_data',
        message: `${avail.entity.code}: ${avail.caveat ?? 'Stock verification is stale; confirm before committing.'}`,
        retryable: false,
      });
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
          entityKind: 'service_offering',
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
    const measurePreds = req.hardPredicates.filter((p) => p.kind === 'measure');
    if (measurePreds.length === 0) {
      return await this.verifyDiscovery(scope, req, onProgress, options);
    }
    await onProgress('Verifying technical specifications against requirements', { requirementId: req.id });
    const started = Date.now();
    const branchOutcomes: BranchOutcome[] = [];
    const supportedClaims: Claim[] = [];
    const conditionalClaims: Claim[] = [];
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];

    // Run discovery in parallel if there is also a need/capability phrase beyond just the measurement
    // Strip numeric budget/price-ceiling phrases from the lexical search query so
    // FTS does not require "under" or "10,000" to appear literally in product chunks
    // (the price ceiling is enforced authoritatively on retrieved candidates below).
    const baseQuery = req.normalizedQuery?.trim() || req.rawText;
    const strippedBudget = baseQuery
      .replace(/\b(?:under|below|within|up\s*to|upto|max(?:imum)?|less\s+than|budget(?:\s+of)?)\s*(?:₹|rs\.?|inr|usd|\$|eur|€)?\s*[\d,]+(?:\.\d+)?\s*(?:k|lakh|lakhs|hazaar|hazar)?\b/gi, ' ')
      .replace(/(?:₹|rs\.?|inr|usd|\$)\s*[\d,]+(?:\.\d+)?\s*(?:k|lakh|lakhs|hazaar|hazar)?\s*(?:tak|ke\s+andar|se\s+kam)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // If AI #1 reasoned over the isolated workspace taxonomy that this indirect need has NO offering
    // in this organization's catalog, refuse to hallucinate unrelated items!
    if (req.isIndirectNeed && req.taxonomyMatchConfidence === 'none') {
      return {
        requirement: req,
        status: 'unverified',
        branchOutcomes: [
          {
            requirementId: req.id,
            route: 'capability',
            status: 'empty',
            candidates: 0,
            coverage: 'complete',
            duration: 0,
            safeError: null,
          },
        ],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [
          {
            requirementId: req.id,
            kind: 'no_verified_fit',
            message: `No matching product or service was found in your workspace catalog for "${req.rawText}".`,
            retryable: false,
          },
        ],
        clarification: null,
        actions: [],
        displayedItems: [],
        allEligibleCandidates: [],
        sourceVersions: [],
        recoveryReason: 'taxonomy_grounded_absence',
      };
    }

    const searchQuery = strippedBudget.length >= 2 ? strippedBudget : baseQuery;
    const lexicalQueries = (req.catalogSearchQueries ?? [])
      .map((q) => q.trim())
      .filter((q) => q.length >= 2 && q.toLowerCase() !== searchQuery.toLowerCase())
      .slice(0, 3);
    const semanticQuerySet = new Set<string>();
    if (req.hypotheticalCatalogText?.trim() && req.hypotheticalCatalogText.trim().length >= 8) {
      semanticQuerySet.add(req.hypotheticalCatalogText.trim());
    }
    for (const q of req.catalogSearchQueries ?? []) {
      const clean = q.trim();
      if (clean.length >= 2 && clean.toLowerCase() !== searchQuery.toLowerCase()) {
        semanticQuerySet.add(clean);
      }
    }
    for (const syn of expandQuerySynonymsForSearch(searchQuery, 2)) {
      if (syn.toLowerCase() !== searchQuery.toLowerCase()) semanticQuerySet.add(syn);
    }
    if (searchQuery.toLowerCase() !== req.rawText.trim().toLowerCase()) {
      semanticQuerySet.add(req.rawText.trim());
    }
    const extraSemanticQueries = semanticQuerySet.size > 0 ? [...semanticQuerySet].slice(0, 4) : undefined;

    const discovery = await this.retrieval.discover(scope.workspaceId, {
      query: searchQuery,
      lexicalQueries: lexicalQueries.length > 0 ? lexicalQueries : undefined,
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
    // AND verify canonical measurements printed directly in catalog titles/descriptions
    // (e.g., "Manual ABS Soap Dispenser Black 1000ML" where Excel put 1000ML in Product Name).
    const verifiedEntityIdsByPred: Array<Set<string>> = [];
    const allEvaluated: Map<string, ReturnType<typeof Object.assign>> = new Map();
    const analyzedDemand = analyzeRequestedDemand(searchQuery);

    const compareMeasureValue = (
      candVal: Decimal,
      operator: MeasurePredicate['operator'],
      targetVal: Decimal,
      maxVal: Decimal | null,
    ): boolean => {
      const tol = targetVal.abs().mul('0.01');
      switch (operator) {
        case '=':
          return candVal.minus(targetVal).abs().lte(tol);
        case '>=':
          return candVal.gte(targetVal);
        case '>':
          return candVal.gt(targetVal);
        case '<=':
          return candVal.lte(targetVal);
        case '<':
          return candVal.lt(targetVal);
        case 'between':
          return maxVal ? candVal.gte(targetVal) && candVal.lte(maxVal) : candVal.gte(targetVal);
        default:
          return false;
      }
    };

    const matchCandidateTitleMeasure = (
      cand: DiscoveryCandidate,
      mPred: MeasurePredicate,
    ): { rawValue: string; canonicalValue: string; canonicalUnit: string } | null => {
      const spec = BUILTIN_MEASURES[mPred.measureKey];
      if (!spec) return null;
      const targetCanonical = convertUnit(String(mPred.value), mPred.unit, spec.dimension);
      if (!targetCanonical) return null;
      const maxCanonical =
        mPred.maxValue != null
          ? convertUnit(String(mPred.maxValue), mPred.unit, spec.dimension)
          : null;
      const hay = [
        cand.title ?? '',
        ...(cand.facts ?? []).map((f) => `${f.valueText ?? ''} ${f.valueNumeric ?? ''}`),
        ...(cand.contentSnippets ?? []),
      ].join(' ');
      const pat =
        spec.dimension === 'volume'
          ? /(\d+(?:\.\d+)?)\s*(ml|milliliters?|millilitres?|cc|ltrs?|liters?|litres?|l|gal|gallons?|fl\s*oz|oz)\b(?!-[A-Za-z])/gi
          : spec.dimension === 'length'
            ? /(\d+(?:\.\d+)?)\s*(mm|cm|m|mtr|mtrs|meters?|metres?|ft|feet|foot|inch|inches)\b/gi
            : spec.dimension === 'sound'
              ? /(\d+(?:\.\d+)?)\s*(db|dba|db\(a\))\b/gi
              : null;
      if (!pat) return null;
      for (const m of hay.matchAll(pat)) {
        const rawVal = m[1];
        const rawUnit = m[2];
        if (
          rawUnit === 'l' &&
          /\s/.test(m[0].slice(m[0].indexOf(rawVal) + rawVal.length, m[0].lastIndexOf(rawUnit)))
        ) {
          continue;
        }
        const candCanonical = convertUnit(rawVal, rawUnit, spec.dimension);
        if (!candCanonical) continue;
        if (compareMeasureValue(candCanonical.value, mPred.operator, targetCanonical.value, maxCanonical?.value ?? null)) {
          return {
            rawValue: m[0].trim(),
            canonicalValue: candCanonical.value.toString(),
            canonicalUnit: candCanonical.canonicalUnit,
          };
        }
      }
      return null;
    };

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

      // Also verify discovery candidates whose title/specs explicitly state the canonical measurement
      // (only for verified-relevant sellable offerings; never relaxes strict duration/guarantee predicates).
      if (mp.field === 'capacity' || mp.field === 'opening_width' || mp.field === 'noise_level') {
        for (const cand of discovery.candidates) {
          if (!cand.entityId || okSet.has(cand.entityId) || !isSelectableCatalogKind(cand.entityKind)) continue;
          if (this.isExcluded(cand.entityId, cand.code ?? '', cand.title ?? '', req.exclusions)) continue;
          const relVerdict = verifyCandidateRelevance(analyzedDemand, cand);
          if (!relVerdict.accepted) continue;
          const titleHit = matchCandidateTitleMeasure(cand, mPred);
          if (titleHit) {
            okSet.add(cand.entityId);
            allEvaluated.set(`${cand.entityId}|${mp.field}`, {
              entityId: cand.entityId,
              code: cand.code ?? '',
              title: cand.title ?? '',
              fieldKey: mp.field,
              rawValue: titleHit.rawValue,
              canonicalValue: titleHit.canonicalValue,
              canonicalUnit: titleHit.canonicalUnit,
              reason: `Verified ${mp.field} (${titleHit.rawValue}) from catalog title/specification.`,
              evidenceId: cand.evidenceIds[0] ?? cand.entityId,
            });
          }
        }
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

    // For named quote requests, narrow surviving measure-verified candidates to exact/unique title matches
    // when discovery found a verified title match among them (preventing unrelated models sharing a threshold).
    const normTitleKey = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (req.intent === 'quote_workflow' && survivingIds.length > 1) {
      const targetNorm = normTitleKey(searchQuery);
      const exactTitleSurvivors = survivingIds.filter((id) => {
        const cand = discovery.candidates.find((c) => c.entityId === id);
        return cand?.title ? normTitleKey(cand.title) === targetNorm : false;
      });
      if (exactTitleSurvivors.length === 1) {
        survivingIds = exactTitleSurvivors;
      } else if (discovery.candidates.length > 0) {
        const discIds = new Set(discovery.candidates.map((c) => c.entityId).filter(Boolean));
        const inDisc = survivingIds.filter((id) => discIds.has(id));
        if (inDisc.length > 0) survivingIds = inDisc;
      }
    }

    // Apply explicit price ceiling & price range if present, and enforce relevance proof on quote_workflow
    const priceCeiling = req.hardPredicates.find((p) => p.kind === 'price_ceiling');
    const priceRange = req.hardPredicates.find((p) => p.kind === 'price_range');
    const allEligibleCandidates: StoredResultCandidate[] = [];
    for (const entityId of survivingIds) {
      const snap = await this.retrieval.getEntitySnapshot(scope.workspaceId, entityId, scope.effectiveAudience);
      if (!snap) continue;
      if (req.intent === 'quote_workflow' && isSelectableCatalogKind(snap.entity.entity_kind)) {
        const discCand = discovery.candidates.find((c) => c.entityId === entityId);
        const relCheck = verifyCandidateRelevance(
          analyzedDemand,
          discCand ?? {
            entityId: snap.entity.id,
            entityKind: snap.entity.entity_kind,
            code: snap.entity.entity_key,
            title: snap.entity.title,
            facts: snap.facts.map((f) => ({
              fieldKey: f.fieldKey,
              valueText: f.valueText,
              valueNumeric: f.valueNumeric,
              valueState: f.valueState,
            })),
            observations: snap.observations.map((o) => ({
              kind: o.kind,
              amount: o.amount,
              valueState: o.valueState,
            })),
          },
        );
        if (!relCheck.accepted) continue;
      }
      const priceObs = snap.observations.find((o) => o.kind === 'price' && (o.valueState === 'value' || o.valueState === 'zero' || o.valueState === 'known'));
      if (priceCeiling) {
        if (!priceObs?.amount) continue;
        const amt = new Decimal(priceObs.amount);
        const ceil = new Decimal(priceCeiling.value);
        const passes = priceCeiling.operator === '<' ? amt.lessThan(ceil) : amt.lessThanOrEqualTo(ceil);
        if (!passes) continue;
      }
      if (priceRange && priceRange.maxValue) {
        if (!priceObs?.amount) continue;
        const amt = new Decimal(priceObs.amount);
        if (amt.lessThan(priceRange.value) || amt.greaterThan(priceRange.maxValue)) continue;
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
        entityKind: snap.entity.entity_kind,
        code: snap.entity.entity_key,
        title: snap.entity.title,
        priceAmount: priceObs?.amount ?? null,
        currency: priceObs?.currency ?? null,
        basis: priceObs?.basis ?? null,
        sourceVersionId: snap.entity.source_version_id,
      });
      if (isSelectableCatalogKind(snap.entity.entity_kind)) {
        allEligibleCandidates.push({
          entityId: snap.entity.id,
          code: snap.entity.entity_key,
          title: snap.entity.title,
          entityKind: snap.entity.entity_kind,
          verified: true,
          reason: 'Verified measurement and catalog match',
          score: discovery.candidates.find((c) => c.entityId === entityId)?.score ?? 1,
          priceAmount: priceObs?.amount ?? null,
          currency: priceObs?.currency ?? null,
          basis: priceObs?.basis ?? null,
          evidenceId: priceObs?.evidenceId ?? snap.entity.id,
          sourceVersionId: snap.entity.source_version_id,
        });
      }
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
      allEligibleCandidates,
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

    // Strip numeric budget/price-ceiling phrases from the lexical search query so
    // FTS does not require "under" or "10,000" to appear literally in product chunks
    // (the price ceiling is enforced authoritatively on retrieved candidates below).
    const baseQuery = req.normalizedQuery?.trim() || req.rawText;
    const strippedBudget = baseQuery
      .replace(/\b(?:under|below|within|up\s*to|upto|max(?:imum)?|less\s+than|budget(?:\s+of)?)\s*(?:₹|rs\.?|inr|usd|\$|eur|€)?\s*[\d,]+(?:\.\d+)?\s*(?:k|lakh|lakhs|hazaar|hazar)?\b/gi, ' ')
      .replace(/(?:₹|rs\.?|inr|usd|\$)\s*[\d,]+(?:\.\d+)?\s*(?:k|lakh|lakhs|hazaar|hazar)?\s*(?:tak|ke\s+andar|se\s+kam)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // If AI #1 reasoned over the isolated workspace taxonomy that this indirect need has NO offering
    // in this organization's catalog, refuse to hallucinate unrelated items!
    if (req.isIndirectNeed && req.taxonomyMatchConfidence === 'none') {
      return {
        requirement: req,
        status: 'unverified',
        branchOutcomes: [
          {
            requirementId: req.id,
            route: 'capability',
            status: 'empty',
            candidates: 0,
            coverage: 'complete',
            duration: 0,
            safeError: null,
          },
        ],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [
          {
            requirementId: req.id,
            kind: 'no_verified_fit',
            message: `No matching product or service was found in your workspace catalog for "${req.rawText}".`,
            retryable: false,
          },
        ],
        clarification: null,
        actions: [],
        displayedItems: [],
        allEligibleCandidates: [],
        sourceVersions: [],
        recoveryReason: 'taxonomy_grounded_absence',
      };
    }

    const searchQuery = strippedBudget.length >= 2 ? strippedBudget : baseQuery;
    const lexicalQueries = (req.catalogSearchQueries ?? [])
      .map((q) => q.trim())
      .filter((q) => q.length >= 2 && q.toLowerCase() !== searchQuery.toLowerCase())
      .slice(0, 3);
    const semanticQuerySet = new Set<string>();
    if (req.hypotheticalCatalogText?.trim() && req.hypotheticalCatalogText.trim().length >= 8) {
      semanticQuerySet.add(req.hypotheticalCatalogText.trim());
    }
    for (const q of req.catalogSearchQueries ?? []) {
      const clean = q.trim();
      if (clean.length >= 2 && clean.toLowerCase() !== searchQuery.toLowerCase()) {
        semanticQuerySet.add(clean);
      }
    }
    for (const syn of expandQuerySynonymsForSearch(searchQuery, 2)) {
      if (syn.toLowerCase() !== searchQuery.toLowerCase()) semanticQuerySet.add(syn);
    }
    if (searchQuery.toLowerCase() !== req.rawText.trim().toLowerCase()) {
      semanticQuerySet.add(req.rawText.trim());
    }
    const extraSemanticQueries = semanticQuerySet.size > 0 ? [...semanticQuerySet].slice(0, 4) : undefined;

    const wantsSpareOrAccessory = /\b(spare|replacement\s*part|refill|cartridge|gasket|o-?ring|seal\s*kit|accessory|accessories|bracket|component)\b/i.test(req.rawText);

    const constraintSelectivity: 'low' | 'medium' | 'high' =
      req.hardPredicates.length >= 2 || req.exclusions.length >= 2
        ? 'high'
        : req.hardPredicates.length === 1 || req.exclusions.length === 1
          ? 'medium'
          : 'low';
    const countMatch = req.rawText.match(
      /\b(?:top|show(?:\s+me)?|list|give(?:\s+me)?|want|need|find|see)\s+(\d{1,3})\s+(?:distinct\s+|verified\s+|matching\s+)?(?:types?\s+of\s+|models?\s+of\s+|options?\s+for\s+)?(?:types?|models?|options?|items?|products?|services?|results?|[a-z]+)/i,
    );
    const parsedRequestedCount =
      req.requestedCount ?? (countMatch ? Math.min(100, Math.max(1, Number(countMatch[1]))) : null);
    // Keep visible page size independent of internal search depth:
    // - Explicit count (1, 2, 3, ..., 100) honored directly without clamping to 6!
    // - Open-ended discovery defaults to 10 rows per page.
    const PAGE_SIZE = parsedRequestedCount ?? 10;
    const pass1Budget = Math.min(200, Math.max(60, PAGE_SIZE * 3 + req.hardPredicates.length * 25));
    const pass2Budget = Math.min(300, Math.max(120, pass1Budget * 2));

    const runDiscoveryAndFilter = async (kBudget: number, categoryHint: string | null) => {
      const entityKinds =
        req.intent === 'company_info'
          ? ['company_profile', 'brand_block']
          : req.intent === 'policy_or_sla' || req.intent === 'support_troubleshooting'
            ? ['policy_clause', 'faq', 'playbook_step', 'reference_passage']
            : req.intent === 'offer_eligibility'
              ? ['offer', 'product_variant', 'service_offering']
              : ['product_variant', 'service_offering', 'product_family', 'offer'];
      const discovery = await this.retrieval.discover(scope.workspaceId, {
        query: searchQuery,
        lexicalQueries: lexicalQueries.length > 0 ? lexicalQueries : undefined,
        semanticQueries: extraSemanticQueries,
        projection: scope.effectiveAudience,
        categoryHint,
        entityKinds,
        constraintSelectivity,
        k: kBudget,
        disableSemantic: options?.disableSemantic,
        disableCapability: options?.disableCapability,
        asOf: scope.currentTime,
      });

      const nonExcluded = discovery.candidates.filter((c) => {
        if (this.isExcluded(c.entityId ?? '', c.code ?? '', c.title ?? '', req.exclusions)) return false;
        // Exclude offerings that explicitly exclude the matched capability!
        if (c.capabilities.some((cap) => cap.polarity === 'excludes')) return false;
        // Classify unpriced non-commercial spreadsheet metadata/summary rows (e.g. "Discount", "Subtotal", "Notes")
        // using source semantics: zero price observations, zero structured specs/facts, and non-offering commercial role.
        const hasAnyPriceObs = c.observations.some((o) => o.kind === 'price' && o.amount !== null);
        if (!hasAnyPriceObs && c.facts.length === 0 && c.capabilities.length === 0) {
          const titleClean = (c.title ?? '').trim().toLowerCase();
          const codeClean = (c.code ?? '').trim().toLowerCase();
          if (
            (!codeClean || titleClean === codeClean) &&
            /^(?:discount|discounts|subtotal|sub-total|grand\s+total|total|tax|gst|vat|shipping|freight|delivery|terms|conditions|note|notes|remarks|header|summary)$/i.test(
              titleClean,
            )
          ) {
            return false;
          }
        }
        return true;
      });

      const hasTaxonomyResolvedConcept = Boolean(
        req.isIndirectNeed &&
          (req.normalizedQuery?.trim() || (req.catalogSearchQueries?.length ?? 0) > 0) &&
          req.taxonomyMatchConfidence !== 'none',
      );
      const isOfferingSearch =
        req.intent === 'quote_workflow' ||
        req.intent === 'price_lookup' ||
        req.intent === 'general_lookup' ||
        req.intent === 'compare_options' ||
        req.intent === 'measure_filter' ||
        req.intent === 'offer_eligibility' ||
        (req.intent === 'capability_discovery' && hasTaxonomyResolvedConcept);
      const demandBasis = hasTaxonomyResolvedConcept
        ? (req.normalizedQuery?.trim() || req.catalogSearchQueries?.[0]?.trim() || searchQuery)
        : searchQuery;
      const analyzedDemand = isOfferingSearch ? analyzeRequestedDemand(demandBasis) : null;
      const altDemands = isOfferingSearch
        ? (req.catalogSearchQueries ?? [])
            .map((q) => q.trim())
            .filter((q) => q.length >= 2 && q.toLowerCase() !== demandBasis.toLowerCase())
            .slice(0, 3)
            .map((q) => analyzeRequestedDemand(q))
        : [];
      const compatibilityNotes: string[] = [];

      const relevanceMeta = new Map<string, { constraintScore: number; isPrimaryCompleteGoods: boolean }>();
      let filtered = nonExcluded.filter((c) => {
        // Strict shared relevance proof for offering searches: verifies head-item, inventory role,
        // mandatory qualifiers, opposing polarity, numeric spec thresholds, standalone vs combo/3-in-1 panel,
        // concealed body, closet vs basin, toilet vs towel, mounting-kit compatibility, and accounting-row exclusion!
        if (analyzedDemand && isSelectableCatalogKind(c.entityKind)) {
          const verdict = verifyCandidateRelevance(analyzedDemand, c);
          if (verdict.accepted) {
            if (c.entityId) {
              relevanceMeta.set(c.entityId, {
                constraintScore: verdict.constraintScore,
                isPrimaryCompleteGoods: verdict.isPrimaryCompleteGoods,
              });
            }
            return true;
          }
          const matchedAlt =
            !verdict.needsCompatibilityClarification &&
            verdict.reasonCode !== 'non_sellable_accounting_row' &&
            verdict.reasonCode !== 'role_mismatch' &&
            verdict.reasonCode !== 'polarity_mismatch_one_sided' &&
            verdict.reasonCode !== 'polarity_mismatch_dual_sided' &&
            verdict.reasonCode !== 'polarity_mismatch_wired' &&
            verdict.reasonCode !== 'spec_threshold_mismatch' &&
            verdict.reasonCode !== 'combo_or_recessed_panel_mismatch'
              ? altDemands
                  .map((alt) => verifyCandidateRelevance(alt, c))
                  .find((v): v is Extract<typeof v, { accepted: true }> => v.accepted)
              : undefined;
          if (!matchedAlt) {
            if (verdict.needsCompatibilityClarification) {
              compatibilityNotes.push(verdict.reason);
            }
            return false;
          }
          if (c.entityId) {
            relevanceMeta.set(c.entityId, {
              constraintScore: matchedAlt.constraintScore,
              isPrimaryCompleteGoods: matchedAlt.isPrimaryCompleteGoods,
            });
          }
          return true;
        }
        // Fallback role guard for capability_discovery / non-offering searches
        if (!wantsSpareOrAccessory) {
          const capRoles = c.capabilities.map((cap) => cap.role);
          const inferredRole = inferOfferingRole(c.entityKind ?? 'product_variant', `${c.title ?? ''} ${c.contentSnippets.join(' ')}`);
          const isSpareOnly =
            (capRoles.length > 0 && capRoles.every((r) => r === 'spare_part' || r === 'component')) ||
            (capRoles.length === 0 && (inferredRole === 'spare_part' || inferredRole === 'component'));
          if (isSpareOnly) return false;
        }
        return true;
      });
      // If the user explicitly asked to quote a named consumable/refill (e.g. "liquid soap" -> "Liquid Soap 5L Refill")
      // and the spare-part heuristic filtered out EVERY candidate, preserve candidates whose title matches all query tokens.
      if (filtered.length === 0 && nonExcluded.length > 0 && req.intent === 'quote_workflow' && compatibilityNotes.length === 0) {
        const qToks = searchQuery
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .split(' ')
          .filter((t) => t.length >= 2);
        const directMatches = nonExcluded.filter((c) => {
          const tLow = (c.title ?? '').toLowerCase();
          return qToks.length > 0 && qToks.every((tok) => tLow.includes(tok));
        });
        if (directMatches.length > 0) filtered = directMatches;
      }

      const priceCeiling = req.hardPredicates.find((p) => p.kind === 'price_ceiling');
      const evaluatedAll: Array<{
        cand: DiscoveryCandidate;
        verified: boolean;
        claims: Claim[];
        priceAmount: string | null;
        currency: string | null;
        basis: string | null;
        priceEvidenceId: string | null;
        constraintScore: number;
        isPrimaryCompleteGoods: boolean;
      }> = [];

      // Evaluate ALL candidates against hard predicates (e.g. priceCeiling) BEFORE slicing to page size 6!
      for (const cand of filtered) {
        const evaluated = this.evaluateCandidateAgainstPredicates(cand, req, priceCeiling, scope.currentTime);
        if (evaluated.rejected) continue;
        const pClaim = evaluated.claims.find((cl) => cl.field === 'price');
        const meta = cand.entityId ? relevanceMeta.get(cand.entityId) : undefined;
        evaluatedAll.push({
          cand,
          verified: evaluated.verified,
          claims: evaluated.claims,
          priceAmount: evaluated.resolvedPriceAmount,
          currency: pClaim?.currency ?? null,
          basis: pClaim?.basis ?? null,
          priceEvidenceId: pClaim?.evidenceRefs[0]?.evidenceId ?? cand.evidenceIds[0] ?? null,
          constraintScore: meta?.constraintScore ?? 0,
          isPrimaryCompleteGoods: meta?.isPrimaryCompleteGoods ?? true,
        });
      }

      // Rank verified matches first, then explicit polarity/spec constraint confirmation (e.g. dual-sided + 5X),
      // then primary Finish Goods ahead of noisy ERP Spare Parts rows, then lower-cost preference if requested,
      // preserving RRF order & stable entityId tie-break.
      const prefersLowerCost =
        req.preferences.some((p) => p.kind === 'price' && p.value === 'lower') ||
        /\b(budget\s+kam|cheaper|sasta|low\s+budget|affordable|economical)\b/i.test(req.rawText);
      evaluatedAll.sort((a, b) => {
        if (a.verified !== b.verified) return a.verified ? -1 : 1;
        if (b.constraintScore !== a.constraintScore) return b.constraintScore - a.constraintScore;
        if (a.isPrimaryCompleteGoods !== b.isPrimaryCompleteGoods) return a.isPrimaryCompleteGoods ? -1 : 1;
        if (prefersLowerCost && a.priceAmount && b.priceAmount) {
          const cmp = new Decimal(a.priceAmount).comparedTo(new Decimal(b.priceAmount));
          if (cmp !== 0) return cmp;
        }
        if (b.cand.score !== a.cand.score) return b.cand.score - a.cand.score;
        return (a.cand.entityId ?? '').localeCompare(b.cand.entityId ?? '');
      });

      return { discovery, evaluatedAll, compatibilityNotes };
    };

    let { discovery, evaluatedAll, compatibilityNotes } = await runDiscoveryAndFilter(pass1Budget, req.categoryHint ?? null);
    let recoveryReason = discovery.recoveryReason;

    // Widened recovery pass: if pass 1 returned weak verified coverage (e.g. hard filters eliminated candidates or fewer than requestedCount), widen candidate depth & relax inferred category without ever relaxing hard constraints!
    const verifiedCount1 = evaluatedAll.filter((e) => e.verified).length;
    if (
      (verifiedCount1 === 0 || (parsedRequestedCount && verifiedCount1 < parsedRequestedCount)) &&
      (discovery.candidates.length > 0 || req.categoryHint)
    ) {
      const widened = await runDiscoveryAndFilter(pass2Budget, null);
      if (widened.evaluatedAll.length > evaluatedAll.length || widened.evaluatedAll.filter((e) => e.verified).length > verifiedCount1) {
        discovery = widened.discovery;
        evaluatedAll = widened.evaluatedAll;
        compatibilityNotes = widened.compatibilityNotes;
        recoveryReason = 'widened_after_constraint_filtering';
      } else if (compatibilityNotes.length === 0 && widened.compatibilityNotes.length > 0) {
        compatibilityNotes = widened.compatibilityNotes;
      }
    }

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

    // For named quote_workflow discovery, narrow to exact normalized title/code match when unique
    // so an exact offering request never gets padded with unrelated catalog neighbors!
    if (req.intent === 'quote_workflow' && evaluatedAll.length > 1) {
      const normKey = (s: string) =>
        s
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      const targetNorm = normKey(searchQuery);
      const targetTokens = targetNorm.split(' ').filter((t) => t.length >= 2);
      const exactTitleHits = evaluatedAll.filter(
        (e) =>
          e.verified &&
          ((e.cand.title && normKey(e.cand.title) === targetNorm) ||
            (e.cand.code && normKey(e.cand.code) === targetNorm)),
      );
      if (exactTitleHits.length === 1) {
        evaluatedAll = exactTitleHits;
      } else if (targetTokens.length >= 2) {
        const allTokenHits = evaluatedAll.filter((e) => {
          if (!e.verified || !e.cand.title) return false;
          const candNorm = normKey(e.cand.title);
          return targetTokens.every((tok) => candNorm.includes(tok));
        });
        if (allTokenHits.length === 1) {
          evaluatedAll = allTokenHits;
        }
      }
    }

    // Build full eligible list ONLY from genuinely selectable catalog offerings (never company_profile / policy / FAQ!)
    const allEligibleCandidates: StoredResultCandidate[] = evaluatedAll
      .filter((e) => Boolean(e.cand.entityId && e.cand.code && e.cand.title && isSelectableCatalogKind(e.cand.entityKind)))
      .map((e) => ({
        entityId: e.cand.entityId!,
        code: e.cand.code!,
        title: e.cand.title!,
        entityKind: e.cand.entityKind!,
        verified: e.verified,
        reason: e.claims[0]?.reason ?? null,
        score: e.cand.score,
        priceAmount: e.priceAmount,
        currency: e.currency,
        basis: e.basis,
        evidenceId: e.priceEvidenceId,
        sourceVersionId: e.cand.sourceVersionId,
      }));

    for (const item of evaluatedAll.slice(0, PAGE_SIZE)) {
      if (item.verified) {
        supportedClaims.push(...item.claims);
      } else {
        conditionalClaims.push(...item.claims);
      }
      if (item.cand.entityId && item.cand.code && item.cand.title && isSelectableCatalogKind(item.cand.entityKind)) {
        displayedItems.push({
          entityId: item.cand.entityId,
          entityKind: item.cand.entityKind ?? undefined,
          code: item.cand.code,
          title: item.cand.title,
          priceAmount: item.priceAmount,
          currency: item.currency,
          basis: item.basis,
          sourceVersionId: item.cand.sourceVersionId,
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

    let explicitClarification: string | null = null;
    if (supportedClaims.length === 0) {
      if (compatibilityNotes.length > 0) {
        explicitClarification = `Please confirm model compatibility for "${req.rawText}" — only model-specific mounting accessories were found in the catalog.`;
        gaps.push({
          requirementId: req.id,
          kind: 'compatibility_unverified',
          message: compatibilityNotes[0],
          retryable: false,
        });
      } else {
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
    }

    return {
      requirement: req,
      status: supportedClaims.length > 0 && !discovery.degraded ? 'verified' : supportedClaims.length > 0 || conditionalClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes,
      supportedClaims,
      conditionalClaims,
      gaps,
      clarification: explicitClarification,
      actions: discovery.degraded ? [{ kind: 'retry_requirement', label: 'Retry semantic search', targetId: req.id }] : [],
      displayedItems,
      allEligibleCandidates,
      sourceVersions: discovery.sourceVersions,
      recoveryReason,
    };
  }

  /* ------------------------------ 7. Inclusion / Accessories Check (A06) */

  private async verifyInclusionCheck(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Checking included accessories and box contents', { requirementId: req.id });
    const started = Date.now();
    const ref = req.entityRefs.find((e) => e.kind !== 'document_ref');
    if (!ref) {
      return this.verifyDiscovery(scope, req, onProgress);
    }

    let entityId = ref.resolvedEntityId ?? null;
    if (!entityId) {
      const resolved = await this.retrieval.resolve(scope.workspaceId, ref.raw, scope.effectiveAudience);
      entityId = resolved[0]?.id ?? null;
    }
    const snap = entityId
      ? await this.retrieval.getEntitySnapshot(scope.workspaceId, entityId, scope.effectiveAudience)
      : null;

    const branch: BranchOutcome = {
      requirementId: req.id,
      route: 'exact',
      status: snap ? 'ok' : 'empty',
      candidates: snap ? 1 : 0,
      coverage: 'complete',
      duration: Date.now() - started,
      safeError: null,
    };

    if (!snap) {
      return {
        requirement: req,
        status: 'unverified',
        branchOutcomes: [branch],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [
          {
            requirementId: req.id,
            kind: 'scoped_exact_absence',
            message: `Could not find active record "${ref.raw}" to verify included contents.`,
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

    // Extract keywords from the inclusion question (e.g., "connecting hoses")
    const stop = new Set(['are', 'is', 'the', 'and', 'aur', 'kya', 'hain', 'hai', 'included', 'include', 'comes', 'with', 'box', 'in']);
    const keywords = req.rawText
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !stop.has(w) && w !== snap.entity.entity_key.toLowerCase());

    const matchingFacts = snap.facts.filter((f) => {
      const hay = `${f.fieldKey} ${f.valueText ?? ''}`.toLowerCase();
      return (
        /(includ|accessor|box_content|package_content|hose|kit|scope|in_box)/i.test(hay) ||
        (keywords.length > 0 && keywords.some((kw) => hay.includes(kw)))
      );
    });

    if (matchingFacts.length > 0) {
      return {
        requirement: req,
        status: 'verified',
        branchOutcomes: [branch],
        supportedClaims: matchingFacts.slice(0, 3).map((f) => ({
          requirementId: req.id,
          subjectId: snap.entity.id,
          subjectCode: snap.entity.entity_key,
          subjectTitle: snap.entity.title,
          field: f.fieldKey,
          typedValue: f.valueText ?? f.valueNumeric ?? 'Recorded',
          unit: f.unit,
          verdict: 'supported',
          evidenceRefs: [evRef(f.evidenceId, { entityId: snap.entity.id, sourceVersionId: snap.entity.source_version_id })],
        })),
        conditionalClaims: [],
        gaps: [],
        clarification: null,
        actions: [],
        displayedItems: [{ entityId: snap.entity.id, code: snap.entity.entity_key, title: snap.entity.title }],
        sourceVersions: [snap.entity.source_version_id],
        recoveryReason: null,
      };
    }

    const askedItem = keywords.length > 0 ? keywords.join(' ') : 'accessories / box contents';
    return {
      requirement: req,
      status: 'unverified',
      branchOutcomes: [branch],
      supportedClaims: [],
      conditionalClaims: [],
      gaps: [
        {
          requirementId: req.id,
          kind: 'identity_found_fact_missing',
          message: `Published records for ${snap.entity.entity_key} (${snap.entity.title}) do not specify whether ${askedItem} are included.`,
          retryable: false,
        },
      ],
      clarification: `Would you like us to confirm whether ${askedItem} are included with ${snap.entity.entity_key}, or quote ${snap.entity.entity_key} on its own?`,
      actions: [{ kind: 'clarify', label: 'Confirm inclusions' }],
      displayedItems: [{ entityId: snap.entity.id, code: snap.entity.entity_key, title: snap.entity.title }],
      sourceVersions: [snap.entity.source_version_id],
      recoveryReason: null,
    };
  }

  /* ------------------------------ 8. Service Subtotal & Unknown Tax (A11) */

  private async verifyServiceEstimate(
    scope: TrustedScope,
    req: Requirement,
    onProgress: ProgressCallback,
  ): Promise<RequirementExecutionResult> {
    await onProgress('Checking service rate cards, availability, and tax rules', { requirementId: req.id });
    const started = Date.now();
    const hours = req.quantity ? new Decimal(req.quantity) : null;

    const [discovery, taxSettings] = await Promise.all([
      this.retrieval.discover(scope.workspaceId, {
        query: req.normalizedQuery?.trim() || req.rawText,
        projection: scope.effectiveAudience,
        categoryHint: 'products-services',
        entityKinds: ['service_offering'],
        k: 12,
        asOf: scope.currentTime,
      }),
      this.pricing.getTaxSettings(scope.workspaceId),
    ]);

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
    const gaps: TurnGap[] = [];
    const displayedItems: Omit<DisplayedItemMemory, 'ordinal' | 'turnId'>[] = [];

    const serviceCand = discovery.candidates.find((c) => c.entityKind === 'service_offering') ?? discovery.candidates[0];
    if (!serviceCand || !serviceCand.entityId) {
      gaps.push({
        requirementId: req.id,
        kind: 'no_verified_fit',
        message: 'No active service offering matched your request in the published catalog.',
        retryable: false,
      });
      return {
        requirement: req,
        status: 'unverified',
        branchOutcomes,
        supportedClaims,
        conditionalClaims: [],
        gaps,
        clarification: 'Which specific service from your rate card should be estimated?',
        actions: [],
        displayedItems,
        sourceVersions: discovery.sourceVersions,
        recoveryReason: null,
      };
    }

    const pOutcome = selectEligiblePriceObservations(
      serviceCand.observations
        .filter((o) => o.kind === 'price')
        .map((o) => ({
          valueState: o.valueState,
          amount: o.amount,
          currency: o.currency,
          basis: o.basis,
          priceListScope: o.scope,
          minQuantity: o.minQuantity,
          validFrom: o.validFrom,
          validTo: o.validTo,
          observedAt: o.observedAt,
          evidenceId: o.evidenceId,
        })),
      {
        asOfMs: new Date(scope.currentTime).getTime(),
        requestedQty: hours,
        requestedBasis: 'hourly',
      },
    );

    if (pOutcome.status === 'resolved') {
      const unitRate = formatMoney(pOutcome.effectiveAmount, pOutcome.chosen.currency, pOutcome.chosen.basis);
      const labourSubtotal =
        hours && pOutcome.effectiveAmount
          ? new Decimal(pOutcome.effectiveAmount).times(hours).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
          : null;
      supportedClaims.push({
        requirementId: req.id,
        subjectId: serviceCand.entityId,
        subjectCode: serviceCand.code,
        subjectTitle: serviceCand.title,
        field: 'service_labour_subtotal',
        typedValue: labourSubtotal
          ? `${formatMoney(labourSubtotal, pOutcome.chosen.currency)} labour subtotal (${hours?.toString()} hrs × ${unitRate}, standard rate only)`
          : unitRate,
        unit: pOutcome.chosen.basis,
        currency: pOutcome.chosen.currency,
        basis: pOutcome.chosen.basis,
        verdict: 'supported',
        reason: 'Applies only if standard hourly rate covers the requested time window; excludes unconfirmed surcharges/tax.',
        evidenceRefs: [evRef(pOutcome.chosen.evidenceId, { entityId: serviceCand.entityId, observedAt: pOutcome.chosen.observedAt })],
      });
      displayedItems.push({
        entityId: serviceCand.entityId,
        entityKind: 'service_offering',
        code: serviceCand.code ?? serviceCand.entityId,
        title: serviceCand.title ?? 'Service',
        priceAmount: pOutcome.effectiveAmount,
        currency: pOutcome.chosen.currency,
        basis: pOutcome.chosen.basis,
      });
    } else {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: `No eligible hourly rate is published for ${serviceCand.title ?? serviceCand.code}.`,
        retryable: false,
      });
    }

    const asksWeekend = /\b(weekend|saturday|sunday|holiday|after[\s-]?hours)\b/i.test(req.rawText);
    if (asksWeekend) {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: 'Weekend slot availability and any weekend surcharge are not verified in published schedules.',
        retryable: false,
      });
    }
    if (!taxSettings.configured || taxSettings.defaultRate === null) {
      gaps.push({
        requirementId: req.id,
        kind: 'identity_found_fact_missing',
        message: 'Workspace GST/tax rate is not configured, so tax and grand total remain unconfirmed.',
        retryable: false,
      });
    }

    const clarification = asksWeekend
      ? 'Should we check weekday availability or confirm whether weekend rates and GST apply before preparing a quote review?'
      : !taxSettings.configured
        ? 'Please confirm the applicable tax/GST rule before generating a quote review.'
        : null;

    return {
      requirement: req,
      status: supportedClaims.length > 0 && gaps.length === 0 ? 'verified' : supportedClaims.length > 0 ? 'partial' : 'unverified',
      branchOutcomes: [
        ...branchOutcomes,
        { requirementId: req.id, route: 'typed_sql', status: 'ok', candidates: supportedClaims.length, coverage: 'complete', duration: Date.now() - started, safeError: null },
      ],
      supportedClaims,
      conditionalClaims: [],
      gaps,
      clarification,
      actions: [],
      displayedItems,
      sourceVersions: discovery.sourceVersions,
      recoveryReason: null,
    };
  }

  private evaluateCandidateAgainstPredicates(
    cand: DiscoveryCandidate,
    req: Requirement,
    priceCeiling: HardPredicate | undefined,
    currentTime: string = new Date().toISOString(),
  ): { rejected: boolean; verified: boolean; claims: Claim[]; resolvedPriceAmount: string | null } {
    const claims: Claim[] = [];
    let verified = true;

    // Resolve eligible price through the SINGLE authoritative commercial selector (A03)!
    const priceCandidates: PriceObservationCandidate[] = cand.observations
      .filter((o) => o.kind === 'price')
      .map((o) => ({
        valueState: o.valueState,
        amount: o.amount,
        currency: o.currency,
        basis: o.basis,
        priceListScope: o.scope,
        minQuantity: o.minQuantity,
        validFrom: o.validFrom,
        validTo: o.validTo,
        observedAt: o.observedAt,
        evidenceId: o.evidenceId,
      }));
    const priceOutcome = selectEligiblePriceObservations(priceCandidates, {
      asOfMs: new Date(currentTime).getTime(),
      requestedQty: req.quantity ? new Decimal(req.quantity) : null,
      buyerScope: req.buyerScope ?? null,
    });
    const resolvedPrice = priceOutcome.status === 'resolved' ? priceOutcome : null;
    const resolvedPriceAmount = resolvedPrice?.effectiveAmount ?? null;

    // Price ceiling & price range check (applied to ALL eligible candidates before slicing to visible page!)
    if (priceCeiling) {
      if (resolvedPriceAmount !== null) {
        const amt = new Decimal(resolvedPriceAmount);
        const ceil = new Decimal(priceCeiling.value);
        const ok = priceCeiling.operator === '<' ? amt.lessThan(ceil) : amt.lessThanOrEqualTo(ceil);
        if (!ok) return { rejected: true, verified: false, claims: [], resolvedPriceAmount };
      } else {
        // Unknown or ineligible price under an explicit ceiling -> conditional, never verified!
        verified = false;
      }
    }
    const priceRange = req.hardPredicates.find((p) => p.kind === 'price_range');
    if (priceRange && priceRange.maxValue) {
      if (resolvedPriceAmount !== null) {
        const amt = new Decimal(resolvedPriceAmount);
        if (amt.lessThan(priceRange.value) || amt.greaterThan(priceRange.maxValue)) {
          return { rejected: true, verified: false, claims: [], resolvedPriceAmount };
        }
      } else {
        verified = false;
      }
    }

    // Hard measure predicates (Phase 4): verify continuous duration (rejecting battery-swap /
    // standby / unsupported up-to maximums) and physical dimensions (e.g. 2 metre opening_width)
    // so failing top candidates are skipped in favor of the next viable verified candidate!
    const measurePreds = req.hardPredicates.filter((p) => p.kind === 'measure');
    for (const pred of measurePreds) {
      const spec = BUILTIN_MEASURES[pred.field];
      if (!spec) continue;
      const matchingFacts = cand.facts.filter((f) => {
        const keyLow = f.fieldKey.toLowerCase();
        if (keyLow === pred.field.toLowerCase() || keyLow.endsWith(`.${pred.field.toLowerCase()}`)) return true;
        return spec.fieldAliases.some((re) => re.test(f.fieldKey));
      });

      const combinedSnippets = `${cand.title ?? ''} ${cand.contentSnippets.join(' ')} ${matchingFacts.map((f) => f.valueText ?? '').join(' ')}`;
      if (pred.requiresContinuous) {
        const isBatterySwapOrStandbyOnly =
          /\b(?:battery\s+swap|spare\s+batter(?:y|ies)|swappable\s+batter(?:y|ies)|standby\s+(?:only|time|duration)|with\s+\d+\s+batter(?:y|ies))\b/i.test(
            combinedSnippets,
          ) && !/\b(?:continuous|non-?stop|single\s+charge)\s+(?:flight|airborne|endurance|operation)\b/i.test(combinedSnippets);
        if (isBatterySwapOrStandbyOnly) {
          return { rejected: true, verified: false, claims: [], resolvedPriceAmount };
        }
      }

      if (matchingFacts.length === 0) {
        // No measured evidence for a hard measure constraint -> cannot mark verified!
        verified = false;
        continue;
      }

      const measurePredicate: MeasurePredicate = {
        measureKey: pred.field,
        operator: pred.operator === 'in' || pred.operator === 'contains' ? '>=' : pred.operator,
        value: Number(pred.value),
        unit: pred.unit ?? spec.canonicalUnit,
        requiresContinuous: pred.requiresContinuous,
      };
      let anyVerified = false;
      let anyConditional = false;
      let allRejected = true;
      for (const mf of matchingFacts) {
        const evalRes = evaluateMeasureFact(
          {
            entityId: cand.entityId ?? '',
            code: cand.code ?? '',
            title: cand.title ?? '',
            fieldKey: mf.fieldKey,
            header: [],
            raw: mf.valueText ?? mf.valueNumeric ?? null,
            valueNumeric: mf.valueNumeric,
            rangeMin: mf.rangeMin,
            rangeMax: mf.rangeMax,
            unit: mf.unit,
            valueState: mf.valueState,
            qualifier: null,
            conditions: {},
            evidenceId: mf.evidenceId,
          },
          measurePredicate,
          spec,
        );
        if (evalRes.verdict === 'verified') {
          anyVerified = true;
          allRejected = false;
        } else if (
          evalRes.verdict === 'upper_bound_only' ||
          evalRes.verdict === 'lower_bound_only' ||
          evalRes.verdict === 'typical_only' ||
          evalRes.verdict === 'partial_range'
        ) {
          anyConditional = true;
          allRejected = false;
        } else if (evalRes.verdict === 'unknown' || evalRes.verdict === 'different_measure') {
          allRejected = false;
        }
      }
      if (allRejected) {
        return { rejected: true, verified: false, claims: [], resolvedPriceAmount };
      }
      if (!anyVerified && anyConditional) {
        verified = false;
      } else if (!anyVerified) {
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
        entityKind: cand.entityKind,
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
    } else if (
      req.intent === 'capability_discovery' &&
      !cand.routes.exact &&
      !cand.routes.lexical &&
      !(req.isIndirectNeed && (req.taxonomyMatchConfidence === 'high' || req.taxonomyMatchConfidence === 'medium'))
    ) {
      // Unverified semantic-only hit without approved capability, lexical match, or taxonomy-grounded HyDE verification stays conditional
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
        entityKind: cand.entityKind,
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

    if (resolvedPrice) {
      claims.push({
        requirementId: req.id,
        subjectId: cand.entityId,
        subjectCode: cand.code,
        subjectTitle: cand.title,
        entityKind: cand.entityKind,
        field: 'price',
        typedValue: formatMoney(resolvedPrice.effectiveAmount, resolvedPrice.chosen.currency, resolvedPrice.chosen.basis),
        unit: resolvedPrice.chosen.basis,
        currency: resolvedPrice.chosen.currency,
        basis: resolvedPrice.chosen.basis,
        verdict: verified ? 'supported' : 'conditional',
        evidenceRefs: [
          evRef(resolvedPrice.chosen.evidenceId, {
            entityId: cand.entityId,
            sourceId: cand.sourceId,
            sourceVersionId: cand.sourceVersionId,
            observedAt: resolvedPrice.chosen.observedAt,
            visibility: cand.visibility ?? 'buyer_facing',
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

    return { rejected: false, verified, claims, resolvedPriceAmount };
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
