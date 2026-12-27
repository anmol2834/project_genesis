/**
 * Shared safe HTML/CSS primitives for all 20 quotation PDF templates.
 *
 * Guarantees:
 *  - Every user/catalog string is HTML-escaped.
 *  - Currency formatting supports Indian grouping (₹1,23,456.00) and ISO currencies.
 *  - Optional blank blocks are omitted cleanly (no placeholder filler).
 *  - Seller logo renders ONLY from validated data:image/(png|jpeg|webp);base64 bytes;
 *    without a logo, renders a crisp typographic monogram/wordmark header.
 *  - Displays a clean preview indicator only during unconfirmed preview;
 *    confirmed final quotations render as clean, original commercial documents.
 */
import { Decimal } from 'decimal.js';
import type { QuoteCanonicalTotals, QuoteDocument, QuoteDocumentLine, QuotePartyBlock } from './quote-document.model.js';

export function esc(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtMoney(
  amount: string | number | null | undefined,
  currency: string | null | undefined,
  locale = 'en-IN',
): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  let num: number;
  try {
    num = new Decimal(String(amount).replace(/,/g, '')).toNumber();
  } catch {
    return esc(amount);
  }
  if (!Number.isFinite(num)) return esc(amount);
  const code = (currency || '').trim().toUpperCase();
  const fmtLocale = code === 'INR' ? 'en-IN' : locale || 'en-US';
  const formatted = new Intl.NumberFormat(fmtLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
  if (code === 'INR') return `₹${formatted}`;
  if (code === 'USD') return `USD $${formatted}`;
  if (code === 'EUR') return `EUR €${formatted}`;
  if (code === 'GBP') return `GBP £${formatted}`;
  return code ? `${code} ${formatted}` : formatted;
}

export function fmtDate(iso: string | null | undefined, locale = 'en-IN', tz?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  try {
    return new Intl.DateTimeFormat(locale || 'en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      ...(tz ? { timeZone: tz } : {}),
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function fmtQty(qty: string | null | undefined, unit: string | null | undefined): string {
  if (!qty) return '—';
  const cleanQty = qty.replace(/\.0+$/, '');
  const rawUnit = (unit ?? '').trim();
  const cleanUnit = rawUnit
    .replace(/^per[_\s]+/i, '')
    .replace(/_/g, ' ')
    .trim();
  return cleanUnit ? `${esc(cleanQty)} ${esc(cleanUnit)}` : esc(cleanQty);
}

export function hasBuyerInfo(buyer: QuotePartyBlock): boolean {
  return Boolean(
    buyer.legalName?.trim() ||
      buyer.contactName?.trim() ||
      buyer.email?.trim() ||
      buyer.phone?.trim() ||
      buyer.address?.trim() ||
      buyer.cityStateZip?.trim() ||
      buyer.country?.trim() ||
      buyer.taxId?.trim(),
  );
}

export function buyerDisplayName(doc: QuoteDocument): string {
  return (doc.buyer.legalName || doc.buyer.contactName || '').trim();
}

export function renderBuyerInline(buyer: QuotePartyBlock): string {
  const parts: string[] = [];
  const primary = buyer.legalName?.trim();
  const contact = buyer.contactName?.trim();
  if (primary) parts.push(`<strong>${esc(primary)}</strong>`);
  if (contact && contact !== primary) parts.push(esc(contact));
  if (buyer.phone?.trim()) parts.push(esc(buyer.phone.trim()));
  if (buyer.email?.trim()) parts.push(esc(buyer.email.trim()));
  if (buyer.taxId?.trim()) parts.push(`<span class="mono">${esc(buyer.registrationLabel || 'Tax ID')}: ${esc(buyer.taxId.trim())}</span>`);
  const addr = [buyer.address?.trim(), buyer.cityStateZip?.trim(), buyer.country?.trim()].filter(Boolean).join(', ');
  if (addr) parts.push(esc(addr));
  return parts.join(' · ');
}

/**
 * Returns ONLY structured product/service specification or deliverable text.
 * Never falls back to raw chat prompt text (requirementText) on client-facing PDFs.
 */
export function cleanLineSubtitle(line: QuoteDocumentLine): string | null {
  const candidates = [line.description, line.offeredSpec, line.deliverable];
  const titleNorm = (line.itemTitle || '').trim().toLowerCase();
  const codeNorm = (line.itemCode || '').trim().toLowerCase();
  for (const raw of candidates) {
    const cleaned = raw?.trim();
    if (!cleaned) continue;
    const norm = cleaned.toLowerCase();
    if (norm === titleNorm || (codeNorm && norm === codeNorm)) continue;
    return cleaned;
  }
  return null;
}

/**
 * Returns a clean availability badge ONLY when stock was actually verified or explicitly resolved.
 * Unverified / unknown / N/A stock is omitted so unmentioned fields never clutter the quotation.
 */
export function formatVerifiedStockBadge(stockStatus: string | null | undefined): string | null {
  switch ((stockStatus || '').trim().toLowerCase()) {
    case 'verified_sufficient':
      return 'In Stock';
    case 'insufficient':
      return 'Partial Stock';
    case 'stale':
      return 'Stock Re-check';
    case 'on_hand_only':
      return 'On Hand';
    case 'conflict_erp':
      return 'Stock Conflict';
    default:
      return null;
  }
}

export function hasAnyDiscount(doc: QuoteDocument): boolean {
  if (doc.documentConfig?.hiddenSections?.discountColumn) return false;
  return doc.includedLines.some((l) => Number(l.discountPct || 0) > 0);
}

export function hasAnyVerifiedStock(doc: QuoteDocument): boolean {
  if (doc.documentConfig?.hiddenSections?.stockColumn) return false;
  return doc.includedLines.some((l) => formatVerifiedStockBadge(l.stockStatus) !== null);
}

export function hasAnyHsnSac(doc: QuoteDocument): boolean {
  return doc.includedLines.some((l) => Boolean(l.hsnSacCode?.trim()));
}

export function computeDisplayTotalAmount(totals: QuoteCanonicalTotals): string | null {
  if (totals.grandTotal !== null && totals.grandTotal !== undefined && totals.grandTotal !== '') {
    return totals.grandTotal;
  }
  if (totals.subtotal === null || totals.subtotal === undefined || totals.subtotal === '') {
    return null;
  }
  try {
    let acc = new Decimal(String(totals.subtotal).replace(/,/g, ''));
    if (
      totals.freightMode === 'chargeable' &&
      totals.freightAmount !== null &&
      totals.freightAmount !== undefined &&
      totals.freightAmount !== ''
    ) {
      const fr = new Decimal(String(totals.freightAmount).replace(/,/g, ''));
      if (fr.gt(0)) acc = acc.plus(fr);
    }
    return acc.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
  } catch {
    return totals.subtotal;
  }
}

export function fmtBasis(basis: string | null | undefined): string {
  if (!basis) return 'Per unit';
  const norm = basis.trim().replace(/_/g, ' ');
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}

export function fmtApproval(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function renderSellerLogoOrMark(doc: QuoteDocument, opts?: { maxHeightPx?: number; inverted?: boolean }): string {
  const maxH = opts?.maxHeightPx ?? 42;
  const logo = doc.sellerLogo;
  const textColor = opts?.inverted ? '#ffffff' : '#0f172a';
  if (logo && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo.dataUri)) {
    return `<div style="display:inline-flex;align-items:center;gap:10px;max-width:100%;">
      <span style="display:inline-flex;align-items:center;justify-content:center;width:${maxH}px;height:${maxH}px;border-radius:7px;overflow:hidden;flex-shrink:0;background:${opts?.inverted ? 'rgba(255,255,255,0.12)' : '#ffffff'};"><img src="${logo.dataUri}" alt="${esc(doc.seller.legalName)}" style="width:100%;height:100%;object-fit:cover;display:block;" /></span>
      <span style="font-weight:700;font-size:14px;line-height:1.2;letter-spacing:-0.01em;color:${textColor};">${esc(doc.seller.legalName)}</span>
    </div>`;
  }
  const initials = doc.seller.legalName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || 'QP';
  const bg = opts?.inverted ? 'rgba(255,255,255,0.16)' : '#0f172a';
  const fg = '#ffffff';
  return `<div style="display:inline-flex;align-items:center;gap:9px;">
    <span style="display:inline-flex;align-items:center;justify-content:center;width:${Math.min(34, maxH)}px;height:${Math.min(34, maxH)}px;border-radius:7px;background:${bg};color:${fg};font-weight:700;font-size:13px;letter-spacing:0.04em;">${esc(initials)}</span>
    <span style="font-weight:700;font-size:15px;letter-spacing:-0.01em;color:${textColor};">${esc(doc.seller.legalName)}</span>
  </div>`;
}

export function renderPartyLines(party: QuotePartyBlock): string {
  const lines: string[] = [];
  if (party.tradingName && party.tradingName !== party.legalName) {
    lines.push(`<div class="p-sub">${esc(party.tradingName)}</div>`);
  }
  if (party.contactName) lines.push(`<div class="p-line">Attn: ${esc(party.contactName)}</div>`);
  if (party.address) lines.push(`<div class="p-line">${esc(party.address)}</div>`);
  const geo = [party.cityStateZip, party.country].filter(Boolean).join(', ');
  if (geo) lines.push(`<div class="p-line">${esc(geo)}</div>`);
  const contact = [party.email, party.phone].filter(Boolean).join(' · ');
  if (contact) lines.push(`<div class="p-line">${esc(contact)}</div>`);
  if (party.website) lines.push(`<div class="p-line">${esc(party.website)}</div>`);
  if (party.taxId) {
    lines.push(`<div class="p-line mono"><strong>${esc(party.registrationLabel || 'Tax ID')}:</strong> ${esc(party.taxId)}</div>`);
  }
  return lines.join('');
}

/**
 * Canonical totals block: clearly separates Gross, Discount, Net Subtotal,
 * Confirmed/Unconfirmed Tax, and Grand Total so discount is NEVER double-subtracted.
 */
export function renderTotalsRows(totals: QuoteCanonicalTotals, locale = 'en-IN'): string {
  const cur = totals.currency;
  const hasDiscount = Number(totals.discountTotal || 0) > 0;
  const hasChargeableFreight =
    totals.freightMode === 'chargeable' && totals.freightAmount !== null && totals.freightAmount !== undefined && Number(totals.freightAmount) > 0;
  const hasExplicitFreight =
    hasChargeableFreight || totals.freightMode === 'included' || totals.freightMode === 'waived' || totals.freightMode === 'unresolved';
  const rows: string[] = [];

  if (totals.mixedCurrencies.length > 1) {
    rows.push(
      `<div class="t-row t-warn"><span>Mixed currencies (${esc(totals.mixedCurrencies.join(', '))})</span><span>Cannot sum</span></div>`,
    );
    return rows.join('');
  }

  if (hasDiscount && totals.grossSubtotal !== null) {
    let effectivePctLabel: string | null = null;
    if (totals.orderDiscountMode === 'percent' && totals.orderDiscountPct && Number(totals.orderDiscountPct) > 0) {
      effectivePctLabel = `${String(Number(totals.orderDiscountPct))}% on Total`;
    } else if (totals.orderDiscountMode !== 'fixed') {
      try {
        const grossDec = new Decimal(String(totals.grossSubtotal).replace(/,/g, ''));
        const discDec = new Decimal(String(totals.discountTotal).replace(/,/g, ''));
        if (grossDec.gt(0) && discDec.gt(0)) {
          const pct = discDec.div(grossDec).times(100);
          const rounded = pct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const cleaned = rounded.toNumber().toString();
          if (Number(cleaned) > 0 && Number(cleaned) <= 100) {
            effectivePctLabel = `${cleaned}%`;
          }
        }
      } catch {
        effectivePctLabel = null;
      }
    }
    const orderDiscLabel =
      totals.orderDiscountMode === 'percent' && effectivePctLabel
        ? `Discount (${esc(effectivePctLabel)})`
        : totals.orderDiscountMode === 'fixed'
          ? 'Overall Discount'
          : effectivePctLabel
            ? `Total Discount (${esc(effectivePctLabel)})`
            : 'Total Discount';
    rows.push(`<div class="t-row"><span>Gross Amount</span><span class="mono">${fmtMoney(totals.grossSubtotal, cur, locale)}</span></div>`);
    rows.push(`<div class="t-row t-disc"><span>${orderDiscLabel}</span><span class="mono">-${fmtMoney(totals.discountTotal, cur, locale)}</span></div>`);
    rows.push(`<div class="t-row"><span>Net Subtotal</span><span class="mono">${fmtMoney(totals.subtotal, cur, locale)}</span></div>`);
  } else if (totals.taxConfirmed || hasExplicitFreight) {
    rows.push(`<div class="t-row"><span>Subtotal</span><span class="mono">${fmtMoney(totals.subtotal, cur, locale)}</span></div>`);
  }

  // Typed freight / shipping charge rendered exactly once when explicitly mentioned
  if (hasChargeableFreight) {
    rows.push(
      `<div class="t-row"><span>${esc(totals.freightLabel || 'Shipping / Freight')}</span><span class="mono">${fmtMoney(totals.freightAmount, cur, locale)}</span></div>`,
    );
  } else if (totals.freightMode === 'included' || totals.freightMode === 'waived') {
    rows.push(
      `<div class="t-row t-muted"><span>${esc(totals.freightLabel || 'Shipping / Freight')}</span><span>${totals.freightMode === 'included' ? 'Included' : 'Waived'}</span></div>`,
    );
  } else if (totals.freightMode === 'unresolved') {
    rows.push(
      `<div class="t-row t-warn"><span>${esc(totals.freightLabel || 'Shipping / Freight')}</span><span>Pending confirmation</span></div>`,
    );
  }

  if (totals.taxConfirmed && totals.taxAmount !== null) {
    const modeTag = totals.taxInclusive ? ' (incl.)' : '';
    if (totals.taxBreakdown && totals.taxBreakdown.length > 0) {
      for (const comp of totals.taxBreakdown) {
        rows.push(
          `<div class="t-row"><span>${esc(comp.label)} (${esc(comp.ratePct)}%)${modeTag}</span><span class="mono">${fmtMoney(comp.amount, cur, locale)}</span></div>`,
        );
      }
    } else {
      rows.push(
        `<div class="t-row"><span>${esc(totals.taxLabel)}${modeTag}</span><span class="mono">${fmtMoney(totals.taxAmount, cur, locale)}</span></div>`,
      );
    }
    if (totals.freightMode === 'unresolved' || totals.grandTotal === null) {
      rows.push(
        `<div class="t-row t-grand"><span>Total (pending shipping)</span><span class="mono">—</span></div>`,
      );
    } else {
      rows.push(
        `<div class="t-row t-grand"><span>Grand Total</span><span class="mono">${fmtMoney(totals.grandTotal, cur, locale)}</span></div>`,
      );
    }
  } else {
    const preTaxTotal = computeDisplayTotalAmount(totals);
    const totalLabel = hasChargeableFreight ? 'Total (Excl. Tax)' : 'Total (Excl. Tax)';
    rows.push(
      `<div class="t-row t-grand"><span>${totalLabel}</span><span class="mono">${fmtMoney(preTaxTotal, cur, locale)}</span></div>`,
    );
  }

  if (totals.refundableDepositTotal && Number(totals.refundableDepositTotal) > 0) {
    rows.push(
      `<div class="t-row t-deposit"><span>Refundable Security Deposit (separate)</span><span class="mono">${fmtMoney(totals.refundableDepositTotal, cur, locale)}</span></div>`,
    );
  }

  return rows.join('');
}

/**
 * Client-facing quotation PDFs MUST NEVER display removed, skipped, or excluded items.
 * Excluded line history remains auditable in the database/review snapshot only.
 */
export function renderExcludedLinesBlock(_doc: QuoteDocument): string {
  return '';
}

export function renderCustomFieldsBlock(
  doc: QuoteDocument,
  placement: 'header' | 'buyer' | 'summary' | 'footer',
): string {
  const fields = (doc.documentConfig?.customFields ?? []).filter(
    (f) => f.placement === placement && f.label.trim() && f.value.trim(),
  );
  if (fields.length === 0) return '';
  if (placement === 'header' || placement === 'buyer') {
    return fields
      .map((f) => `<div class="p-line"><strong>${esc(f.label.trim())}:</strong> ${esc(f.value.trim())}</div>`)
      .join('');
  }
  return `<div class="custom-fields-block keep-together" style="margin-top:8px;font-size:9px;color:#334155;line-height:1.5;">
    ${fields
      .map((f) => `<div><strong>${esc(f.label.trim())}:</strong> ${esc(f.value.trim())}</div>`)
      .join('')}
  </div>`;
}

export function renderTermsList(doc: QuoteDocument): string {
  const hidden = doc.documentConfig?.hiddenSections ?? {};
  const parts: string[] = [];
  if (!hidden.terms) {
    if (doc.projectTitle?.trim()) parts.push(`<div><strong>Project:</strong> ${esc(doc.projectTitle.trim())}</div>`);
    if (doc.referenceNumber?.trim()) parts.push(`<div><strong>Buyer Reference:</strong> ${esc(doc.referenceNumber.trim())}</div>`);
    if (doc.terms.validityDays) {
      parts.push(`<div><strong>Validity:</strong> ${doc.terms.validityDays} calendar days${doc.validUntil ? ` (until ${fmtDate(doc.validUntil, doc.locale, doc.timezone)})` : ''}</div>`);
    }
    if (doc.terms.paymentTerms) parts.push(`<div><strong>Payment Terms:</strong> ${esc(doc.terms.paymentTerms)}</div>`);
    if (doc.terms.deliveryTerms) parts.push(`<div><strong>Delivery / Schedule:</strong> ${esc(doc.terms.deliveryTerms)}</div>`);
    if (doc.terms.warrantyTerms) parts.push(`<div><strong>Warranty / SLA:</strong> ${esc(doc.terms.warrantyTerms)}</div>`);
  }
  if (
    !hidden.shipTo &&
    doc.templateId !== '16-dispatch-plan' &&
    doc.templateId !== '18-international-offer' &&
    (doc.shipTo?.legalName?.trim() || doc.shipTo?.address?.trim())
  ) {
    const shipToText = [doc.shipTo?.legalName, doc.shipTo?.address].filter(Boolean).join(' — ');
    parts.push(`<div><strong>Ship To:</strong> ${esc(shipToText)}</div>`);
  }
  if (!hidden.notes && doc.terms.notes) parts.push(`<div><strong>Notes:</strong> ${esc(doc.terms.notes)}</div>`);
  const summaryCustom = renderCustomFieldsBlock(doc, 'summary');
  if (summaryCustom) parts.push(summaryCustom);
  return parts.join('');
}

export function renderSignatoryBlock(doc: QuoteDocument): string {
  if (doc.documentConfig?.hiddenSections?.signatory) return '';
  // Omit completely when user/RFQ did not specify a signatory name
  if (!doc.signatory?.name?.trim()) return '';
  return `<div class="sig-block keep-together">
    ${doc.seller.legalName ? `<div class="sig-for">For ${esc(doc.seller.legalName)}</div>` : ''}
    <div class="sig-line"></div>
    <div class="sig-name">${esc(doc.signatory.name.trim())}</div>
    ${doc.signatory.title?.trim() ? `<div class="sig-role">${esc(doc.signatory.title.trim())}${doc.signatory.department?.trim() ? ` · ${esc(doc.signatory.department.trim())}` : ''}</div>` : ''}
  </div>`;
}

/**
 * Shared base print stylesheet ensuring crisp A4 pagination, repeated table
 * headers, zero clipping, and clean typographic hierarchy across every page.
 */
export function buildBasePrintCss(opts: {
  landscape?: boolean;
  accent?: string;
  ink?: string;
  muted?: string;
  border?: string;
}): string {
  const accent = opts.accent ?? '#1e293b';
  const ink = opts.ink ?? '#0f172a';
  const muted = opts.muted ?? '#475569';
  const border = opts.border ?? '#cbd5e1';
  const pageRule = opts.landscape ? '@page { size: A4 landscape; margin: 12mm 11mm 14mm 11mm; }' : '@page { size: A4 portrait; margin: 13mm 12mm 15mm 12mm; }';

  return `
    ${pageRule}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Noto Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 10px;
      line-height: 1.45;
      color: ${ink};
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc-shell { position: relative; z-index: 1; }
    @media screen {
      html, body { background: #ffffff; }
      .doc-shell { padding: 34px 40px 44px; }
    }
    .draft-watermark {
      position: fixed;
      top: 42%;
      left: 10%;
      transform: rotate(-30deg);
      font-size: 54px;
      font-weight: 700;
      color: rgba(185, 28, 28, 0.065);
      letter-spacing: 0.14em;
      pointer-events: none;
      z-index: 0;
      white-space: nowrap;
    }
    .draft-strip {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      margin-bottom: 12px;
      border-radius: 5px;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #991b1b;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
    }
    .draft-strip .aud-tag {
      background: #ffffff;
      border: 1px solid #fca5a5;
      border-radius: 999px;
      padding: 1px 7px;
      font-size: 8px;
      text-transform: uppercase;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
    .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .muted { color: ${muted}; }
    .strong { font-weight: 700; }
    .p-line { font-size: 9.2px; color: ${muted}; margin-top: 1.5px; word-break: break-word; }
    .p-sub { font-size: 9.2px; color: ${muted}; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    .keep-together { break-inside: avoid; page-break-inside: avoid; }
    .t-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 3.5px 0; font-size: 9.8px; }
    .t-disc { color: #b45309; }
    .t-muted { color: ${muted}; font-style: italic; }
    .t-warn { color: #b91c1c; font-weight: 700; }
    .t-grand { border-top: 1.5px solid ${accent}; margin-top: 5px; padding-top: 6px; font-size: 11.5px; font-weight: 700; color: ${ink}; }
    .t-deposit { border-top: 1px dashed ${border}; margin-top: 5px; padding-top: 5px; font-size: 9px; color: ${muted}; }
    .ex-block { margin-top: 14px; border: 1px solid #e2e8f0; border-radius: 6px; padding: 9px 10px; background: #f8fafc; }
    .ex-title { font-size: 9.5px; font-weight: 700; color: #334155; margin-bottom: 6px; }
    .ex-table th, .ex-table td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; font-size: 8.8px; text-align: left; }
    .ex-table th { background: #f1f5f9; font-weight: 700; color: #475569; }
    .sig-block { margin-top: 16px; width: 220px; }
    .sig-for { font-size: 9px; color: ${muted}; margin-bottom: 26px; }
    .sig-line { border-top: 1px solid #64748b; margin-bottom: 4px; }
    .sig-name { font-size: 9.8px; font-weight: 700; color: ${ink}; }
    .sig-role { font-size: 8.5px; color: ${muted}; }
    .draft-footer {
      margin-top: 16px;
      padding-top: 8px;
      border-top: 1px solid ${border};
      font-size: 8px;
      color: ${muted};
      display: flex;
      justify-content: space-between;
      gap: 12px;
    }
    .status-pill {
      display: inline-block;
      padding: 1.5px 6px;
      border-radius: 999px;
      font-size: 8px;
      font-weight: 600;
      background: #f1f5f9;
      color: #334155;
      white-space: nowrap;
    }
  `;
}

/**
 * True when this document is a clean, confirmed commercial quotation ready for the buyer
 * (not an unconfirmed preview, not pending manager approval, and not rejected).
 */
export function isIssuedCommercialDocument(doc: QuoteDocument): boolean {
  return (
    !doc.isPreview &&
    doc.lifecycleState !== 'preview' &&
    doc.lifecycleState !== 'pending_approval' &&
    doc.approvalStatus !== 'pending_approval' &&
    doc.approvalStatus !== 'rejected'
  );
}

export function renderDraftBanner(doc: QuoteDocument): string {
  if (doc.isPreview || doc.lifecycleState === 'preview') {
    return `<div class="draft-strip" style="background:#f8fafc;border-color:#cbd5e1;color:#334155;">
      <span>PREVIEW ONLY — NO QUOTATION NUMBER ASSIGNED YET</span>
      <span class="aud-tag" style="border-color:#cbd5e1;color:#475569;">Preview</span>
    </div>`;
  }
  if (doc.approvalStatus === 'pending_approval' || doc.lifecycleState === 'pending_approval') {
    return `<div class="draft-strip" style="background:#fffbeb;border-color:#fde68a;color:#92400e;">
      <span>QUOTATION ${esc(doc.draftCode)} · v${doc.versionNumber} — PENDING MANAGER APPROVAL</span>
      <span class="aud-tag" style="border-color:#fcd34d;color:#92400e;">Pending Approval</span>
    </div>`;
  }
  if (doc.approvalStatus === 'rejected') {
    return `<div class="draft-strip">
      <span>QUOTATION ${esc(doc.draftCode)} · v${doc.versionNumber} — REJECTED</span>
      <span class="aud-tag">Rejected</span>
    </div>`;
  }
  // Confirmed commercial quotation: clean final document with NO draft banner or red strip!
  return '';
}

export function renderDraftFooter(doc: QuoteDocument): string {
  if (doc.documentConfig?.hiddenSections?.footer) return '';
  const footerCustom = renderCustomFieldsBlock(doc, 'footer');
  if (doc.isPreview || doc.lifecycleState === 'preview') {
    return `${footerCustom}<footer class="draft-footer keep-together">
      <span>DRAFT PREVIEW — Review or edit any field before confirming your quotation PDF.</span>
      <span class="mono" style="white-space:nowrap;">PREVIEW</span>
    </footer>`;
  }
  const sellerMeta = [doc.seller.legalName, doc.seller.website].filter(Boolean).join(' · ');
  if (doc.approvalStatus === 'pending_approval' || doc.lifecycleState === 'pending_approval') {
    return `${footerCustom}<footer class="draft-footer keep-together">
      <span>Pending Approval · ${esc(sellerMeta)}</span>
      <span class="mono" style="white-space:nowrap;">${esc(doc.draftCode)} · v${doc.versionNumber}</span>
    </footer>`;
  }
  const issuedStamp = doc.issuedAt ? ` · Issued ${fmtDate(doc.issuedAt, doc.locale, doc.timezone)}` : '';
  return `${footerCustom}<footer class="draft-footer keep-together">
    <span>Commercial Quotation · ${esc(sellerMeta)}${esc(issuedStamp)}</span>
    <span class="mono" style="white-space:nowrap;">${esc(doc.draftCode)} · v${doc.versionNumber}</span>
  </footer>`;
}

export function buildRunningHeaderFooterTemplates(doc: QuoteDocument): {
  headerTemplate: string;
  footerTemplate: string;
} {
  const sellerShort = esc(doc.seller.legalName).slice(0, 48);
  const isPreview = doc.isPreview || doc.lifecycleState === 'preview';
  const isPending = doc.approvalStatus === 'pending_approval' || doc.lifecycleState === 'pending_approval';
  const label = isPreview
    ? 'PREVIEW ONLY'
    : isPending
      ? `Quotation ${doc.draftCode} · v${doc.versionNumber} (Pending Approval)`
      : `Quotation ${doc.draftCode} · v${doc.versionNumber}`;
  const footerLeft = isPreview
    ? 'PREVIEW ONLY — NOT CONFIRMED'
    : isPending
      ? `Pending Approval · ${sellerShort}`
      : `Commercial Quotation · ${sellerShort}`;
  return {
    headerTemplate: `<div style="width:100%;font-family:sans-serif;font-size:7.5px;color:#64748b;padding:0 12mm;display:flex;justify-content:space-between;">
      <span>${sellerShort}</span>
      <span>${esc(label)}</span>
    </div>`,
    footerTemplate: `<div style="width:100%;font-family:sans-serif;font-size:7.5px;color:#64748b;padding:0 12mm;display:flex;justify-content:space-between;">
      <span>${footerLeft}</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>`,
  };
}
