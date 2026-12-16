/**
 * Backward-compatible entry point over the 20-template QuoteDocument renderer.
 * Preserves the `DraftQuotePdfModel` signature while normalizing `taxConfirmed`
 * / legacy `taxConfigured`, gross/discount/net totals, and delegating to the
 * typed template registry.
 */
import {
  computeCanonicalLineAmounts,
  normalizeCanonicalTotals,
  type QuoteDocument,
  type QuoteTemplateId,
} from '../templates/quote-document.model.js';
import { renderQuoteDocumentHtml } from '../templates/template-registry.js';

export interface DraftQuotePdfModel {
  workspaceName: string;
  draftCode: string;
  versionNumber: number;
  createdAt: string;
  buyerName: string | null;
  effectiveAudience: 'buyer' | 'internal';
  currency: string | null;
  approvalStatus: string;
  snapshotDigest: string;
  templateId?: QuoteTemplateId;
  templateVersion?: string;
  isPreview?: boolean;
  terms: {
    validityDays?: number;
    paymentTerms?: string;
    deliveryTerms?: string;
    notes?: string;
  };
  includedLines: Array<{
    ordinal: number;
    itemCode: string | null;
    itemTitle: string | null;
    requirementText: string;
    quotedQuantity: string | null;
    unit: string | null;
    billingBasis: string | null;
    unitPrice: string | null;
    discountPct: string;
    lineSubtotal: string | null;
    stockStatus: string;
    priceEvidenceId: string | null;
  }>;
  excludedLines: Array<{
    ordinal: number;
    requirementText: string;
    reason: string;
  }>;
  totals: {
    currency?: string | null;
    grossSubtotal?: string | null;
    subtotal: string | null;
    discountTotal: string | null;
    taxableAmount?: string | null;
    taxAmount: string | null;
    taxLabel: string;
    taxConfirmed?: boolean;
    taxConfigured?: boolean;
    taxInclusive?: boolean;
    taxRate?: string | null;
    grandTotal: string | null;
    mixedCurrencies?: string[];
    unconfirmedReasons?: string[];
  };
}

export function renderDraftQuoteHtml(model: DraftQuotePdfModel): string {
  const includedLines = model.includedLines.map((l) => {
    const computed = computeCanonicalLineAmounts({
      unitPrice: l.unitPrice,
      quotedQuantity: l.quotedQuantity,
      discountPct: l.discountPct,
    });
    return {
      ordinal: l.ordinal,
      itemCode: l.itemCode,
      itemTitle: l.itemTitle || l.requirementText,
      itemKind: 'product_variant',
      requirementText: l.requirementText,
      requestedQuantity: l.quotedQuantity,
      quotedQuantity: l.quotedQuantity,
      unit: l.unit,
      billingBasis: l.billingBasis,
      unitPrice: l.unitPrice,
      currency: model.currency,
      discountPct: l.discountPct,
      lineGross: computed.lineGross,
      lineDiscount: computed.lineDiscount,
      lineSubtotal: l.lineSubtotal ?? computed.lineSubtotal,
      stockStatus: l.stockStatus,
      priceEvidenceId: l.priceEvidenceId,
    };
  });

  const totals = normalizeCanonicalTotals(
    { ...model.totals, currency: model.totals.currency ?? model.currency },
    includedLines,
  );

  const doc: QuoteDocument = {
    draftCode: model.draftCode,
    versionNumber: model.versionNumber,
    isPreview: Boolean(model.isPreview),
    createdAt: model.createdAt,
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    effectiveAudience: model.effectiveAudience,
    approvalStatus: model.approvalStatus,
    snapshotDigest: model.snapshotDigest,
    templateId: model.templateId ?? '01-executive-letter',
    templateVersion: model.templateVersion ?? '1.0.0',
    seller: { legalName: model.workspaceName },
    buyer: { legalName: model.buyerName?.trim() || '' },
    includedLines,
    excludedLines: model.excludedLines,
    totals,
    terms: model.terms,
  };

  return renderQuoteDocumentHtml(doc).html;
}
