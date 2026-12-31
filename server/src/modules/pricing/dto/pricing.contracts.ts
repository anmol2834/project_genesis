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
  /** Optional fixed currency discount for this line (applied alongside or instead of discountPct). */
  discountAmount?: string | null;
  /** Optional per-line tax rate percentage (e.g. "18", "12", "5", "0") overriding workspace defaultRate. */
  taxRatePct?: string | number | null;
  hsnSacCode?: string | null;
  catalogUnitPrice?: string | null;
  priceOverridden?: boolean;
  excluded?: boolean;
}

export type AdditionalChargeCategory =
  | 'shipping'
  | 'freight'
  | 'packaging'
  | 'handling'
  | 'installation'
  | 'custom';

export interface AdditionalChargeInput {
  id: string;
  category: AdditionalChargeCategory;
  label: string;
  amount: string;
  currency?: string | null;
  taxable?: boolean;
  /** Optional tax rate percentage (e.g. 18 for 18%). Defaults to quotation default tax rate when taxable=true. */
  taxRatePct?: string | number | null;
}

export interface ComputedAdditionalCharge {
  id: string;
  category: AdditionalChargeCategory;
  label: string;
  amount: string;
  taxable: boolean;
  taxRatePct: string | null;
  taxAmount: string;
  totalAmount: string;
}

export interface IndianGstStateInfo {
  code: string;
  name: string;
  isUnionTerritory: boolean;
  aliases?: string[];
}

export const INDIAN_GST_STATES: readonly IndianGstStateInfo[] = [
  { code: '01', name: 'Jammu and Kashmir', isUnionTerritory: false, aliases: ['jammu & kashmir', 'j&k', 'jk'] },
  { code: '02', name: 'Himachal Pradesh', isUnionTerritory: false, aliases: ['hp'] },
  { code: '03', name: 'Punjab', isUnionTerritory: false, aliases: ['pb'] },
  { code: '04', name: 'Chandigarh', isUnionTerritory: true, aliases: ['ch'] },
  { code: '05', name: 'Uttarakhand', isUnionTerritory: false, aliases: ['uttaranchal', 'uk', 'ua'] },
  { code: '06', name: 'Haryana', isUnionTerritory: false, aliases: ['hr'] },
  { code: '07', name: 'Delhi', isUnionTerritory: false, aliases: ['new delhi', 'nct of delhi', 'dl'] },
  { code: '08', name: 'Rajasthan', isUnionTerritory: false, aliases: ['rj'] },
  { code: '09', name: 'Uttar Pradesh', isUnionTerritory: false, aliases: ['up'] },
  { code: '10', name: 'Bihar', isUnionTerritory: false, aliases: ['br'] },
  { code: '11', name: 'Sikkim', isUnionTerritory: false, aliases: ['sk'] },
  { code: '12', name: 'Arunachal Pradesh', isUnionTerritory: false, aliases: ['ar'] },
  { code: '13', name: 'Nagaland', isUnionTerritory: false, aliases: ['nl'] },
  { code: '14', name: 'Manipur', isUnionTerritory: false, aliases: ['mn'] },
  { code: '15', name: 'Mizoram', isUnionTerritory: false, aliases: ['mz'] },
  { code: '16', name: 'Tripura', isUnionTerritory: false, aliases: ['tr'] },
  { code: '17', name: 'Meghalaya', isUnionTerritory: false, aliases: ['ml'] },
  { code: '18', name: 'Assam', isUnionTerritory: false, aliases: ['as'] },
  { code: '19', name: 'West Bengal', isUnionTerritory: false, aliases: ['wb'] },
  { code: '20', name: 'Jharkhand', isUnionTerritory: false, aliases: ['jh'] },
  { code: '21', name: 'Odisha', isUnionTerritory: false, aliases: ['orissa', 'od', 'or'] },
  { code: '22', name: 'Chhattisgarh', isUnionTerritory: false, aliases: ['cg', 'ct'] },
  { code: '23', name: 'Madhya Pradesh', isUnionTerritory: false, aliases: ['mp'] },
  { code: '24', name: 'Gujarat', isUnionTerritory: false, aliases: ['gj', 'gujrat'] },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', isUnionTerritory: true, aliases: ['daman and diu', 'dadra and nagar haveli', 'dn', 'dd', 'dnhdd'] },
  { code: '27', name: 'Maharashtra', isUnionTerritory: false, aliases: ['mh'] },
  { code: '28', name: 'Andhra Pradesh (Old)', isUnionTerritory: false },
  { code: '29', name: 'Karnataka', isUnionTerritory: false, aliases: ['ka'] },
  { code: '30', name: 'Goa', isUnionTerritory: false, aliases: ['ga'] },
  { code: '31', name: 'Lakshadweep', isUnionTerritory: true, aliases: ['ld'] },
  { code: '32', name: 'Kerala', isUnionTerritory: false, aliases: ['kl'] },
  { code: '33', name: 'Tamil Nadu', isUnionTerritory: false, aliases: ['tamilnadu', 'tn'] },
  { code: '34', name: 'Puducherry', isUnionTerritory: false, aliases: ['pondicherry', 'py'] },
  { code: '35', name: 'Andaman and Nicobar Islands', isUnionTerritory: true, aliases: ['andaman and nicobar', 'andaman & nicobar', 'an'] },
  { code: '36', name: 'Telangana', isUnionTerritory: false, aliases: ['ts', 'tg'] },
  { code: '37', name: 'Andhra Pradesh', isUnionTerritory: false, aliases: ['ap'] },
  { code: '38', name: 'Ladakh', isUnionTerritory: true, aliases: ['la'] },
];

const INDIAN_GST_BY_CODE = new Map<string, IndianGstStateInfo>(INDIAN_GST_STATES.map((s) => [s.code, s]));

/**
 * Extracts a canonical 2-digit Indian GST state code from GSTIN, explicit stateCode,
 * state name, or address string. Never fabricates a state if none is present.
 */
export function resolveIndianGstState(input: {
  gstin?: string | null;
  stateCode?: string | null;
  state?: string | null;
  address?: string | null;
}): IndianGstStateInfo | null {
  const gstin = (input.gstin ?? '').trim().toUpperCase();
  if (/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    const found = INDIAN_GST_BY_CODE.get(gstin.slice(0, 2));
    if (found) return found;
  }
  const rawCode = (input.stateCode ?? '').trim().padStart(2, '0');
  if (/^\d{2}$/.test(rawCode) && INDIAN_GST_BY_CODE.has(rawCode)) {
    return INDIAN_GST_BY_CODE.get(rawCode)!;
  }
  const stateText = (input.state ?? '').trim().toLowerCase();
  if (stateText) {
    for (const s of INDIAN_GST_STATES) {
      if (s.name.toLowerCase() === stateText || s.aliases?.includes(stateText)) {
        return s;
      }
    }
  }
  const addr = (input.address ?? '').toLowerCase();
  if (addr) {
    for (const s of INDIAN_GST_STATES) {
      if (s.name.length >= 4 && new RegExp(`\\b${s.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(addr)) {
        return s;
      }
    }
  }
  return null;
}

/**
 * Automatically determines Indian GST supply type (`intrastate` -> CGST+SGST,
 * `ut` -> CGST+UTGST, `interstate` -> IGST, `export` -> international) from seller
 * and buyer state/GSTIN/country details.
 */
export function resolveTaxSupplyType(
  seller: { gstin?: string | null; stateCode?: string | null; state?: string | null; address?: string | null; country?: string | null },
  buyer: { gstin?: string | null; stateCode?: string | null; state?: string | null; address?: string | null; country?: string | null },
): 'intrastate' | 'interstate' | 'ut' | 'export' | null {
  const buyerCountry = (buyer.country ?? '').trim().toLowerCase();
  const sellerCountry = (seller.country ?? '').trim().toLowerCase();
  const buyerIsForeign =
    Boolean(buyerCountry) && !/^(in|ind|india|republic of india)$/i.test(buyerCountry);
  const sellerIsIndia =
    !sellerCountry || /^(in|ind|india|republic of india)$/i.test(sellerCountry) || Boolean(resolveIndianGstState(seller));
  if (buyerIsForeign && sellerIsIndia) {
    return 'export';
  }
  const sellerState = resolveIndianGstState(seller);
  const buyerState = resolveIndianGstState(buyer);
  if (sellerState && buyerState) {
    if (sellerState.code === buyerState.code) {
      return sellerState.isUnionTerritory ? 'ut' : 'intrastate';
    }
    return 'interstate';
  }
  return null;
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
  lineDiscountTotal?: string;
  discountTotal: string;
  orderDiscountMode?: 'none' | 'percent' | 'fixed';
  orderDiscountPct?: string | null;
  orderDiscountAmount?: string | null;
  freightMode?: FreightChargeInput['mode'];
  freightAmount?: string | null;
  freightTaxable?: boolean;
  additionalCharges?: ComputedAdditionalCharge[];
  additionalChargesTotal?: string;
  additionalChargesTaxTotal?: string;
  productTaxTotal?: string | null;
  supplyType?: 'intrastate' | 'interstate' | 'ut' | 'export' | 'none' | null;
  taxConfirmed: boolean;
  taxInclusive: boolean;
  taxLabel: string;
  taxRate: string | null;
  taxAmount: string | null;
  taxComponents?: TaxBreakdownComponent[];
  grandTotal: string | null;
  unconfirmedReasons: string[];
}

function normalizeTaxRateDecimal(raw: string | number | null | undefined): Decimal | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  try {
    const d = new Decimal(String(raw).trim().replace(/%/g, ''));
    if (!d.isFinite() || d.lt(0)) return null;
    return d.gt(1) ? d.div(100) : d;
  } catch {
    return null;
  }
}

/**
 * Decimal-safe, currency-consistent total calculator.
 * Canonical order: line unit × qty → per-line discounts (% or fixed) → order discount (% or fixed) →
 * per-line taxes + additional charges & their taxes → statutory CGST/SGST/UTGST/IGST breakdown → grand total.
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
  additionalCharges?: AdditionalChargeInput[] | null,
): CommercialTotalsResult {
  const active = lines.filter((l) => !l.excluded);
  const currencies = [...new Set(active.map((l) => l.currency?.trim().toUpperCase()).filter((c): c is string => Boolean(c)))];
  if (freight?.mode === 'chargeable' && freight.currency) {
    const fc = freight.currency.trim().toUpperCase();
    if (fc && !currencies.includes(fc)) currencies.push(fc);
  }
  for (const ch of additionalCharges ?? []) {
    if (ch.currency) {
      const cc = ch.currency.trim().toUpperCase();
      if (cc && !currencies.includes(cc)) currencies.push(cc);
    }
  }
  const unconfirmedReasons: string[] = [];

  if (currencies.length > 1) {
    unconfirmedReasons.push(`Mixed currencies (${currencies.join(', ')}) cannot be summed without an authorized FX rate.`);
    return {
      currency: null,
      mixedCurrencies: currencies,
      grossSubtotal: null,
      subtotal: null,
      lineDiscountTotal: '0.00',
      discountTotal: '0.00',
      freightMode: freight?.mode ?? 'inapplicable',
      freightAmount: null,
      freightTaxable: Boolean(freight?.taxable),
      additionalCharges: [],
      additionalChargesTotal: '0.00',
      additionalChargesTaxTotal: '0.00',
      supplyType: tax.supplyType ?? null,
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
  let lineDiscountTotalDec = new Decimal(0);
  let discountTotal = new Decimal(0);
  let hasMissingPriceOrQty = false;

  const lineNetRecords: Array<{ net: Decimal; taxRateOverride: Decimal | null }> = [];

  for (const line of active) {
    if (line.unitPrice === null || line.quantity === null) {
      hasMissingPriceOrQty = true;
      continue;
    }
    const qty = new Decimal(line.quantity);
    const unit = new Decimal(line.unitPrice);
    const discPct = line.discountPct ? new Decimal(line.discountPct) : new Decimal(0);
    const fixedDisc =
      line.discountAmount && String(line.discountAmount).trim() !== ''
        ? Decimal.max(0, new Decimal(String(line.discountAmount).replace(/,/g, '')))
        : new Decimal(0);
    const gross = unit.times(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const pctDisc = gross.times(discPct).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const disc = Decimal.min(gross, pctDisc.plus(fixedDisc)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const net = gross.minus(disc).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grossSubtotal = grossSubtotal.plus(gross);
    subtotal = subtotal.plus(net);
    lineDiscountTotalDec = lineDiscountTotalDec.plus(disc);
    discountTotal = discountTotal.plus(disc);
    lineNetRecords.push({
      net,
      taxRateOverride: normalizeTaxRateDecimal(line.taxRatePct),
    });
  }

  const preOrderDiscountSubtotal = subtotal;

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

  // Evaluate structured additional charges (shipping, freight, packaging, handling, installation, custom)
  const validAdditionalCharges = (additionalCharges ?? []).filter((ch) => {
    try {
      return new Decimal(String(ch.amount ?? '0').replace(/,/g, '')).gte(0);
    } catch {
      return false;
    }
  });
  let additionalChargesTotalDec = new Decimal(0);
  let additionalChargesTaxTotalDec = new Decimal(0);
  const computedAdditionalCharges: ComputedAdditionalCharge[] = [];

  const defaultRateDec = tax.configured && tax.defaultRate !== null ? normalizeTaxRateDecimal(tax.defaultRate) : null;
  const hasPerLineTaxOverrides = lineNetRecords.some((r) => r.taxRateOverride !== null);
  const hasAnyChargeExplicitTax = validAdditionalCharges.some(
    (ch) => ch.taxable !== false && normalizeTaxRateDecimal(ch.taxRatePct) !== null,
  );

  // Tax is confirmed when workspace/document tax is configured OR explicit per-line/charge tax rates are supplied
  const effectiveTaxConfigured = Boolean((tax.configured && defaultRateDec !== null) || hasPerLineTaxOverrides || hasAnyChargeExplicitTax);

  if (!effectiveTaxConfigured) {
    for (const ch of validAdditionalCharges) {
      const amt = new Decimal(String(ch.amount).replace(/,/g, '')).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      additionalChargesTotalDec = additionalChargesTotalDec.plus(amt);
      computedAdditionalCharges.push({
        id: ch.id,
        category: ch.category,
        label: ch.label,
        amount: amt.toFixed(2),
        taxable: Boolean(ch.taxable),
        taxRatePct: null,
        taxAmount: '0.00',
        totalAmount: amt.toFixed(2),
      });
    }
    unconfirmedReasons.push('Workspace tax/GST rules are not configured; tax and final total remain unconfirmed.');
    return {
      currency: currencies[0] ?? null,
      mixedCurrencies: [],
      grossSubtotal: active.length > 0 ? grossSubtotal.toFixed(2) : null,
      subtotal: active.length > 0 ? subtotal.toFixed(2) : null,
      lineDiscountTotal: lineDiscountTotalDec.toFixed(2),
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
      additionalCharges: computedAdditionalCharges,
      additionalChargesTotal: additionalChargesTotalDec.toFixed(2),
      additionalChargesTaxTotal: '0.00',
      productTaxTotal: null,
      supplyType: tax.supplyType ?? null,
      taxConfirmed: false,
      taxInclusive: tax.taxInclusive,
      taxLabel: tax.taxLabel || 'Tax unconfirmed',
      taxRate: null,
      taxAmount: null,
      grandTotal: null,
      unconfirmedReasons,
    };
  }

  const fallbackRate = defaultRateDec ?? new Decimal(0);
  // Bucket taxable bases by exact tax rate so multi-rate lines + charges compute with 100% accounting precision
  const rateBuckets = new Map<string, { rate: Decimal; taxableBase: Decimal; taxAmount: Decimal }>();
  const addTaxToBucket = (rate: Decimal, base: Decimal, taxAmt: Decimal) => {
    const key = rate.toFixed(6);
    const existing = rateBuckets.get(key);
    if (existing) {
      existing.taxableBase = existing.taxableBase.plus(base);
      existing.taxAmount = existing.taxAmount.plus(taxAmt);
    } else {
      rateBuckets.set(key, { rate, taxableBase: base, taxAmount: taxAmt });
    }
  };

  let productTaxTotalDec = new Decimal(0);
  if (!hasPerLineTaxOverrides) {
    // Fast canonical path: single uniform rate on subtotal + taxable freight (100% bit-identical to legacy math)
    const taxableProductAndFreight = freightTaxable && !freightUnresolved ? subtotal.plus(freightDec) : subtotal;
    if (tax.taxInclusive) {
      const divisor = new Decimal(1).plus(fallbackRate);
      const base = taxableProductAndFreight.div(divisor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      productTaxTotalDec = taxableProductAndFreight.minus(base).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      addTaxToBucket(fallbackRate, taxableProductAndFreight, productTaxTotalDec);
    } else {
      productTaxTotalDec = taxableProductAndFreight.times(fallbackRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      addTaxToBucket(fallbackRate, taxableProductAndFreight, productTaxTotalDec);
    }
  } else {
    // Per-line tax rate path (with proportional order-discount allocation)
    const orderScale =
      orderDiscountAmountDec.gt(0) && preOrderDiscountSubtotal.gt(0)
        ? subtotal.div(preOrderDiscountSubtotal)
        : new Decimal(1);
    for (const rec of lineNetRecords) {
      const effBase = rec.net.times(orderScale).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const lineRate = rec.taxRateOverride ?? fallbackRate;
      let lineTax: Decimal;
      if (tax.taxInclusive) {
        const base = effBase.div(new Decimal(1).plus(lineRate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        lineTax = effBase.minus(base).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      } else {
        lineTax = effBase.times(lineRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
      productTaxTotalDec = productTaxTotalDec.plus(lineTax);
      if (lineRate.gt(0)) addTaxToBucket(lineRate, effBase, lineTax);
    }
    if (freightTaxable && !freightUnresolved && freightDec.gt(0)) {
      const frTax = tax.taxInclusive
        ? freightDec.minus(freightDec.div(new Decimal(1).plus(fallbackRate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP))
        : freightDec.times(fallbackRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      productTaxTotalDec = productTaxTotalDec.plus(frTax);
      if (fallbackRate.gt(0)) addTaxToBucket(fallbackRate, freightDec, frTax);
    }
  }

  // Evaluate each additional charge independently with its own tax rate (or fallback rate if taxable)
  for (const ch of validAdditionalCharges) {
    const amt = new Decimal(String(ch.amount).replace(/,/g, '')).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    additionalChargesTotalDec = additionalChargesTotalDec.plus(amt);
    const isTaxable = ch.taxable !== false;
    const chRate = isTaxable ? (normalizeTaxRateDecimal(ch.taxRatePct) ?? fallbackRate) : new Decimal(0);
    let chTax = new Decimal(0);
    if (isTaxable && chRate.gt(0)) {
      if (tax.taxInclusive) {
        const base = amt.div(new Decimal(1).plus(chRate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        chTax = amt.minus(base).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      } else {
        chTax = amt.times(chRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
      addTaxToBucket(chRate, amt, chTax);
    }
    additionalChargesTaxTotalDec = additionalChargesTaxTotalDec.plus(chTax);
    const chTotal = tax.taxInclusive ? amt : amt.plus(chTax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    computedAdditionalCharges.push({
      id: ch.id,
      category: ch.category,
      label: ch.label,
      amount: amt.toFixed(2),
      taxable: isTaxable,
      taxRatePct: isTaxable && chRate.gt(0) ? chRate.times(100).toFixed(2).replace(/\.00$/, '') : null,
      taxAmount: chTax.toFixed(2),
      totalAmount: chTotal.toFixed(2),
    });
  }

  const totalTaxDec = productTaxTotalDec.plus(additionalChargesTaxTotalDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const nonTaxableFreight = !freightTaxable && !freightUnresolved ? freightDec : new Decimal(0);
  const taxableFreight = freightTaxable && !freightUnresolved ? freightDec : new Decimal(0);

  const grandTotal = tax.taxInclusive
    ? subtotal.plus(taxableFreight).plus(nonTaxableFreight).plus(additionalChargesTotalDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : subtotal
        .plus(taxableFreight)
        .plus(nonTaxableFreight)
        .plus(additionalChargesTotalDec)
        .plus(totalTaxDec)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const taxComponents: TaxBreakdownComponent[] = [];
  const isGst = tax.taxMode === 'gst' || /gst/i.test(tax.taxLabel);
  const supply = tax.supplyType ?? null;
  if (totalTaxDec.gt(0) && isGst && (supply === 'intrastate' || supply === 'ut' || supply === 'interstate')) {
    const sortedBuckets = [...rateBuckets.values()]
      .filter((b) => b.rate.gt(0) && b.taxAmount.gt(0))
      .sort((a, b) => a.rate.comparedTo(b.rate));
    for (const bucket of sortedBuckets) {
      if (supply === 'intrastate' || supply === 'ut') {
        const halfRate = bucket.rate.div(2);
        const halfLabel = halfRate.times(100).toFixed(2).replace(/\.00$/, '');
        const cgst = bucket.taxAmount.div(2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const sgst = bucket.taxAmount.minus(cgst).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        taxComponents.push(
          {
            code: 'CGST',
            label: `CGST (${halfLabel}%)`,
            rate: halfRate.toString(),
            taxableBase: bucket.taxableBase.toFixed(2),
            amount: cgst.toFixed(2),
          },
          {
            code: supply === 'ut' ? 'UTGST' : 'SGST',
            label: `${supply === 'ut' ? 'UTGST' : 'SGST'} (${halfLabel}%)`,
            rate: halfRate.toString(),
            taxableBase: bucket.taxableBase.toFixed(2),
            amount: sgst.toFixed(2),
          },
        );
      } else {
        const pctLabel = bucket.rate.times(100).toFixed(2).replace(/\.00$/, '');
        taxComponents.push({
          code: 'IGST',
          label: `IGST (${pctLabel}%)`,
          rate: bucket.rate.toString(),
          taxableBase: bucket.taxableBase.toFixed(2),
          amount: bucket.taxAmount.toFixed(2),
        });
      }
    }
  }

  const canComputeTotals = active.length > 0 && !hasMissingPriceOrQty && !freightUnresolved;

  return {
    currency: currencies[0] ?? null,
    mixedCurrencies: [],
    grossSubtotal: active.length > 0 ? grossSubtotal.toFixed(2) : null,
    subtotal: active.length > 0 ? subtotal.toFixed(2) : null,
    lineDiscountTotal: lineDiscountTotalDec.toFixed(2),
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
    additionalCharges: computedAdditionalCharges,
    additionalChargesTotal: additionalChargesTotalDec.toFixed(2),
    additionalChargesTaxTotal: additionalChargesTaxTotalDec.toFixed(2),
    productTaxTotal: canComputeTotals ? productTaxTotalDec.toFixed(2) : null,
    supplyType: supply,
    taxConfirmed: true,
    taxInclusive: tax.taxInclusive,
    taxLabel: tax.taxLabel,
    taxRate: fallbackRate.toString(),
    taxAmount: canComputeTotals ? totalTaxDec.toFixed(2) : null,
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
