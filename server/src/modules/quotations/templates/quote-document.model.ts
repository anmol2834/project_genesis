/**
 * Canonical QuoteDocument model shared across collaborative review, internal
 * lightweight preview, template selection, and all 20 PDF layouts (Sections 6–8).
 *
 * Guarantees:
 *  - Single validated source of truth for taxConfirmed (with legacy taxConfigured adapter).
 *  - Separates Gross, Discount, Net Subtotal, Tax, and Grand Total so discounts
 *    are NEVER subtracted twice.
 *  - Strictly distinguishes Seller (workspace trusted data), Buyer, Ship-To,
 *    Issuer, and Recipient.
 *  - Buyer-safe copy strips internal margins, raw evidence UUIDs, private stock
 *    internals, and reviewer notes.
 */
import { Decimal } from 'decimal.js';

export type LegacyQuoteTemplateId =
  | '01-executive-letter'
  | '02-precision-ledger'
  | '03-product-spotlight'
  | '04-technical-schedule'
  | '05-service-scope'
  | '06-milestone-proposal'
  | '07-recurring-plans'
  | '08-maintenance-coverage'
  | '09-supply-install'
  | '10-rfq-compliance'
  | '11-multiple-sites'
  | '12-quantity-tiers'
  | '13-comparison-brief'
  | '14-time-materials'
  | '15-rental-schedule'
  | '16-dispatch-plan'
  | '17-tax-breakdown'
  | '18-international-offer'
  | '19-studio-proposal'
  | '20-tender-dossier';

export type QuoteTemplateId =
  | LegacyQuoteTemplateId
  | `prod-${string}`
  | `serv-${string}`
  | `custom-${string}`;

export interface QuotePartyBlock {
  legalName: string;
  tradingName?: string | null;
  contactName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  stateCode?: string | null;
  postalCode?: string | null;
  cityStateZip?: string | null;
  country?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  taxId?: string | null;
  registrationLabel?: string | null;
}

export interface QuoteBankDetails {
  bankName?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  ifscCode?: string | null;
  branchName?: string | null;
  swiftCode?: string | null;
  upiId?: string | null;
  notes?: string | null;
}

export interface QuoteAdditionalChargeDoc {
  id: string;
  category: 'shipping' | 'freight' | 'packaging' | 'handling' | 'installation' | 'custom';
  label: string;
  amount: string;
  taxable: boolean;
  taxRatePct?: string | null;
  taxAmount: string;
  totalAmount: string;
}

export interface QuoteSellerLogo {
  assetId?: string | null;
  sha256: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUri: string;
  widthPx: number;
  heightPx: number;
}

export interface QuoteDocumentLine {
  ordinal: number;
  lineId?: string;
  buyerRef?: string | null;
  itemCode: string | null;
  itemTitle: string;
  itemKind: 'product_variant' | 'service_offering' | 'custom_item' | string;
  requirementText: string;
  description?: string | null;
  hsnSacCode?: string | null;
  siteName?: string | null;
  siteAddress?: string | null;
  location?: string | null;
  scheduleGroup?: 'material' | 'labor' | 'setup' | 'recurring' | 'expense' | 'deposit' | 'lot' | 'option' | null;
  requestedQuantity: string | null;
  quotedQuantity: string | null;
  unit: string | null;
  billingBasis: string | null;
  unitPrice: string | null;
  catalogUnitPrice?: string | null;
  priceOverridden?: boolean;
  currency: string | null;
  discountPct: string;
  discountAmount?: string | null;
  lineGross: string | null;
  lineDiscount: string | null;
  lineSubtotal: string | null;
  taxRatePct?: string | null;
  taxAmount?: string | null;
  stockStatus: string;
  complianceStatus?: 'compliant' | 'deviation' | 'partial' | 'excluded' | null;
  complianceNote?: string | null;
  requestedSpec?: string | null;
  offeredSpec?: string | null;
  phaseName?: string | null;
  deliverable?: string | null;
  milestonePct?: string | null;
  dispatchLot?: string | null;
  dispatchDate?: string | null;
  dispatchConfirmed?: boolean;
  rentalStartDate?: string | null;
  rentalEndDate?: string | null;
  rentalDurationLabel?: string | null;
  securityDeposit?: string | null;
  tierBreaks?: Array<{ minQty: string; unitPrice: string; selected?: boolean }>;
  optionGroup?: string | null;
  isAlternativeExcludedFromTotal?: boolean;
  priceEvidenceId?: string | null;
}

export interface QuoteExcludedLine {
  ordinal: number;
  buyerRef?: string | null;
  requirementText: string;
  reason: string;
}

export interface QuoteCanonicalTotals {
  currency: string | null;
  mixedCurrencies: string[];
  grossSubtotal: string | null;
  discountTotal: string;
  orderDiscountMode?: 'none' | 'percent' | 'fixed';
  orderDiscountPct?: string | null;
  orderDiscountAmount?: string | null;
  /** Net subtotal after discounts (= grossSubtotal - discountTotal). */
  subtotal: string | null;
  taxConfirmed: boolean;
  taxInclusive: boolean;
  taxLabel: string;
  taxRate: string | null;
  taxAmount: string | null;
  grandTotal: string | null;
  unconfirmedReasons: string[];
  freightMode?: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved' | null;
  freightAmount?: string | null;
  freightLabel?: string | null;
  additionalCharges?: QuoteAdditionalChargeDoc[];
  additionalChargesTotal?: string | null;
  additionalChargesTaxTotal?: string | null;
  supplyType?: 'intrastate' | 'interstate' | 'ut' | 'export' | 'none' | null;
  taxBreakdown?: Array<{ label: string; ratePct: string; amount: string; code?: string }>;
  /** Optional separately-labeled refundable deposit (never folded into rental charge). */
  refundableDepositTotal?: string | null;
}

export type QuoteDocumentLifecycleState = 'preview' | 'draft' | 'pending_approval' | 'approved' | 'issued';

export interface QuoteCustomField {
  id: string;
  label: string;
  value: string;
  placement: 'header' | 'buyer' | 'summary' | 'footer';
}

export interface QuoteHiddenSections {
  sellerHeader?: boolean;
  greeting?: boolean;
  buyerBlock?: boolean;
  skuCodes?: boolean;
  stockColumn?: boolean;
  discountColumn?: boolean;
  shipTo?: boolean;
  terms?: boolean;
  notes?: boolean;
  signatory?: boolean;
  footer?: boolean;
}

export interface QuoteDocumentConfig {
  documentTitle?: string | null;
  greetingText?: string | null;
  quoteDate?: string | null;
  referenceCode?: string | null;
  sellerOverrides?: {
    legalName?: string | null;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
    website?: string | null;
    taxId?: string | null;
  } | null;
  taxOverride?: {
    enabled?: boolean;
    label?: string | null;
    ratePct?: number | null;
    inclusive?: boolean;
  } | null;
  customFields?: QuoteCustomField[];
  hiddenSections?: QuoteHiddenSections;
}

export interface QuoteDocument {
  /** Official draft code (omitted / marked PREVIEW during unconfirmed internal preview). */
  draftCode: string;
  versionNumber: number;
  isPreview: boolean;
  /** Truthful lifecycle state governing DRAFT watermark & issued timestamp rendering. */
  lifecycleState?: QuoteDocumentLifecycleState;
  issuedAt?: string | null;
  createdAt: string;
  validUntil?: string | null;
  timezone: string;
  locale: string;
  effectiveAudience: 'buyer' | 'internal';
  approvalStatus: string;
  snapshotDigest: string;
  templateId: QuoteTemplateId;
  templateVersion: string;
  documentTitle?: string | null;
  referenceNumber?: string | null;
  projectTitle?: string | null;
  incoterms?: string | null;
  portOfLoading?: string | null;
  portOfDischarge?: string | null;
  seller: QuotePartyBlock;
  sellerLogo?: QuoteSellerLogo | null;
  sellerSignature?: QuoteSellerLogo | null;
  buyer: QuotePartyBlock;
  shipTo?: QuotePartyBlock | null;
  includedLines: QuoteDocumentLine[];
  excludedLines: QuoteExcludedLine[];
  totals: QuoteCanonicalTotals;
  terms: {
    validityDays?: number;
    paymentTerms?: string;
    deliveryTerms?: string;
    warrantyTerms?: string;
    inclusions?: string[];
    exclusions?: string[];
    assumptions?: string[];
    notes?: string;
  };
  bankDetails?: QuoteBankDetails | null;
  signatory?: {
    name?: string | null;
    title?: string | null;
    department?: string | null;
  } | null;
  documentConfig?: QuoteDocumentConfig | null;
}

/**
 * Normalizes both current (`taxConfirmed` + `grossSubtotal`) and legacy
 * (`taxConfigured` without `grossSubtotal`) snapshot totals into a single
 * canonical `QuoteCanonicalTotals` contract without unchecked casts.
 */
export function normalizeCanonicalTotals(
  raw: Record<string, unknown> | null | undefined,
  lines?: Array<{
    unitPrice?: string | null;
    quotedQuantity?: string | null;
    discountPct?: string | null;
    lineSubtotal?: string | null;
  }>,
): QuoteCanonicalTotals {
  const obj = raw ?? {};
  const taxConfirmed =
    typeof obj.taxConfirmed === 'boolean'
      ? obj.taxConfirmed
      : typeof obj.taxConfigured === 'boolean'
        ? obj.taxConfigured
        : Boolean(obj.taxAmount !== null && obj.taxAmount !== undefined && obj.taxRate !== null && obj.taxRate !== undefined);

  const subtotal = typeof obj.subtotal === 'string' ? obj.subtotal : null;
  const discountTotal = typeof obj.discountTotal === 'string' ? obj.discountTotal : '0.00';

  let grossSubtotal = typeof obj.grossSubtotal === 'string' ? obj.grossSubtotal : null;
  if (grossSubtotal === null && subtotal !== null) {
    try {
      grossSubtotal = new Decimal(subtotal).plus(new Decimal(discountTotal || '0')).toFixed(2);
    } catch {
      grossSubtotal = subtotal;
    }
  } else if (grossSubtotal === null && lines && lines.length > 0) {
    let acc = new Decimal(0);
    let any = false;
    for (const l of lines) {
      if (l.unitPrice && l.quotedQuantity) {
        acc = acc.plus(new Decimal(l.unitPrice).times(new Decimal(l.quotedQuantity)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
        any = true;
      }
    }
    if (any) grossSubtotal = acc.toFixed(2);
  }

  return {
    currency: typeof obj.currency === 'string' ? obj.currency : null,
    mixedCurrencies: Array.isArray(obj.mixedCurrencies) ? obj.mixedCurrencies.map(String) : [],
    grossSubtotal,
    discountTotal,
    orderDiscountMode:
      obj.orderDiscountMode === 'percent' || obj.orderDiscountMode === 'fixed' || obj.orderDiscountMode === 'none'
        ? obj.orderDiscountMode
        : undefined,
    orderDiscountPct: typeof obj.orderDiscountPct === 'string' ? obj.orderDiscountPct : null,
    orderDiscountAmount: typeof obj.orderDiscountAmount === 'string' ? obj.orderDiscountAmount : null,
    subtotal,
    taxConfirmed,
    taxInclusive: Boolean(obj.taxInclusive),
    taxLabel: typeof obj.taxLabel === 'string' && obj.taxLabel.trim() ? obj.taxLabel : taxConfirmed ? 'Tax' : 'Tax unconfirmed',
    taxRate: typeof obj.taxRate === 'string' ? obj.taxRate : null,
    taxAmount: typeof obj.taxAmount === 'string' ? obj.taxAmount : null,
    grandTotal: typeof obj.grandTotal === 'string' ? obj.grandTotal : null,
    unconfirmedReasons: Array.isArray(obj.unconfirmedReasons) ? obj.unconfirmedReasons.map(String) : [],
    freightMode:
      typeof obj.freightMode === 'string'
        ? (obj.freightMode as QuoteCanonicalTotals['freightMode'])
        : null,
    freightAmount: typeof obj.freightAmount === 'string' ? obj.freightAmount : null,
    freightLabel: typeof obj.freightLabel === 'string' ? obj.freightLabel : null,
    additionalCharges: Array.isArray(obj.additionalCharges)
      ? (obj.additionalCharges as QuoteAdditionalChargeDoc[])
      : undefined,
    additionalChargesTotal: typeof obj.additionalChargesTotal === 'string' ? obj.additionalChargesTotal : null,
    additionalChargesTaxTotal: typeof obj.additionalChargesTaxTotal === 'string' ? obj.additionalChargesTaxTotal : null,
    supplyType:
      obj.supplyType === 'intrastate' ||
      obj.supplyType === 'interstate' ||
      obj.supplyType === 'ut' ||
      obj.supplyType === 'export' ||
      obj.supplyType === 'none'
        ? obj.supplyType
        : null,
    taxBreakdown: Array.isArray(obj.taxBreakdown)
      ? (obj.taxBreakdown as Array<{ label: string; ratePct: string; amount: string; code?: string }>)
      : Array.isArray(obj.taxComponents)
        ? (obj.taxComponents as Array<{ code?: string; label: string; rate: string; amount: string }>).map((c) => {
            const rNum = Number(c.rate);
            const pctStr = Number.isFinite(rNum)
              ? String(rNum <= 1 ? Math.round(rNum * 10000) / 100 : rNum)
              : c.rate;
            return {
              code: c.code,
              label: c.label,
              ratePct: pctStr,
              amount: c.amount,
            };
          })
        : undefined,
    refundableDepositTotal: typeof obj.refundableDepositTotal === 'string' ? obj.refundableDepositTotal : null,
  };
}

/** Computes canonical per-line gross, discount (% and/or fixed), and net using Decimal ROUND_HALF_UP. */
export function computeCanonicalLineAmounts(line: {
  unitPrice: string | null;
  quotedQuantity: string | null;
  discountPct: string | number;
  discountAmount?: string | number | null;
}): { lineGross: string | null; lineDiscount: string | null; lineSubtotal: string | null } {
  if (!line.unitPrice || !line.quotedQuantity) {
    return { lineGross: null, lineDiscount: null, lineSubtotal: null };
  }
  try {
    const unit = new Decimal(line.unitPrice);
    const qty = new Decimal(line.quotedQuantity);
    const discPct = new Decimal(line.discountPct || 0);
    const fixedDisc =
      line.discountAmount !== undefined && line.discountAmount !== null && String(line.discountAmount).trim() !== ''
        ? Decimal.max(0, new Decimal(String(line.discountAmount).replace(/,/g, '')))
        : new Decimal(0);
    const gross = unit.times(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const pctDisc = gross.times(discPct).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const disc = Decimal.min(gross, pctDisc.plus(fixedDisc)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const net = gross.minus(disc).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
      lineGross: gross.toFixed(2),
      lineDiscount: disc.toFixed(2),
      lineSubtotal: net.toFixed(2),
    };
  } catch {
    return { lineGross: null, lineDiscount: null, lineSubtotal: null };
  }
}

/**
 * Summarizes quantities ONLY when all lines share a compatible unit.
 * Never prints "30 units" for a mix of RFT, hours, and pcs (Section 5 & 10).
 */
export function summarizeCompatibleQuantities(
  lines: Array<{ quotedQuantity: string | null; unit: string | null }>,
): string | null {
  const units = new Set<string>();
  let total = new Decimal(0);
  let count = 0;
  for (const l of lines) {
    if (!l.quotedQuantity) continue;
    try {
      const q = new Decimal(l.quotedQuantity);
      if (q.lte(0)) continue;
      const u = (l.unit ?? 'unit').trim().toLowerCase().replace(/s$/, '');
      units.add(u);
      total = total.plus(q);
      count += 1;
    } catch {
      return null;
    }
  }
  if (count === 0) return null;
  if (units.size > 1) return `${count} lines (mixed units)`;
  const singleUnit = [...units][0];
  const label = total.eq(1) ? singleUnit : `${singleUnit}s`;
  return `${total.toString()} ${label}`;
}
