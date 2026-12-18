/**
 * Authoritative commercial pricing, availability/stock verification, and
 * persisted workspace tax/GST contracts.
 *
 * Shared by exact lookup, discovery, RFQ processing, collaborative quote review,
 * and confirmation-time revalidation so every surface enforces identical rules.
 */
import { Decimal } from 'decimal.js';
import { z } from 'zod';

export type PriceEligibilityStatus =
  | 'resolved'
  | 'ineligible'
  | 'missing'
  | 'stale'
  | 'ambiguous'
  | 'conflicting'
  | 'currency_mismatch';

export interface PriceObservationCandidate {
  valueState: string;
  amount: string | null;
  currency: string | null;
  basis: string | null;
  priceListScope: string | null;
  minQuantity: string | null;
  validFrom: string | null;
  validTo: string | null;
  observedAt: string;
  evidenceId: string;
  sourceVersionId?: string | null;
}

export interface PriceSelectionContext {
  asOfMs: number;
  requestedQty?: Decimal | null;
  buyerScope?: string | null;
  requestedCurrency?: string | null;
  requestedBasis?: string | null;
  staleAfterDays?: number;
}

export type PriceSelectionOutcome =
  | {
      status: 'resolved';
      chosen: PriceObservationCandidate;
      effectiveAmount: string;
      lineTotal: string | null;
    }
  | {
      status: 'stale';
      chosen: PriceObservationCandidate;
      effectiveAmount: string;
      reason: string;
    }
  | {
      status: 'ineligible';
      reasonCode:
        | 'future_effective_date'
        | 'buyer_scope_ineligible'
        | 'below_minimum_quantity_tier'
        | 'currency_ineligible'
        | 'basis_ineligible';
      reason: string;
      rejectedCandidates: PriceObservationCandidate[];
    }
  | {
      status: 'conflicting';
      reason: string;
      conflicts: PriceObservationCandidate[];
    }
  | {
      status: 'missing';
      reason: string;
    };

const PUBLIC_PRICE_LIST_RE = /^(default|standard|public|list|list_mrp|mrp|retail|general|base|catalog|rate_card|dealer_net)$/i;
const RESTRICTED_SCOPE_RE = /(partner|dealer|distributor|vip|contract|enterprise|reseller|internal|wholesale|special)/i;

/**
 * Single deterministic commercial eligibility intersection:
 *   1. Non-unknown valued rows only
 *   2. Effective interval: rejects future valid_from; separates expired valid_to
 *   3. Buyer/price-list scope: never falls back to a restricted partner/contract rate
 *   4. Currency & billing basis filter if explicitly requested
 *   5. Quantity tier: highest min_quantity <= requestedQty; NEVER falls back to an
 *      ineligible higher tier (e.g. 100-unit tier when qty=2)
 *   6. Conflict detection across remaining equally-applicable distinct prices
 */
export function selectEligiblePriceObservations(
  rows: PriceObservationCandidate[],
  ctx: PriceSelectionContext,
): PriceSelectionOutcome {
  const staleDays = ctx.staleAfterDays ?? 90;
  const valued = rows.filter((r) => r.valueState === 'value' || r.valueState === 'zero');
  if (valued.length === 0) {
    return { status: 'missing', reason: 'No published price observation exists for this item.' };
  }

  // 1) Scope intersection (never fall back to a restricted partner/contract rate)
  const scopeEligible = valued.filter((r) => {
    const scope = (r.priceListScope ?? '').trim();
    if (ctx.buyerScope && ctx.buyerScope.trim().length > 0) {
      const target = ctx.buyerScope.trim().toLowerCase();
      if (scope.toLowerCase() === target) return true;
      // If buyer has an explicit scope, public/default rates are also eligible unless an exact scoped rate matches below
      return !scope || PUBLIC_PRICE_LIST_RE.test(scope);
    }
    // No buyerScope presented -> strictly reject partner/dealer/contract/restricted scopes!
    if (!scope) return true;
    if (PUBLIC_PRICE_LIST_RE.test(scope)) return true;
    return !RESTRICTED_SCOPE_RE.test(scope);
  });

  if (scopeEligible.length === 0) {
    return {
      status: 'ineligible',
      reasonCode: 'buyer_scope_ineligible',
      reason: ctx.buyerScope
        ? `No published price applies to buyer scope "${ctx.buyerScope}".`
        : 'Only restricted/partner price lists exist for this item; buyer is not eligible without matching scope.',
      rejectedCandidates: valued,
    };
  }

  // If explicit buyerScope matched dedicated rows, prefer them over generic public rows
  const exactScopeRows = ctx.buyerScope
    ? scopeEligible.filter((r) => (r.priceListScope ?? '').trim().toLowerCase() === ctx.buyerScope!.trim().toLowerCase())
    : [];
  const afterScope = exactScopeRows.length > 0 ? exactScopeRows : scopeEligible;

  // 2) Effective date window: reject future rates strictly; preserve expired rows only to report stale
  const notFuture = afterScope.filter((r) => !r.validFrom || new Date(r.validFrom).getTime() <= ctx.asOfMs);
  if (notFuture.length === 0) {
    return {
      status: 'ineligible',
      reasonCode: 'future_effective_date',
      reason: 'Only future-dated price lists exist; no currently effective price applies.',
      rejectedCandidates: afterScope,
    };
  }

  const activeWindow = notFuture.filter((r) => !r.validTo || new Date(r.validTo).getTime() >= ctx.asOfMs);
  if (activeWindow.length === 0) {
    const newestExpired = [...notFuture].sort(
      (a, b) => new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime(),
    )[0];
    return {
      status: 'stale',
      chosen: newestExpired,
      effectiveAmount: newestExpired.valueState === 'zero' ? '0' : (newestExpired.amount ?? '0'),
      reason: 'Price validity period has expired.',
    };
  }

  // 3) Currency & billing basis filters (when caller requires a specific currency/basis)
  let commercialPool = activeWindow;
  if (ctx.requestedCurrency) {
    const curNorm = ctx.requestedCurrency.trim().toUpperCase();
    const curMatches = commercialPool.filter((r) => (r.currency ?? '').trim().toUpperCase() === curNorm);
    if (curMatches.length === 0) {
      return {
        status: 'ineligible',
        reasonCode: 'currency_ineligible',
        reason: `No active price is published in ${curNorm}; automatic currency conversion is disabled without an authorized rate.`,
        rejectedCandidates: commercialPool,
      };
    }
    commercialPool = curMatches;
  }

  if (ctx.requestedBasis) {
    const canonBasis = (raw: string | null | undefined): string => {
      const s = (raw ?? '').trim().toLowerCase().replace(/[\s/-]+/g, '_').replace(/^_+|_+$/g, '');
      if (/^(per_hour|hourly|hour|hr|per_hr)$/.test(s)) return 'hourly';
      if (/^(per_day|daily|day)$/.test(s)) return 'daily';
      if (/^(per_month|monthly|month)$/.test(s)) return 'monthly';
      if (/^(per_visit|visit)$/.test(s)) return 'per_visit';
      if (/^(per_unit|unit|each|pcs|piece)$/.test(s)) return 'per_unit';
      return s;
    };
    const wantBasis = canonBasis(ctx.requestedBasis);
    const basisMatches = commercialPool.filter((r) => canonBasis(r.basis) === wantBasis);
    if (basisMatches.length === 0) {
      return {
        status: 'ineligible',
        reasonCode: 'basis_ineligible',
        reason: `No active price is published for billing basis "${ctx.requestedBasis}".`,
        rejectedCandidates: commercialPool,
      };
    }
    commercialPool = basisMatches;
  }

  // 4) Quantity tier eligibility: NEVER fall back to an ineligible higher MOQ/tier!
  let tierPool = commercialPool;
  if (ctx.requestedQty && ctx.requestedQty.isFinite()) {
    const eligible = commercialPool.filter(
      (r) => !r.minQuantity || new Decimal(r.minQuantity).lessThanOrEqualTo(ctx.requestedQty!),
    );
    if (eligible.length === 0) {
      const lowestMin = commercialPool.reduce<Decimal | null>((min, r) => {
        if (!r.minQuantity) return min;
        const d = new Decimal(r.minQuantity);
        return min === null || d.lessThan(min) ? d : min;
      }, null);
      return {
        status: 'ineligible',
        reasonCode: 'below_minimum_quantity_tier',
        reason: `Requested quantity (${ctx.requestedQty.toString()}) does not meet any published price tier${lowestMin ? ` (minimum tier starts at ${lowestMin.toString()} units)` : ''}.`,
        rejectedCandidates: commercialPool,
      };
    }
    const bestMin = eligible.reduce((max, r) => {
      const m = r.minQuantity ? new Decimal(r.minQuantity) : new Decimal(0);
      return m.greaterThan(max) ? m : max;
    }, new Decimal(0));
    tierPool = eligible.filter((r) => (r.minQuantity ? new Decimal(r.minQuantity) : new Decimal(0)).equals(bestMin));
  } else {
    // When no quantity is specified, only rows with no min_quantity or min_quantity <= 1 apply by default
    const baseEligible = commercialPool.filter(
      (r) => !r.minQuantity || new Decimal(r.minQuantity).lessThanOrEqualTo(1),
    );
    if (baseEligible.length > 0) {
      tierPool = baseEligible;
    }
  }

  // 5) Detect conflicting equally-applicable active prices (different amount/currency/basis at same tier)
  const distinctSignatures = new Map<string, PriceObservationCandidate>();
  for (const r of tierPool) {
    const amt = r.valueState === 'zero' ? '0' : r.amount ? new Decimal(r.amount).toString() : '';
    const sig = `${amt}|${(r.currency ?? '').toUpperCase()}|${r.basis ?? ''}|${r.priceListScope ?? ''}`;
    if (!distinctSignatures.has(sig)) distinctSignatures.set(sig, r);
  }
  const unique = [...distinctSignatures.values()];
  if (unique.length > 1) {
    const currencies = new Set(unique.map((u) => (u.currency ?? '').toUpperCase()).filter(Boolean));
    const scopes = new Set(unique.map((u) => u.priceListScope ?? 'default'));
    return {
      status: 'conflicting',
      reason:
        currencies.size > 1
          ? `Multiple currencies (${[...currencies].join(', ')}) exist for this item; specify the required currency.`
          : scopes.size > 1
            ? 'Multiple price lists apply to this item; specify the buyer price tier or contract.'
            : 'Conflicting current prices exist in published sources; hold for reviewer confirmation.',
      conflicts: unique,
    };
  }

  const chosen = tierPool[0];
  const effectiveAmount = chosen.valueState === 'zero' ? '0' : (chosen.amount ?? '0');
  const ageMs = ctx.asOfMs - new Date(chosen.observedAt).getTime();
  if (ageMs > staleDays * 86_400_000) {
    return {
      status: 'stale',
      chosen,
      effectiveAmount,
      reason: `Last reported more than ${staleDays} days ago`,
    };
  }

  const lineTotal =
    ctx.requestedQty && ctx.requestedQty.isFinite()
      ? new Decimal(effectiveAmount).times(ctx.requestedQty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
      : null;

  return {
    status: 'resolved',
    chosen,
    effectiveAmount,
    lineTotal,
  };
}

export interface CommercialLineInput {
  lineId: string;
  quantity: string | null;
  unitPrice: string | null;
  currency: string | null;
  discountPct?: string | null;
  excluded?: boolean;
}

export interface CommercialTotalsResult {
  currency: string | null;
  mixedCurrencies: string[];
  /** Gross amount before line discounts (sum of unit_price * qty). */
  grossSubtotal: string | null;
  /** Net subtotal after line discounts (grossSubtotal - discountTotal). */
  subtotal: string | null;
  discountTotal: string;
  taxConfirmed: boolean;
  taxInclusive: boolean;
  taxLabel: string;
  taxRate: string | null;
  taxAmount: string | null;
  grandTotal: string | null;
  unconfirmedReasons: string[];
}

/**
 * Decimal-safe, currency-consistent total calculator.
 * Never invents zero tax when workspace tax rules are unconfigured and never
 * adds amounts across different currencies.
 */
export function computeCommercialTotals(
  lines: CommercialLineInput[],
  tax: {
    configured: boolean;
    taxLabel: string;
    defaultRate: string | null;
    taxInclusive: boolean;
  },
): CommercialTotalsResult {
  const active = lines.filter((l) => !l.excluded);
  const currencies = [...new Set(active.map((l) => l.currency?.trim().toUpperCase()).filter((c): c is string => Boolean(c)))];
  const unconfirmedReasons: string[] = [];

  if (currencies.length > 1) {
    unconfirmedReasons.push(`Mixed currencies (${currencies.join(', ')}) cannot be summed without an authorized FX rate.`);
    return {
      currency: null,
      mixedCurrencies: currencies,
      grossSubtotal: null,
      subtotal: null,
      discountTotal: '0.00',
      taxConfirmed: false,
      taxInclusive: tax.taxInclusive,
      taxLabel: tax.taxLabel,
      taxRate: tax.defaultRate,
      taxAmount: null,
      grandTotal: null,
      unconfirmedReasons,
    };
  }

  let grossSubtotal = new Decimal(0);
  let subtotal = new Decimal(0);
  let discountTotal = new Decimal(0);
  let hasMissingPriceOrQty = false;

  for (const line of active) {
    if (line.unitPrice === null || line.quantity === null) {
      hasMissingPriceOrQty = true;
      continue;
    }
    const qty = new Decimal(line.quantity);
    const unit = new Decimal(line.unitPrice);
    const discPct = line.discountPct ? new Decimal(line.discountPct) : new Decimal(0);
    const gross = unit.times(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const disc = gross.times(discPct).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const net = gross.minus(disc).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grossSubtotal = grossSubtotal.plus(gross);
    subtotal = subtotal.plus(net);
    discountTotal = discountTotal.plus(disc);
  }

  if (hasMissingPriceOrQty) {
    unconfirmedReasons.push('One or more included lines are missing a verified unit price or quantity.');
  }

  if (!tax.configured || tax.defaultRate === null) {
    unconfirmedReasons.push('Workspace tax/GST rules are not configured; tax and final total remain unconfirmed.');
    return {
      currency: currencies[0] ?? null,
      mixedCurrencies: [],
      grossSubtotal: grossSubtotal.toFixed(2),
      subtotal: subtotal.toFixed(2),
      discountTotal: discountTotal.toFixed(2),
      taxConfirmed: false,
      taxInclusive: tax.taxInclusive,
      taxLabel: tax.taxLabel || 'Tax unconfirmed',
      taxRate: null,
      taxAmount: null,
      grandTotal: null,
      unconfirmedReasons,
    };
  }

  const rate = new Decimal(tax.defaultRate);
  let taxAmount: Decimal;
  let grandTotal: Decimal;
  if (tax.taxInclusive) {
    // subtotal already includes tax: extract tax portion cleanly
    const divisor = new Decimal(1).plus(rate);
    const base = subtotal.div(divisor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    taxAmount = subtotal.minus(base).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotal = subtotal;
  } else {
    taxAmount = subtotal.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotal = subtotal.plus(taxAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  return {
    currency: currencies[0] ?? null,
    mixedCurrencies: [],
    grossSubtotal: grossSubtotal.toFixed(2),
    subtotal: subtotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    taxConfirmed: true,
    taxInclusive: tax.taxInclusive,
    taxLabel: tax.taxLabel,
    taxRate: rate.toString(),
    taxAmount: taxAmount.toFixed(2),
    grandTotal: hasMissingPriceOrQty ? null : grandTotal.toFixed(2),
    unconfirmedReasons,
  };
}

export const stockDecisionSchema = z.object({
  entityId: z.string().uuid(),
  action: z.enum(['continue', 'skip']),
  quantity: z
    .union([z.number(), z.string()])
    .nullable()
    .optional(),
  requestedQuantity: z.union([z.number(), z.string()]).nullable().optional(),
  location: z.string().trim().min(1).max(120).default('default'),
  basis: z.enum(['available_to_sell', 'physical_on_hand', 'service_capacity']).default('available_to_sell'),
  unit: z.string().trim().min(1).max(40).default('units'),
  expectedRevision: z.number().int().min(0).optional(),
  idempotencyKey: z.string().trim().min(6).max(160),
  threadId: z.string().uuid().nullable().optional(),
  rfqLineId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export type StockDecisionInput = z.infer<typeof stockDecisionSchema>;

export const bulkStockSnapshotSchema = z.object({
  projection: z.enum(['buyer', 'internal']).default('buyer'),
  items: z
    .array(
      z.object({
        entityId: z.string().uuid(),
        location: z.string().trim().min(1).max(120).default('default'),
        basis: z.enum(['available_to_sell', 'physical_on_hand', 'service_capacity']).optional(),
        requestedQuantity: z.union([z.number(), z.string()]).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const batchStockDecisionsSchema = z.object({
  decisions: z.array(stockDecisionSchema).min(1).max(100),
});

export const workspaceTaxSettingsSchema = z.object({
  configured: z.boolean().optional(),
  taxMode: z.string().trim().min(1).max(60),
  defaultRate: z.union([z.number().min(0).max(1), z.string(), z.null()]).optional(),
  taxLabel: z.string().trim().min(1).max(120),
  taxInclusive: z.boolean().default(false),
  defaultCurrency: z.string().trim().min(3).max(8).nullable().optional(),
  approvalThresholdAmount: z.union([z.number().min(0), z.string(), z.null()]).optional(),
  requireManagerApproval: z.boolean().default(false),
  enforceSeparationOfDuties: z.boolean().default(true),
  expectedRevision: z.number().int().min(0).optional(),
});

export type WorkspaceTaxSettingsInput = z.infer<typeof workspaceTaxSettingsSchema>;
