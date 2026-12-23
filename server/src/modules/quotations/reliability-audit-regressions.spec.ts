/**
 * Phase 0 → Phase 8 Deterministic Audit Regressions
 *
 * Covers:
 *  - Phase 1: HD-111 -> HD-222 silent substitution prevention, explicit acceptance binding,
 *    re-check of hard specs/price/stock on replacement & quantity edits
 *  - Phase 2: Full-message extraction (buyer, placeholder GSTIN XXXXXXXX, address, bare counts
 *    "10 AC-2000" / "10 × AC-2000", dimensional filter "2 metre" vs count, freight ₹3,000,
 *    quote-namespace commands "Show QT-1001 again" & "Increase first product quantity to 15")
 *  - Phase 5: Typed freight math (10 × ₹1,000 + ₹3,000 = ₹13,000; included = ₹10,000; unresolved blocks),
 *    restricted price scope enforcement (`dealer_net` not treated as public)
 *  - Phase 6: Truthful lifecycle watermark (unissued draft & pending approval carry DRAFT watermark;
 *    only issued removes it)
 */
import { describe, expect, it, vi } from 'vitest';
import { QuotationsService } from './services/quotations.service.js';
import {
  extractQuoteDocumentRef,
  extractQuoteEditCommand,
  isAttachmentSummaryRequest,
  isPlaceholderTaxId,
  RequestParserService,
} from '../conversations/services/request-parser.service.js';
import { validateImageBuffer } from '../conversations/services/conversation-attachment.service.js';
import { resolveGstSupplyType } from '../customers/dto/customers.contracts.js';
import { RfqParserService } from '../rfq/services/rfq-parser.service.js';
import {
  computeCommercialTotals,
  selectEligiblePriceObservations,
} from '../pricing/dto/pricing.contracts.js';
import { renderQuoteDocumentHtml } from './templates/template-registry.js';
import type { QuoteDocument } from './templates/quote-document.model.js';

function extractSql(node: unknown): { text: string; params: unknown[] } {
  const params: unknown[] = [];
  const walk = (n: unknown): string => {
    if (n === undefined) return '';
    if (n === null) {
      params.push(null);
      return '$p';
    }
    if (typeof n !== 'object') {
      params.push(n);
      return '$p';
    }
    const obj = n as { value?: unknown[]; queryChunks?: unknown[] };
    if (Array.isArray(obj.value)) return obj.value.map(String).join('');
    if (Array.isArray(obj.queryChunks)) return obj.queryChunks.map(walk).join('');
    params.push(n);
    return '$p';
  };
  return { text: walk(node).trim(), params };
}

describe('Phase 0–6 Reliability Audit Regressions', () => {
  it('Phase 1 (HD-111 -> HD-222): never promotes an unaccepted RFQ substitution candidate into a verified quote line or READY_FOR_REVIEW', async () => {
    const wsId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const rfqJobId = '33333333-3333-4333-8333-333333333333';
    const rfqLineId = '44444444-4444-4444-8444-444444444444';
    const hd222Id = '55555555-5555-4555-8555-555555555555';
    const reviewId = '66666666-6666-4666-8666-666666666666';

    let savedReviewRow: Record<string, unknown> | null = null;
    const savedLines: Array<Record<string, unknown>> = [];

    const fakeTx = {
      execute: vi.fn(async (queryNode: unknown) => {
        const { text, params } = extractSql(queryNode);
        const low = text.toLowerCase();

        if (low.includes('from rfq_jobs') && low.includes('created_by')) {
          return { rows: [{ created_by: userId }] };
        }
        if (low.includes('from rfq_lines l') && low.includes('left join latest r')) {
          // Worker proposed HD-222 for requested HD-111 under clarification_needed!
          return {
            rows: [
              {
                line_id: rfqLineId,
                line_ordinal: 1,
                raw_text: 'HD-111 Stainless Steel Hand Dryer 2000W, qty 5',
                extracted_code: 'HD-111',
                extracted_description: 'HD-111 Stainless Steel Hand Dryer 2000W',
                quantity: '5',
                unit: 'pcs',
                shared_heading: 'Washroom Section',
                conditions: {},
                source_coordinates: { lineKey: 'r1' },
                result_revision: 1,
                result_status: 'clarification_needed',
                route_used: 'description_fallback_for_unknown_code',
                verdict: 'unknown_code_suggested_alternative',
                missing_data: ['unknown_explicit_code'],
                next_action: 'Code "HD-111" not found; confirm suggested alternative HD-222',
                evidence_refs: [{ evidenceId: 'ev-hd222-1' }],
                candidates: [{ entityId: hd222Id, code: 'HD-222', title: 'Hand Dryer 222 (1800W)', score: 0.78 }],
                candidate_entity_id: hd222Id,
                candidate_code: 'HD-222',
                candidate_title: 'Hand Dryer 222 (1800W)',
                entity_kind: 'product_variant',
                commercial_summary: {
                  unitPrice: '4500',
                  currency: 'INR',
                  basis: 'per_unit',
                  requestedUnknownCode: 'HD-111',
                  suggestedAlternative: true,
                },
              },
            ],
          };
        }
        if (low.includes('insert into quote_reviews')) {
          const safeJson = (v: unknown, fallback: unknown) => {
            if (typeof v !== 'string') return fallback;
            try {
              return JSON.parse(v);
            } catch {
              return fallback;
            }
          };
          const jsonParams = params.filter((p): p is string => typeof p === 'string' && (p.startsWith('{') || p.startsWith('[')));
          const statusVal = params.find((p) => p === 'READY_FOR_REVIEW' || p === 'AWAITING_DECISIONS');
          savedReviewRow = {
            id: reviewId,
            thread_id: null,
            rfq_job_id: rfqJobId,
            buyer_name: null,
            buyer_scope: null,
            effective_audience: 'buyer',
            currency: 'INR',
            status: statusVal ?? 'AWAITING_DECISIONS',
            revision: 1,
            tax_settings_snapshot: safeJson(jsonParams[0], {}),
            terms_json: safeJson(jsonParams[1], {}),
            unresolved_decisions: safeJson(jsonParams[2], []),
            totals_json: safeJson(jsonParams[3], {}),
            dependency_versions: safeJson(jsonParams[4], {}),
            template_id: '01-executive-letter',
            template_version: '1.0.0',
            template_selection_reason: null,
            template_selection_mode: 'auto',
            seller_logo_asset_id: null,
            seller_logo_skipped: false,
            buyer_details_json: safeJson(jsonParams[5], {}),
            locale: 'en-IN',
            created_by: userId,
            updated_by: userId,
            cancelled_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          return { rows: [{ id: reviewId }] };
        }
        if (low.includes('insert into quote_review_lines')) {
          if (low.includes('jsonb_to_recordset')) {
            const jsonStr = params.find((p): p is string => typeof p === 'string' && p.startsWith('['));
            const batch = jsonStr ? (JSON.parse(jsonStr) as Array<Record<string, unknown>>) : [];
            for (const row of batch) {
              savedLines.push({
                id: `77777777-7777-4777-8777-${String(savedLines.length + 1).padStart(12, '0')}`,
                ...row,
                metadata_json: row.metadata_json ?? {},
              });
            }
            return { rows: [] };
          }
          savedLines.push({
            id: `77777777-7777-4777-8777-${String(savedLines.length + 1).padStart(12, '0')}`,
            ordinal: params[2],
            requirement_text: params[3],
            rfq_line_id: params[4],
            entity_id: params[5],
            item_code: params[6],
            item_title: params[7],
            item_kind: params[8],
            requested_quantity: params[9],
            quoted_quantity: params[10],
            unit: params[11],
            billing_basis: params[12],
            unit_price: params[13],
            currency: params[14],
            discount_pct: params[15],
            line_subtotal: params[16],
            stock_status: params[17],
            stock_observation_id: params[18],
            stock_basis: params[19],
            stock_is_stale: params[20],
            stock_verified_at: params[21],
            location: params[22],
            site_name: params[23],
            shortfall_resolution: params[24],
            unit_conflict_reason: params[25],
            price_evidence_id: params[26],
            source_version_id: params[27],
            excluded: params[28],
            excluded_acknowledged: params[29],
            override_reason: params[30],
            gap_reason: params[31],
            status: params[params.length - 2],
            metadata_json:
              typeof params[params.length - 1] === 'string'
                ? JSON.parse(String(params[params.length - 1]))
                : (params[params.length - 1] ?? {}),
          });
          return { rows: [] };
        }
        if (low.includes('from quote_reviews where')) {
          return { rows: savedReviewRow ? [savedReviewRow] : [] };
        }
        if (low.includes('from quote_review_lines')) {
          return { rows: savedLines };
        }
        if (low.includes('from workspaces where id =')) {
          return { rows: [{ name: 'Acme Test Corp' }] };
        }
        return { rows: [] };
      }),
    };

    const fakeDb = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
    };

    // HD-222 has a valid catalog price AND plenty of sellable stock!
    const fakePricing = {
      getTaxSettings: vi.fn(async () => ({
        configured: true,
        taxMode: 'gst',
        defaultRate: '0',
        taxLabel: 'Zero Tax',
        taxInclusive: false,
        defaultCurrency: 'INR',
        approvalThresholdAmount: null,
        requireManagerApproval: false,
        enforceSeparationOfDuties: true,
        revision: 1,
      })),
      getStockSnapshotsBulk: vi.fn(async () => [
        {
          entityId: hd222Id,
          location: 'default',
          availableQuantity: '50',
          unit: 'pcs',
          basis: 'available_to_sell',
          sourceKind: 'catalog_import',
          verifiedAt: new Date().toISOString(),
          freshnessHours: 24,
          isStale: false,
          observationId: 'obs-hd222',
          revision: 1,
          erpConflictFlagged: false,
          erpAuthoritativeQuantity: null,
        },
      ]),
      resolveEntityPrice: vi.fn(async (_ws: string, input: { entityId: string }) => {
        if (input.entityId !== hd222Id) return { status: 'missing', entity: null };
        return {
          status: 'resolved',
          entity: {
            entityId: hd222Id,
            code: 'HD-222',
            title: 'Hand Dryer 222 (1800W)',
            kind: 'product_variant',
            sourceVersionId: 'sv-hd222',
          },
          effectiveAmount: '4500',
          chosen: {
            currency: 'INR',
            basis: 'per_unit',
            evidenceId: 'ev-price-hd222',
          },
        };
      }),
      resolveEntityPricesBulk: vi.fn(async (_ws: string, input: { items: Array<{ entityId: string }> }) =>
        input.items.map((it) =>
          it.entityId === hd222Id
            ? {
                entityId: hd222Id,
                status: 'resolved',
                entity: {
                  entityId: hd222Id,
                  code: 'HD-222',
                  title: 'Hand Dryer 222 (1800W)',
                  kind: 'product_variant',
                  sourceVersionId: 'sv-hd222',
                },
                effectiveAmount: '4500',
                chosen: {
                  currency: 'INR',
                  basis: 'per_unit',
                  evidenceId: 'ev-price-hd222',
                },
              }
            : { entityId: it.entityId, status: 'missing', entity: null },
        ),
      ),
    };

    const svc = new QuotationsService(
      fakeDb as never,
      fakePricing as never,
      {} as never,
      {} as never,
      {} as never,
      { resolveSellerLogo: vi.fn(async () => ({ status: 'absent' })) } as never,
    );

    const review = await svc.createReview(wsId, userId, 'buyer', {
      rfqJobId,
      audience: 'buyer',
    });

    // MUST NOT silently promote HD-222 into an accepted/verified line or READY_FOR_REVIEW!
    expect(review.status).toBe('AWAITING_DECISIONS');
    expect(review.unresolvedDecisions.some((d) => d.severity === 'blocking')).toBe(true);
    expect(review.lines[0].entityId).toBeNull();
    expect(review.lines[0].status).not.toBe('verified');
    expect(review.lines[0].lineSubtotal).toBeNull();
    expect(review.totals.subtotal).toBeNull();
    // Proposed alternative MUST survive in line metadata for explicit human acceptance
    const meta = review.lines[0].metadata as {
      requestedCode?: string;
      proposedCandidates?: Array<{ entityId: string; code: string }>;
      substitutionPending?: boolean;
    };
    expect(meta.requestedCode).toBe('HD-111');
    expect(meta.substitutionPending).toBe(true);
    expect(meta.proposedCandidates?.[0]?.code).toBe('HD-222');

    // Bypass attempt via patchReview without explicit acceptSubstitution MUST fail (422)!
    await expect(
      svc.patchReview(wsId, userId, 'buyer', review.id, {
        expectedRevision: 1,
        audience: 'buyer',
        lineUpdates: [{ lineId: review.lines[0].id, entityId: hd222Id }],
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('Phase 1 exit test #2: explicit replacement acceptance unlocks identity only and STILL blocks if required specification fails', async () => {
    const wsId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const hd222Id = '55555555-5555-4555-8555-555555555555';
    const reviewId = '88888888-8888-4888-8888-888888888888';

    let savedReviewRow: Record<string, unknown> | null = null;
    const savedLines: Array<Record<string, unknown>> = [];

    const fakeTx = {
      execute: vi.fn(async (queryNode: unknown) => {
        const { text, params } = extractSql(queryNode);
        const low = text.toLowerCase();
        if (low.includes('insert into quote_reviews')) {
          const jsonParams = params.filter((p): p is string => typeof p === 'string' && (p.startsWith('{') || p.startsWith('[')));
          const statusVal = params.find((p) => p === 'READY_FOR_REVIEW' || p === 'AWAITING_DECISIONS');
          savedReviewRow = {
            id: reviewId,
            thread_id: null,
            rfq_job_id: null,
            buyer_name: null,
            buyer_scope: null,
            effective_audience: 'buyer',
            currency: 'INR',
            status: statusVal ?? 'AWAITING_DECISIONS',
            revision: 1,
            tax_settings_snapshot: JSON.parse(jsonParams[0] ?? '{}'),
            terms_json: JSON.parse(jsonParams[1] ?? '{}'),
            unresolved_decisions: JSON.parse(jsonParams[2] ?? '[]'),
            totals_json: JSON.parse(jsonParams[3] ?? '{}'),
            dependency_versions: JSON.parse(jsonParams[4] ?? '{}'),
            template_id: '01-executive-letter',
            template_version: '1.0.0',
            template_selection_reason: null,
            template_selection_mode: 'auto',
            seller_logo_asset_id: null,
            seller_logo_skipped: false,
            buyer_details_json: {},
            locale: 'en-IN',
            created_by: userId,
            updated_by: userId,
            cancelled_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          return { rows: [{ id: reviewId }] };
        }
        if (low.includes('insert into quote_review_lines')) {
          if (low.includes('jsonb_to_recordset')) {
            const jsonStr = params.find((p): p is string => typeof p === 'string' && p.startsWith('['));
            const batch = jsonStr ? (JSON.parse(jsonStr) as Array<Record<string, unknown>>) : [];
            for (const row of batch) {
              savedLines.push({
                id: `77777777-7777-4777-8777-${String(savedLines.length + 1).padStart(12, '0')}`,
                ...row,
                metadata_json: row.metadata_json ?? {},
              });
            }
            return { rows: [] };
          }
          savedLines.push({
            id: '77777777-7777-4777-8777-000000000001',
            ordinal: params[2],
            requirement_text: params[3],
            rfq_line_id: params[4],
            entity_id: params[5],
            item_code: params[6],
            item_title: params[7],
            item_kind: params[8],
            requested_quantity: params[9],
            quoted_quantity: params[10],
            unit: params[11],
            billing_basis: params[12],
            unit_price: params[13],
            currency: params[14],
            discount_pct: params[15],
            line_subtotal: params[16],
            stock_status: params[17],
            stock_observation_id: params[18],
            stock_basis: params[19],
            stock_is_stale: params[20],
            stock_verified_at: params[21],
            location: params[22],
            site_name: params[23],
            shortfall_resolution: params[24],
            unit_conflict_reason: params[25],
            price_evidence_id: params[26],
            source_version_id: params[27],
            excluded: params[28],
            excluded_acknowledged: params[29],
            override_reason: params[30],
            gap_reason: params[31],
            status: params[params.length - 2],
            metadata_json:
              typeof params[params.length - 1] === 'string'
                ? JSON.parse(String(params[params.length - 1]))
                : (params[params.length - 1] ?? {}),
          });
          return { rows: [] };
        }
        if (low.includes('from quote_reviews where')) return { rows: savedReviewRow ? [savedReviewRow] : [] };
        if (low.includes('from quote_review_lines')) return { rows: savedLines };
        if (low.includes('from workspaces where id =')) return { rows: [{ name: 'Acme Test Corp' }] };
        return { rows: [] };
      }),
    };

    const fakeDb = { withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)) };
    const fakePricing = {
      getTaxSettings: vi.fn(async () => ({
        configured: true,
        taxMode: 'gst',
        defaultRate: '0',
        taxLabel: 'Zero Tax',
        taxInclusive: false,
        defaultCurrency: 'INR',
        approvalThresholdAmount: null,
        requireManagerApproval: false,
        enforceSeparationOfDuties: true,
        revision: 1,
      })),
      getStockSnapshotsBulk: vi.fn(async () => [
        {
          entityId: hd222Id,
          location: 'default',
          availableQuantity: '50',
          unit: 'pcs',
          basis: 'available_to_sell',
          sourceKind: 'catalog_import',
          verifiedAt: new Date().toISOString(),
          freshnessHours: 24,
          isStale: false,
          observationId: 'obs-hd222',
          revision: 1,
          erpConflictFlagged: false,
          erpAuthoritativeQuantity: null,
        },
      ]),
      resolveEntityPrice: vi.fn(async () => ({
        status: 'resolved',
        entity: { entityId: hd222Id, code: 'HD-222', title: 'Hand Dryer 222 (1800W)', kind: 'product_variant', sourceVersionId: 'sv-1' },
        effectiveAmount: '4500',
        chosen: { currency: 'INR', basis: 'per_unit', evidenceId: 'ev-1' },
      })),
    };
    const fakeRetrieval = {
      getEntitySnapshot: vi.fn(async () => ({
        entity: { id: hd222Id, entity_key: 'HD-222', title: 'Hand Dryer 222 (1800W)' },
        facts: [{ fieldKey: 'power_wattage', valueState: 'value', valueText: '1800W', valueNumeric: '1800', unit: 'W' }],
        observations: [],
      })),
    };

    const svc = new QuotationsService(
      fakeDb as never,
      fakePricing as never,
      fakeRetrieval as never,
      {} as never,
      {} as never,
      { resolveSellerLogo: vi.fn(async () => ({ status: 'absent' })) } as never,
    );

    const review = await svc.createReview(wsId, userId, 'buyer', {
      audience: 'buyer',
      lines: [
        {
          requirementText: 'HD-111 Stainless Steel Hand Dryer 2000W',
          requestedCode: 'HD-111',
          entityId: hd222Id,
          itemKind: 'product_variant',
          requestedQuantity: '5',
          quotedQuantity: '5',
          location: 'default',
          discountPct: 0,
          excluded: false,
          excludedAcknowledged: false,
          acceptSubstitution: { proposedEntityId: hd222Id, reason: 'Buyer approved HD-222 alternative' },
          requiredSpecs: [{ fieldKey: 'power_wattage', label: 'Power', operator: '>=', valueNumeric: 2000, unit: 'W' }],
        },
      ],
    });

    // Identity unlocked, price resolved, stock sufficient — YET hard spec (2000W vs 1800W) STILL blocks!
    expect(review.status).toBe('AWAITING_DECISIONS');
    expect(review.lines[0].status).toBe('needs_decision');
    expect(review.unresolvedDecisions.some((d) => d.code === 'specification_mismatch' && d.severity === 'blocking')).toBe(true);
  });

  it('Phase 2: extracts buyer, placeholder GSTIN XXXXXXXX, address, bare count "10 AC-2000", and ₹3,000 delivery charges from one prompt', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const prompt =
      'Create a quotation for ABC Industrial Supplies Pvt Ltd, GSTIN XXXXXXXX, billing address 25 Industrial Estate, Ahmedabad, Gujarat. They need 10 AC-2000 air curtains at the company catalogue price. Add ₹3,000 delivery charges.';
    const plan = await parser.parseTurn(prompt, [], {
      displayedLists: [],
      explicitSelectedItems: [],
      recentTurns: [],
      activeReviewId: null,
      activeRfqJobId: null,
      lastArtifact: null,
    });

    const quoteReq = plan.requirements.find((r) => r.intent === 'quote_workflow');
    expect(quoteReq).toBeTruthy();
    expect(quoteReq?.entityRefs.some((e) => e.raw.toUpperCase() === 'AC-2000')).toBe(true);
    expect(quoteReq?.quantity).toBe('10');
    expect(quoteReq?.shippingCharges).toBe('3000');
    expect(quoteReq?.buyerName).toBe('ABC Industrial Supplies Pvt Ltd');
    expect(quoteReq?.buyerAddress).toContain('25 Industrial Estate, Ahmedabad, Gujarat');
    // Placeholder XXXXXXXX must be flagged as unverified/placeholder, NEVER accepted as verified GSTIN!
    expect(quoteReq?.buyerTaxIdPlaceholder).toBe('XXXXXXXX');
    expect(quoteReq?.buyerTaxId ?? null).toBeNull();
  });

  it('Phase 2: parses bare counts ("10 AC-2000", "10 × AC-2000") and separates dimensional filter ("2 metre models") from quantity', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const emptyMem = {
      displayedLists: [],
      explicitSelectedItems: [],
      recentTurns: [],
      activeReviewId: null,
      activeRfqJobId: null,
      lastArtifact: null,
    };

    const p1 = await parser.parseTurn('Create a quotation for 10 AC-2000', [], emptyMem);
    expect(p1.requirements[0]?.intent).toBe('quote_workflow');
    expect(p1.requirements[0]?.quantity).toBe('10');
    expect(p1.requirements[0]?.entityRefs[0]?.raw.toUpperCase()).toBe('AC-2000');

    const p2 = await parser.parseTurn('Create a quotation for 10 × AC-2000', [], emptyMem);
    expect(p2.requirements[0]?.intent).toBe('quote_workflow');
    expect(p2.requirements[0]?.quantity).toBe('10');

    const p3 = await parser.parseTurn('Create a quotation for 10 air curtains, 2 metre models', [], emptyMem);
    expect(p3.requirements[0]?.intent).toBe('quote_workflow');
    expect(p3.requirements[0]?.quantity).toBe('10');
    expect(p3.requirements[0]?.rawText.toLowerCase()).toContain('2 metre');
  });

  it('Phase 5: enforces restricted price scopes (partner_dealer + dual-price list_mrp vs dealer_net) and typed freight calculation', () => {
    const now = Date.now();
    // 1) Explicit restricted partner scope MUST be ineligible without proven buyerScope
    const partnerOutcome = selectEligiblePriceObservations(
      [
        {
          valueState: 'value',
          amount: '7500',
          currency: 'INR',
          basis: 'per_unit',
          priceListScope: 'partner_dealer',
          minQuantity: null,
          validFrom: null,
          validTo: null,
          observedAt: new Date(now).toISOString(),
          evidenceId: 'ev-partner-1',
        },
      ],
      { asOfMs: now, buyerScope: null },
    );
    expect(partnerOutcome.status).toBe('ineligible');

    // 2) Dual-price catalog (list_mrp + dealer_net): unproven buyer gets list_mrp (never leaks dealer_net!),
    //    proven dealer_net scope gets dealer_net, and strictRestrictedDealerNet blocks standalone dealer_net!
    const dualRows = [
      {
        valueState: 'value',
        amount: '10000',
        currency: 'INR',
        basis: 'per_unit',
        priceListScope: 'list_mrp',
        minQuantity: null,
        validFrom: null,
        validTo: null,
        observedAt: new Date(now).toISOString(),
        evidenceId: 'ev-mrp',
      },
      {
        valueState: 'value',
        amount: '8400',
        currency: 'INR',
        basis: 'per_unit',
        priceListScope: 'dealer_net',
        minQuantity: null,
        validFrom: null,
        validTo: null,
        observedAt: new Date(now).toISOString(),
        evidenceId: 'ev-dealer',
      },
    ];
    const unprovenBuyer = selectEligiblePriceObservations(dualRows, { asOfMs: now, buyerScope: null });
    expect(unprovenBuyer.status).toBe('resolved');
    if (unprovenBuyer.status === 'resolved') expect(unprovenBuyer.effectiveAmount).toBe('10000');

    const provenDealer = selectEligiblePriceObservations(dualRows, { asOfMs: now, buyerScope: 'dealer_net' });
    expect(provenDealer.status).toBe('resolved');
    if (provenDealer.status === 'resolved') expect(provenDealer.effectiveAmount).toBe('8400');

    const strictStandalone = selectEligiblePriceObservations([dualRows[1]], {
      asOfMs: now,
      buyerScope: null,
      strictRestrictedDealerNet: true,
    });
    expect(strictStandalone.status).toBe('ineligible');

    // 3) Typed freight: separate ₹3,000 -> ₹13,000; included -> ₹10,000; unresolved -> blocks definitive grand total
    const baseLine = [{ lineId: 'l1', quantity: '10', unitPrice: '1000', currency: 'INR', discountPct: '0', excluded: false }];
    const zeroTax = { configured: true, defaultRate: '0', taxLabel: 'Zero Tax', taxInclusive: false };

    const withChargeableFreight = computeCommercialTotals(baseLine, zeroTax, {
      mode: 'chargeable',
      amount: '3000',
      currency: 'INR',
      taxable: false,
    });
    expect(withChargeableFreight.grandTotal).toBe('13000.00');

    const withIncludedFreight = computeCommercialTotals(baseLine, zeroTax, {
      mode: 'included',
      amount: '0',
      currency: 'INR',
      taxable: false,
    });
    expect(withIncludedFreight.grandTotal).toBe('10000.00');

    const withUnresolvedFreight = computeCommercialTotals(baseLine, zeroTax, {
      mode: 'unresolved',
      amount: null,
      currency: 'INR',
      taxable: false,
    });
    expect(withUnresolvedFreight.grandTotal).toBeNull();
    expect(withUnresolvedFreight.unconfirmedReasons.length).toBeGreaterThan(0);

    // 4) Configured GST breakdown: intrastate CGST+SGST & interstate IGST
    const gstTax = { configured: true, defaultRate: '0.18', taxLabel: 'GST 18%', taxInclusive: false, taxMode: 'gst' };
    const intra = computeCommercialTotals(baseLine, { ...gstTax, supplyType: 'intrastate' });
    expect(intra.taxAmount).toBe('1800.00');
    expect(intra.grandTotal).toBe('11800.00');
    expect(intra.taxComponents?.map((c) => `${c.code}:${c.amount}`)).toEqual(['CGST:900.00', 'SGST:900.00']);

    const inter = computeCommercialTotals(baseLine, { ...gstTax, supplyType: 'interstate' });
    expect(inter.taxComponents?.map((c) => `${c.code}:${c.amount}`)).toEqual(['IGST:1800.00']);
  });

  it('Phase 6: unissued drafts and pending-approval PDFs keep a clear DRAFT watermark; only issued PDFs remove it', () => {
    const baseDoc: QuoteDocument = {
      templateId: '01-executive-letter',
      templateVersion: '1.0.0',
      locale: 'en-IN',
      isPreview: false,
      lifecycleState: 'draft',
      draftCode: 'QT-2026-0001',
      versionNumber: 1,
      createdAt: '2026-12-19T00:00:00.000Z',
      validUntil: '2027-01-18T00:00:00.000Z',
      approvalStatus: 'pending_approval',
      seller: { legalName: 'Acme Corp' },
      buyer: { legalName: 'Buyer Corp' },
      sellerLogoDataUri: null,
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'AC-2000',
          itemTitle: 'Air Curtain 2000',
          itemKind: 'product_variant',
          requirementText: '10 AC-2000',
          requestedQuantity: '10',
          quotedQuantity: '10',
          unit: 'pcs',
          billingBasis: 'per_unit',
          unitPrice: '1000',
          currency: 'INR',
          discountPct: '0',
          lineGross: '10000.00',
          lineDiscount: '0.00',
          lineSubtotal: '10000.00',
          stockStatus: 'verified_sufficient',
        },
      ],
      excludedLines: [],
      totals: {
        currency: 'INR',
        mixedCurrencies: [],
        grossSubtotal: '10000.00',
        discountTotal: '0.00',
        subtotal: '10000.00',
        taxConfirmed: true,
        taxInclusive: false,
        taxLabel: 'Zero Tax',
        taxRate: '0',
        taxAmount: '0.00',
        grandTotal: '10000.00',
        unconfirmedReasons: [],
      },
      terms: {},
    };

    const draftRender = renderQuoteDocumentHtml({ ...baseDoc, lifecycleState: 'draft' });
    expect(draftRender.html).toContain('draft-watermark');

    const pendingRender = renderQuoteDocumentHtml({ ...baseDoc, lifecycleState: 'pending_approval' });
    expect(pendingRender.html).toContain('draft-watermark');

    // Attempting issued render while approval is still pending MUST STILL keep watermark!
    const prematureIssued = renderQuoteDocumentHtml({
      ...baseDoc,
      lifecycleState: 'issued',
      approvalStatus: 'pending_approval',
    });
    expect(prematureIssued.html).toContain('class="draft-watermark"');

    const issuedRender = renderQuoteDocumentHtml({
      ...baseDoc,
      lifecycleState: 'issued',
      approvalStatus: 'approved',
      issuedAt: '2026-12-19T10:00:00.000Z',
    });
    expect(issuedRender.html).not.toContain('class="draft-watermark"');
    expect(issuedRender.html).toContain('Issued');
  });

  it('Phase 2 & 8 (Rows 13 & 14): resolves quote document actions in quote namespace and parses all 4 typed edit commands', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const activeMem = { activeReviewId: '11111111-1111-4111-8111-111111111111' } as never;

    // Row 13: Quote document namespace resolution BEFORE SKU fallback
    expect(extractQuoteDocumentRef('Show QT-1001 again')).toEqual({ action: 'show', quoteCode: 'QT-1001' });
    expect(extractQuoteDocumentRef('Download the quotation')).toEqual({ action: 'download_latest', quoteCode: null });
    expect(extractQuoteDocumentRef('Download the previous approved version')).toEqual({
      action: 'download_previous_approved',
      quoteCode: null,
    });
    expect(extractQuoteDocumentRef('Compare this with the previous version')).toEqual({
      action: 'compare_previous',
      quoteCode: null,
    });

    const showQt = await parser.parseTurn('Show QT-1001 again', [], {});
    expect(showQt.task).toBe('quote_document_action');
    expect(showQt.requirements[0]?.intent).toBe('quote_document_action');
    expect(showQt.requirements[0]?.quoteDocumentRef?.quoteCode).toBe('QT-1001');

    // Row 14: All 4 typed edit commands
    expect(extractQuoteEditCommand('Increase first product quantity to 15')).toMatchObject({
      kind: 'update_quantity',
      targetOrdinal: 1,
      newQuantity: '15',
    });
    expect(extractQuoteEditCommand('Give 5% discount')).toMatchObject({
      kind: 'apply_discount',
      discountPct: 5,
    });
    expect(extractQuoteEditCommand('Replace AC-2000 with AC-1500')).toMatchObject({
      kind: 'replace_item',
      targetCode: 'AC-2000',
      replacementCode: 'AC-1500',
    });
    expect(extractQuoteEditCommand('50% advance')).toMatchObject({
      kind: 'update_payment_terms',
      paymentTerms: '50% advance',
    });

    const editRes = await parser.parseTurn('Increase first product quantity to 15', [], activeMem);
    expect(editRes.task).toBe('start_or_resume_quote');
    expect(editRes.requirements[0]?.quoteEditCommand?.kind).toBe('update_quantity');
    expect(editRes.requirements[0]?.quoteEditCommand?.newQuantity).toBe('15');
  });

  it('Phase 3 & 8 (Rows 11 & 12): keeps read-only attachment tasks read-only, validates JPG/PNG signatures & bounds, and flags ambiguous OCR digits', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const attIds = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'];

    // Row 11: Read-only attachment tasks NEVER launch an RFQ batch
    for (const msg of [
      'Summarize this RFQ in 3 lines',
      'What is the invoice due date?',
      'Explain clause 4 of this agreement',
      'Draft a response to this complaint',
      'Compare these two PDFs',
    ]) {
      expect(isAttachmentSummaryRequest(msg)).toBe(true);
      const res = await parser.parseTurn(msg, attIds, {});
      expect(res.task).toBe('attachment_summary');
      expect(res.requirements.some((r) => r.intent === 'rfq_attachment')).toBe(false);
    }

    // Explicit RFQ processing still routes to attachment_rfq
    const rfqRes = await parser.parseTurn('Process this RFQ and match with catalog', attIds, {});
    expect(rfqRes.task).toBe('attachment_rfq');

    // Row 12: Image signature & dimension bomb checks
    const validPng = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(validPng, 0);
    validPng.writeUInt32BE(800, 16);
    validPng.writeUInt32BE(600, 20);
    expect(validateImageBuffer('png', validPng)).toEqual({ valid: true, width: 800, height: 600 });

    const bombPng = Buffer.from(validPng);
    bombPng.writeUInt32BE(50_000, 16);
    expect(validateImageBuffer('png', bombPng).valid).toBe(false);
    expect(validateImageBuffer('jpg', Buffer.from('not-a-jpeg')).valid).toBe(false);

    // Handwritten / low-confidence OCR must NOT guess critical digits!
    const rfqParser = new RfqParserService({
      provider: 'textract',
      detectText: async () => ({
        provider: 'textract',
        lines: [{ text: 'AC-2000 qty 15 pcs', confidence: 72 }],
      }),
    } as never);
    const ocrParsed = await rfqParser.parseAttachment('handwritten.png', 'png', validPng);
    expect(ocrParsed.lines).toHaveLength(1);
    expect(ocrParsed.lines[0]?.quantity).toBeNull();
    expect(ocrParsed.lines[0]?.conditions.ocrAmbiguous).toBe(true);
    expect(ocrParsed.manifest.warnings.some((w) => /ambiguous|human review/i.test(w))).toBe(true);

    // CSV subtotal rows are excluded from demand lines and accounted for in manifest
    const csvBuf = Buffer.from('SKU,Description,Qty\nAC-2000,Air Curtain,10\n,Subtotal,10\n', 'utf8');
    const csvParsed = await rfqParser.parseAttachment('order.csv', 'csv', csvBuf);
    expect(csvParsed.lines).toHaveLength(1);
    expect(csvParsed.lines[0]?.extractedCode).toBe('AC-2000');
  });

  it('Phase 4 & 5 (Rows 9 & 10): parses Hinglish continuous duration + budget preference, placeholder tax IDs, and Indian GST place-of-supply', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const res = await parser.parseTurn(
      'mujhe aisa product chahiye jo 5 ghante nonstop ude aur budget kam hai',
      [],
      {},
    );
    const durPred = res.requirements[0]?.hardPredicates.find((p) => p.field === 'continuous_airborne_duration');
    expect(durPred).toBeDefined();
    expect(durPred?.value).toBe('5');
    expect(durPred?.requiresContinuous).toBe(true);

    // Placeholder Tax IDs rejected deterministically
    expect(isPlaceholderTaxId('XXXXXXXX')).toBe(true);
    expect(isPlaceholderTaxId('00000000')).toBe(true);
    expect(isPlaceholderTaxId('TBD')).toBe(true);
    expect(isPlaceholderTaxId('24AAECA4291K1Z8')).toBe(false);

    // Indian GST place-of-supply resolution (CGST+SGST / CGST+UTGST / IGST)
    expect(
      resolveGstSupplyType({
        sellerTaxId: '24AAECA4291K1Z8',
        buyerAddress: '25 Industrial Estate, Ahmedabad, Gujarat',
        country: 'India',
      }),
    ).toBe('intra_state');
    expect(
      resolveGstSupplyType({
        sellerTaxId: '24AAECA4291K1Z8',
        buyerTaxId: '27AAECB1234L1Z2',
        country: 'India',
      }),
    ).toBe('inter_state');
    expect(
      resolveGstSupplyType({
        sellerStateCode: '04',
        buyerStateCode: '04',
        country: 'India',
      }),
    ).toBe('intra_ut');
  });
});
