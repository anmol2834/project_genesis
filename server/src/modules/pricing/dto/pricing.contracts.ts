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
  observedAt: string | null;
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

const PUBLIC_PRICE_LIST_RE = /^(default|standard|public|list|list_mrp|mrp|retail|general|base|catalog|rate_card)$/i;
const DUAL_USE_BASE_SCOPE_RE = /^dealer_net$/i;
const RESTRICTED_SCOPE_RE = /(partner|dealer|distributor|vip|contract|enterprise|reseller|internal|wholesale|special)/i;

/**
 * Single deterministic commercial eligibility intersection:
 *   1. Non-unknown valued rows only
 *   2. Effective interval: rejects future valid_from; separates expired valid_to
 *   3. Buyer/price-list scope: never falls back to a restricted partner/contract rate;
 *      when both a public rate (e.g. list_mrp) and dealer_net exist, unproven buyers
 *      receive only the public rate (never leaking dealer_net)
 *   4. Currency & billing basis filter if explicitly requested
 *   5. Quantity tier: highest min_quantity <= requestedQty; NEVER falls back to an
 *      ineligible higher tier (e.g. 100-unit tier when qty=2)
 *   6. Conflict detection across remaining equally-applicable distinct prices
 */
export function selectEligiblePriceObservations(
  rows: PriceObservationCandidate[],
  ctx: PriceSelectionContext & { strictRestrictedDealerNet?: boolean },
): PriceSelectionOutcome {
  const staleDays = ctx.staleAfterDays ?? 90;
  const valued = rows.filter((r) => r.valueState === 'value' || r.valueState === 'zero');
  if (valued.length === 0) {
    return { status: 'missing', reason: 'No published price observation exists for this item.' };
  }

  // 1) Scope intersection (never fall back to a restricted partner/contract rate)
  const hasExplicitPublicRate = valued.some((r) => {
    const sc = (r.priceListScope ?? '').trim();
    return !sc || PUBLIC_PRICE_LIST_RE.test(sc);
  });

  const scopeEligible = valued.filter((r) => {
    const scope = (r.priceListScope ?? '').trim();
    if (ctx.buyerScope && ctx.buyerScope.trim().length > 0) {
      const target = ctx.buyerScope.trim().toLowerCase();
      if (scope.toLowerCase() === target) return true;
      // If buyer has an explicit scope, public/default rates are also eligible unless an exact scoped rate matches below
      return !scope || PUBLIC_PRICE_LIST_RE.test(scope);
    }
    // No proven buyerScope presented:
    if (!scope || PUBLIC_PRICE_LIST_RE.test(scope)) return true;
    // dealer_net is only usable as fallback quote base when NO public/MRP rate exists AND workspace doesn't restrict it
    if (DUAL_USE_BASE_SCOPE_RE.test(scope)) {
      return !ctx.strictRestrictedDealerNet && !hasExplicitPublicRate;
    }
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
      (a, b) =>
        (b.observedAt ? new Date(b.observedAt).getTime() : 0) -
        (a.observedAt ? new Date(a.observedAt).getTime() : 0),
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
  const observedMs = chosen.observedAt ? new Date(chosen.observedAt).getTime() : Number.NaN;
  if (!Number.isFinite(observedMs)) {
    return {
      status: 'stale',
      chosen,
      effectiveAmount,
      reason: 'Observation timestamp is missing; price freshness cannot be verified',
    };
  }
  const ageMs = ctx.asOfMs - observedMs;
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

export interface FreightChargeInput {
  mode: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved';
  amount?: string | null;
  currency?: string | null;
  taxable?: boolean;
  payer?: 'buyer' | 'seller' | 'shared';
  scope?: string | null;
  reason?: string | null;
  evidenceId?: string | null;
}

export interface TaxBreakdownComponent {
  code: 'CGST' | 'SGST' | 'UTGST' | 'IGST' | 'VAT' | 'TAX';
  label: string;
  rate: string;
  taxableBase: string;
  amount: string;
}

export interface OrderDiscountInput {
  mode: 'none' | 'percent' | 'fixed';
  value: string | number;
  label?: string | null;
}

export interface CommercialTotalsResult {
  currency: string | null;
  mixedCurrencies: string[];
  /** Gross amount before line discounts (sum of unit_price * qty). */
  grossSubtotal: string | null;
  /** Net subtotal after line & order discounts (grossSubtotal - discountTotal). */
  subtotal: string | null;
  discountTotal: string;
  orderDiscountMode?: 'none' | 'percent' | 'fixed';
  orderDiscountPct?: string | null;
  orderDiscountAmount?: string | null;
  freightMode?: FreightChargeInput['mode'];
  freightAmount?: string | null;
  freightTaxable?: boolean;
  taxConfirmed: boolean;
  taxInclusive: boolean;
  taxLabel: string;
  taxRate: string | null;
  taxAmount: string | null;
  taxComponents?: TaxBreakdownComponent[];
  grandTotal: string | null;
  unconfirmedReasons: string[];
}

/**
 * Decimal-safe, currency-consistent total calculator.
 * Canonical order: line unit × qty → line discounts → allocated freight/charges →
 * statutory tax (with CGST/SGST/UTGST/IGST breakdown when configured) → grand total.
 * Never invents zero tax or freight when unresolved, and never mixes currencies.
 */
export function computeCommercialTotals(
  lines: CommercialLineInput[],
  tax: {
    configured: boolean;
    taxLabel: string;
    defaultRate: string | null;
    taxInclusive: boolean;
    taxMode?: string | null;
    supplyType?: 'intrastate' | 'interstate' | 'ut' | 'export' | 'none' | null;
  },
  freight?: FreightChargeInput | null,
  orderDiscount?: OrderDiscountInput | null,
): CommercialTotalsResult {
  const active = lines.filter((l) => !l.excluded);
  const currencies = [...new Set(active.map((l) => l.currency?.trim().toUpperCase()).filter((c): c is string => Boolean(c)))];
  if (freight?.mode === 'chargeable' && freight.currency) {
    const fc = freight.currency.trim().toUpperCase();
    if (fc && !currencies.includes(fc)) currencies.push(fc);
  }
  const unconfirmedReasons: string[] = [];

  if (currencies.length > 1) {
    unconfirmedReasons.push(`Mixed currencies (${currencies.join(', ')}) cannot be summed without an authorized FX rate.`);
    return {
      currency: null,
      mixedCurrencies: currencies,
      grossSubtotal: null,
      subtotal: null,
      discountTotal: '0.00',
      freightMode: freight?.mode ?? 'inapplicable',
      freightAmount: null,
      freightTaxable: Boolean(freight?.taxable),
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

  // Optional order-level (total-sum) discount applied once on subtotal after any line-level discounts
  let orderDiscountMode: 'none' | 'percent' | 'fixed' = 'none';
  let orderDiscountPct: string | null = null;
  let orderDiscountAmountDec = new Decimal(0);
  if (orderDiscount && orderDiscount.mode !== 'none' && subtotal.gt(0)) {
    try {
      const rawVal = new Decimal(String(orderDiscount.value ?? '0').replace(/,/g, ''));
      if (orderDiscount.mode === 'percent' && rawVal.gt(0)) {
        const clampedPct = Decimal.min(new Decimal(100), rawVal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        orderDiscountMode = 'percent';
        orderDiscountPct = clampedPct.toFixed(2).replace(/\.00$/, '');
        orderDiscountAmountDec = subtotal.times(clampedPct).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      } else if (orderDiscount.mode === 'fixed' && rawVal.gt(0)) {
        orderDiscountMode = 'fixed';
        orderDiscountAmountDec = Decimal.min(subtotal, rawVal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
      if (orderDiscountAmountDec.gt(0)) {
        subtotal = subtotal.minus(orderDiscountAmountDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        discountTotal = discountTotal.plus(orderDiscountAmountDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
    } catch {
      // Ignore malformed discount value
    }
  }

  if (hasMissingPriceOrQty) {
    unconfirmedReasons.push('One or more included lines are missing a verified unit price or quantity.');
  }

  // Evaluate typed freight charge exactly once
  const freightMode: FreightChargeInput['mode'] = freight?.mode ?? 'inapplicable';
  let freightDec = new Decimal(0);
  let freightUnresolved = false;
  if (freightMode === 'unresolved') {
    freightUnresolved = true;
    unconfirmedReasons.push('Delivery/freight charge inclusion or amount is unresolved.');
  } else if (freightMode === 'chargeable') {
    if (freight?.amount === null || freight?.amount === undefined || freight.amount === '') {
      freightUnresolved = true;
      unconfirmedReasons.push('Chargeable freight amount must be confirmed before calculating final total.');
    } else {
      freightDec = new Decimal(freight.amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }
  }
  const freightTaxable = Boolean(freight?.taxable);

  if (!tax.configured || tax.defaultRate === null) {
    unconfirmedReasons.push('Workspace tax/GST rules are not configured; tax and final total remain unconfirmed.');
    return {
      currency: currencies[0] ?? null,
      mixedCurrencies: [],
      grossSubtotal: active.length > 0 ? grossSubtotal.toFixed(2) : null,
      subtotal: active.length > 0 ? subtotal.toFixed(2) : null,
      discountTotal: discountTotal.toFixed(2),
      orderDiscountMode,
      orderDiscountPct,
      orderDiscountAmount: orderDiscountAmountDec.gt(0) ? orderDiscountAmountDec.toFixed(2) : null,
      freightMode,
      freightAmount:
        freightMode === 'chargeable' && !freightUnresolved
          ? freightDec.toFixed(2)
          : freightMode === 'included' || freightMode === 'waived'
            ? '0.00'
            : null,
      freightTaxable,
      taxConfirmed: false,
      taxInclusive: tax.taxInclusive,
      taxLabel: tax.taxLabel || 'Tax unconfirmed',
      taxRate: null,
      taxAmount: null,
      grandTotal: null,
      unconfirmedReasons,
    };
  }

  const rawRate = new Decimal(tax.defaultRate);
  // Normalize percentage inputs (e.g. "18" -> 0.18) while keeping canonical fractions ("0.18" -> 0.18)
  const rate = rawRate.gt(1) ? rawRate.div(100) : rawRate;
  const taxableBase = freightTaxable && !freightUnresolved ? subtotal.plus(freightDec) : subtotal;
  const nonTaxableFreight = !freightTaxable && !freightUnresolved ? freightDec : new Decimal(0);
  let taxAmount: Decimal;
  let grandTotal: Decimal;
  if (tax.taxInclusive) {
    const divisor = new Decimal(1).plus(rate);
    const base = taxableBase.div(divisor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    taxAmount = taxableBase.minus(base).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotal = taxableBase.plus(nonTaxableFreight).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  } else {
    taxAmount = taxableBase.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotal = taxableBase.plus(taxAmount).plus(nonTaxableFreight).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  const taxComponents: TaxBreakdownComponent[] = [];
  if (rate.gt(0) && (tax.taxMode === 'gst' || /gst/i.test(tax.taxLabel))) {
    const supply = tax.supplyType ?? null;
    if (supply === 'intrastate' || supply === 'ut') {
      const halfRate = rate.div(2);
      const cgst = taxAmount.div(2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const sgst = taxAmount.minus(cgst).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      taxComponents.push(
        {
          code: 'CGST',
          label: `CGST (${halfRate.times(100).toFixed(2).replace(/\.00$/, '')}%)`,
          rate: halfRate.toString(),
          taxableBase: taxableBase.toFixed(2),
          amount: cgst.toFixed(2),
        },
        {
          code: supply === 'ut' ? 'UTGST' : 'SGST',
          label: `${supply === 'ut' ? 'UTGST' : 'SGST'} (${halfRate.times(100).toFixed(2).replace(/\.00$/, '')}%)`,
          rate: halfRate.toString(),
          taxableBase: taxableBase.toFixed(2),
          amount: sgst.toFixed(2),
        },
      );
    } else if (supply === 'interstate') {
      taxComponents.push({
        code: 'IGST',
        label: `IGST (${rate.times(100).toFixed(2).replace(/\.00$/, '')}%)`,
        rate: rate.toString(),
        taxableBase: taxableBase.toFixed(2),
        amount: taxAmount.toFixed(2),
      });
    }
  }

  const canComputeTotals = active.length > 0 && !hasMissingPriceOrQty && !freightUnresolved;

  return {
    currency: currencies[0] ?? null,
    mixedCurrencies: [],
    grossSubtotal: active.length > 0 ? grossSubtotal.toFixed(2) : null,
    subtotal: active.length > 0 ? subtotal.toFixed(2) : null,
    discountTotal: discountTotal.toFixed(2),
    orderDiscountMode,
    orderDiscountPct,
    orderDiscountAmount: orderDiscountAmountDec.gt(0) ? orderDiscountAmountDec.toFixed(2) : null,
    freightMode,
    freightAmount:
      freightMode === 'chargeable' && !freightUnresolved
        ? freightDec.toFixed(2)
        : freightMode === 'included' || freightMode === 'waived'
          ? '0.00'
          : null,
    freightTaxable,
    taxConfirmed: true,
    taxInclusive: tax.taxInclusive,
    taxLabel: tax.taxLabel,
    taxRate: rate.toString(),
    taxAmount: canComputeTotals ? taxAmount.toFixed(2) : null,
    taxComponents: taxComponents.length > 0 ? taxComponents : undefined,
    grandTotal: canComputeTotals ? grandTotal.toFixed(2) : null,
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

/** Format currency + basis cleanly without hardcoding a single business or currency. */
export function formatCommercialMoney(
  amount: string | null,
  currency: string | null,
  basis?: string | null,
): string {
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
  const cur = currency === 'INR' ? '₹' : currency === 'USD' ? '$' : currency ? `${currency} ` : '';
  const suffix = basis ? ` ${basis.replace(/_/g, ' ')}` : '';
  return `${cur}${displayAmount}${suffix}`;
}

/**
 * Shared actionable shortfall prompt used identically across chat, RFQ, and quote review.
 * Example: "₹4,100 per unit. 1 of 5 available. Should I quote 1 or check availability for the remaining 4?"
 */
export function formatStockShortfallPrompt(input: {
  unitPrice: string | null;
  currency: string | null;
  basis?: string | null;
  available: string | number;
  requested: string | number;
  unit?: string | null;
}): string {
  const availDec = Decimal.max(0, new Decimal(input.available));
  const reqDec = new Decimal(input.requested);
  const shortfallDec = Decimal.max(0, reqDec.minus(availDec));
  const availStr = availDec.toString();
  const reqStr = reqDec.toString();
  const shortStr = shortfallDec.toString();
  const pricePrefix =
    input.unitPrice !== null
      ? `${formatCommercialMoney(input.unitPrice, input.currency, input.basis ?? 'per_unit')}. `
      : '';
  if (availDec.isZero()) {
    return `${pricePrefix}0 of ${reqStr} available. Should I check availability for all ${reqStr}?`;
  }
  return `${pricePrefix}${availStr} of ${reqStr} available. Should I quote ${availStr} or check availability for the remaining ${shortStr}?`;
}

export interface StockObservationInput {
  kind: string;
  state: string;
  quantity: string | null;
  unit?: string | null;
  location?: string | null;
  reservationsDeducted?: boolean | null;
  observedAt?: string | null;
  evidenceId?: string | null;
}

export interface StockFulfillmentEvaluation {
  status: 'sufficient' | 'insufficient' | 'on_hand_only' | 'unknown';
  availableForLine: string | null;
  cumulativeDemand: string | null;
  shortfall: string | null;
  nextAllocatedQty: Decimal;
}

/**
 * Shared deterministic stock sufficiency check that accounts for cumulative demand
 * across multiple lines targeting the same (entity, location).
 */
export function evaluateStockFulfillment(input: {
  stock: StockObservationInput | null;
  requestedQty: string | null;
  previouslyAllocatedQty?: Decimal;
}): StockFulfillmentEvaluation {
  const prev = input.previouslyAllocatedQty ?? new Decimal(0);
  if (!input.requestedQty) {
    return {
      status: 'unknown',
      availableForLine: input.stock?.quantity ?? null,
      cumulativeDemand: null,
      shortfall: null,
      nextAllocatedQty: prev,
    };
  }
  let need: Decimal;
  try {
    need = new Decimal(input.requestedQty);
    if (!need.isFinite() || need.lte(0)) {
      return {
        status: 'unknown',
        availableForLine: input.stock?.quantity ?? null,
        cumulativeDemand: null,
        shortfall: null,
        nextAllocatedQty: prev,
      };
    }
  } catch {
    return {
      status: 'unknown',
      availableForLine: input.stock?.quantity ?? null,
      cumulativeDemand: null,
      shortfall: null,
      nextAllocatedQty: prev,
    };
  }

  const nextAllocatedQty = prev.plus(need);
  if (!input.stock || input.stock.quantity === null || input.stock.state === 'unknown') {
    return {
      status: 'unknown',
      availableForLine: null,
      cumulativeDemand: nextAllocatedQty.toString(),
      shortfall: null,
      nextAllocatedQty,
    };
  }

  const totalHave = input.stock.state === 'zero' ? new Decimal(0) : new Decimal(input.stock.quantity);
  const remainingForLine = Decimal.max(0, totalHave.minus(prev));
  const isSellable =
    input.stock.kind === 'stock_sellable' ||
    input.stock.kind === 'service_capacity' ||
    input.stock.reservationsDeducted === true;

  if (remainingForLine.lessThan(need)) {
    return {
      status: 'insufficient',
      availableForLine: remainingForLine.toString(),
      cumulativeDemand: nextAllocatedQty.toString(),
      shortfall: need.minus(remainingForLine).toString(),
      nextAllocatedQty,
    };
  }

  if (!isSellable) {
    return {
      status: 'on_hand_only',
      availableForLine: remainingForLine.toString(),
      cumulativeDemand: nextAllocatedQty.toString(),
      shortfall: null,
      nextAllocatedQty,
    };
  }

  return {
    status: 'sufficient',
    availableForLine: remainingForLine.toString(),
    cumulativeDemand: nextAllocatedQty.toString(),
    shortfall: null,
    nextAllocatedQty,
  };
}
