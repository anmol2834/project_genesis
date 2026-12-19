/**
 * Templates 16–20:
 *  16 Dispatch Plan       — Shipment-lot rows, destination & freight breakdown, tentative vs confirmed dates
 *  17 Tax Breakdown       — Paired statutory registration panels, HSN/SAC & tax components, rate-wise summary
 *  18 International Offer — Seller/consignee grid, currency emphasis, shipping terms, separate landed-cost assumptions
 *  19 Studio Proposal     — Asymmetric editorial header, spacious deliverables, revision allowances, right investment column
 *  20 Tender Dossier      — Cover & bid control, reference index, lot summaries, consecutively numbered appendices, acceptance
 */
import { Decimal } from 'decimal.js';
import type { QuoteDocument } from '../quote-document.model.js';
import {
  buildBasePrintCss,
  cleanLineSubtitle,
  esc,
  fmtBasis,
  fmtDate,
  fmtMoney,
  fmtQty,
  buyerDisplayName,
  hasAnyHsnSac,
  hasBuyerInfo,
  renderDraftBanner,
  renderDraftFooter,
  renderExcludedLinesBlock,
  renderPartyLines,
  renderSellerLogoOrMark,
  renderSignatoryBlock,
  renderTermsList,
  renderTotalsRows,
} from '../template-primitives.js';

export function render16DispatchPlan(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftFulfill = Boolean(termsHtml || sigHtml);
  const hasDest = Boolean(
    doc.shipTo?.legalName || doc.buyer.cityStateZip || doc.includedLines.some((l) => Boolean(l.siteName?.trim())),
  );
  const hasDispatchDates = doc.includedLines.some((l) => Boolean(l.dispatchDate));

  const rows = doc.includedLines
    .map((l) => {
      const lot = l.dispatchLot || `LOT-${String(l.ordinal).padStart(2, '0')}`;
      const dest = l.siteName || doc.shipTo?.legalName || doc.buyer.cityStateZip || '';
      const dateStr = l.dispatchDate ? fmtDate(l.dispatchDate, doc.locale, doc.timezone) : '—';
      const badge = l.dispatchDate
        ? l.dispatchConfirmed
          ? '<span class="status-pill" style="background:#d1fae5;color:#065f46;">CONFIRMED</span>'
          : '<span class="status-pill" style="background:#fef3c7;color:#92400e;">TENTATIVE</span>'
        : '';
      return `<tr>
        <td class="mono strong">${esc(lot)}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? `<div class="mono muted">${esc(l.itemCode)}</div>` : ''}</td>
        ${hasDest ? `<td>${esc(dest || '—')}</td>` : ''}
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        ${hasDispatchDates ? `<td><div>${esc(dateStr)}</div>${badge ? `<div style="margin-top:2px;">${badge}</div>` : ''}</td>` : ''}
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td>
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#1e40af' })}
    .dp-head { display: flex; justify-content: space-between; border-bottom: 2px solid #1e40af; padding-bottom: 10px; margin-bottom: 14px; }
    .dp-table th { background: #1e3a8a; color: #fff; font-size: 8.3px; text-transform: uppercase; padding: 6px; text-align: left; }
    .dp-table td { padding: 6.5px 6px; border-bottom: 1px solid #e2e8f0; font-size: 8.9px; vertical-align: top; }
    .fulfill-box { margin-top: 14px; display: ${hasLeftFulfill ? 'grid; grid-template-columns: 1.2fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} border: 1px solid #bfdbfe; background: #eff6ff; border-radius: 6px; padding: 11px 13px; }
  </style>
  <div class="draft-watermark">DISPATCH PLAN</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="dp-head">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;color:#1e3a8a;">STAGED DISPATCH &amp; FULFILLMENT QUOTATION</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Buyer:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}
        ${hasBuyerInfo(doc.buyer) ? renderPartyLines(doc.buyer) : ''}
        ${doc.shipTo?.legalName || doc.shipTo?.address ? `<div style="margin-top:4px;"><strong>Ship To / Consignee:</strong> ${esc(doc.shipTo.legalName || '')}</div>${renderPartyLines(doc.shipTo)}` : ''}
      </div>
    </header>
    <table class="dp-table">
      <thead><tr><th style="width:68px">Lot</th><th>Item &amp; Code</th>${hasDest ? '<th>Destination</th>' : ''}<th class="num">Lot Qty</th>${hasDispatchDates ? '<th style="width:105px">Dispatch Target</th>' : ''}<th class="num">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="fulfill-box keep-together">
      ${
        hasLeftFulfill
          ? `<div style="font-size:9px;color:#1e3a8a;">
              ${termsHtml ? `<div class="strong" style="margin-bottom:4px;">Delivery &amp; Commercial Terms</div>${termsHtml}` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="background:#fff;border:1px solid #bfdbfe;border-radius:5px;padding:9px 11px;${hasLeftFulfill ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render17TaxBreakdown(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const showBuyer = hasBuyerInfo(doc.buyer);
  const showHsn = hasAnyHsnSac(doc);
  const showTaxCols = doc.totals.taxConfirmed;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const effectiveRate = doc.totals.taxConfirmed && doc.totals.taxRate ? new Decimal(doc.totals.taxRate).times(100) : null;
  const isGst = /gst/i.test(doc.totals.taxLabel);
  const showLeftRateBox = Boolean(showTaxCols || termsHtml);

  const rows = doc.includedLines
    .map((l) => {
      const net = l.lineSubtotal ? new Decimal(l.lineSubtotal) : new Decimal(0);
      const lineRate = l.taxRatePct ? new Decimal(l.taxRatePct) : effectiveRate;
      const lineTax =
        doc.totals.taxConfirmed && lineRate !== null
          ? doc.totals.taxInclusive
            ? net.minus(net.div(new Decimal(1).plus(lineRate.div(100)))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            : net.times(lineRate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          : null;
      const lineTotal = lineTax !== null ? (doc.totals.taxInclusive ? net : net.plus(lineTax)) : net;
      return `<tr>
        <td class="num mono">${l.ordinal}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? `<div class="mono muted">${esc(l.itemCode)}</div>` : ''}</td>
        ${showHsn ? `<td class="mono">${esc(l.hsnSacCode || '—')}</td>` : ''}
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td>
        ${showTaxCols ? `<td class="num mono">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td><td class="num mono">${lineRate !== null ? `${lineRate.toFixed(1)}%` : '—'}</td><td class="num mono">${lineTax !== null ? fmtMoney(lineTax.toFixed(2), cur, doc.locale) : '—'}</td>` : ''}
        <td class="num mono strong">${fmtMoney(lineTotal.toFixed(2), cur, doc.locale)}</td>
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#0f172a' })}
    .reg-grid { display: grid; grid-template-columns: ${showBuyer ? '1fr 1fr' : '1fr'}; gap: 10px; margin-bottom: 12px; }
    .reg-card { border: 1.5px solid #334155; border-radius: 5px; padding: 9px 11px; background: #ffffff; }
    .reg-tag { font-size: 7.8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #475569; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px; margin-bottom: 5px; }
    .tax-table { border: 1px solid #334155; }
    .tax-table th { background: #1e293b; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5.5px 5px; border-right: 1px solid #475569; text-align: left; }
    .tax-table td { padding: 5.5px 5px; border-bottom: 1px solid #cbd5e1; border-right: 1px solid #e2e8f0; font-size: 8.6px; }
    .rate-summary { margin-top: 12px; display: ${showLeftRateBox ? 'grid; grid-template-columns: 1.15fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} }
    .rate-box { border: 1px solid #94a3b8; border-radius: 5px; padding: 9px 11px; background: #f8fafc; }
  </style>
  <div class="draft-watermark">TAX QUOTE DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;">TAX-DETAILED B2B QUOTATION</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · Date: ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
      </div>
    </div>
    <div class="reg-grid">
      <div class="reg-card">
        <div class="reg-tag">Supplier Statutory Registration</div>
        <div class="strong">${esc(doc.seller.legalName)}</div>
        ${renderPartyLines(doc.seller)}
      </div>
      ${
        showBuyer
          ? `<div class="reg-card">
              <div class="reg-tag">Buyer / Account Details</div>
              ${doc.buyer.legalName ? `<div class="strong">${esc(doc.buyer.legalName)}</div>` : ''}
              ${renderPartyLines(doc.buyer)}
            </div>`
          : ''
      }
    </div>
    <table class="tax-table">
      <thead>
        <tr>
          <th class="num" style="width:24px">#</th>
          <th>Description &amp; Code</th>
          ${showHsn ? '<th style="width:62px">HSN/SAC</th>' : ''}
          <th class="num" style="width:56px">Qty</th>
          <th class="num" style="width:74px">Unit Rate</th>
          ${showTaxCols ? `<th class="num" style="width:78px">Taxable Val</th><th class="num" style="width:46px">Rate</th><th class="num" style="width:70px">${isGst ? 'GST Amt' : 'Tax Amt'}</th>` : ''}
          <th class="num" style="width:82px">Line Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="rate-summary keep-together">
      ${
        showLeftRateBox
          ? `<div class="rate-box">
              ${
                showTaxCols
                  ? `<div class="strong" style="font-size:9px;text-transform:uppercase;margin-bottom:5px;">Rate-Wise Tax Summary</div>
                    <table style="font-size:8.6px;">
                      <thead><tr style="border-bottom:1px solid #cbd5e1;"><th>Tax Classification</th><th class="num">Taxable</th><th class="num">Tax</th></tr></thead>
                      <tbody>
                        <tr>
                          <td>${esc(doc.totals.taxLabel)}${effectiveRate !== null ? ` (${effectiveRate.toFixed(1)}%)` : ''}</td>
                          <td class="num mono">${fmtMoney(doc.totals.subtotal, cur, doc.locale)}</td>
                          <td class="num mono">${doc.totals.taxAmount !== null ? fmtMoney(doc.totals.taxAmount, cur, doc.locale) : '—'}</td>
                        </tr>
                      </tbody>
                    </table>`
                  : ''
              }
              ${termsHtml ? `<div style="${showTaxCols ? 'margin-top:8px;' : ''}font-size:8.6px;color:#475569;">${termsHtml}</div>` : ''}
            </div>`
          : ''
      }
      <div class="rate-box" style="background:#ffffff;border-color:#0f172a;${showLeftRateBox ? '' : 'min-width:290px;'}">
        ${renderTotalsRows(doc.totals, doc.locale)}
        ${sigHtml}
      </div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render18InternationalOffer(doc: QuoteDocument): string {
  const cur = doc.totals.currency || 'USD';
  const showBuyer = hasBuyerInfo(doc.buyer) || Boolean(doc.shipTo?.legalName || doc.shipTo?.address);
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const incoItems: string[] = [];
  if (doc.incoterms?.trim()) incoItems.push(`<div><strong>Incoterms:</strong> ${esc(doc.incoterms.trim())}</div>`);
  if (doc.portOfLoading?.trim()) incoItems.push(`<div><strong>Port of Loading:</strong> ${esc(doc.portOfLoading.trim())}</div>`);
  const pod = doc.portOfDischarge?.trim() || doc.buyer.country?.trim();
  if (pod) incoItems.push(`<div><strong>Destination:</strong> ${esc(pod)}</div>`);

  const rows = doc.includedLines
    .map(
      (l) => `<tr>
        <td class="num mono">${l.ordinal}</td>
        <td class="mono">${esc(l.itemCode || '—')}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${l.hsnSacCode ? `<div class="muted mono" style="font-size:8px;">HS Code: ${esc(l.hsnSacCode)}</div>` : ''}</td>
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
      </tr>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#0c4a6e' })}
    .intl-top { background: #0c4a6e; color: #fff; padding: 14px 16px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
    .curr-pill { background: #38bdf8; color: #082f49; padding: 4px 10px; border-radius: 999px; font-family: monospace; font-size: 11px; font-weight: 700; }
    .party-grid { display: grid; grid-template-columns: ${showBuyer ? '1fr 1fr' : '1fr'}; gap: 10px; margin-bottom: 10px; }
    .p-card { border: 1px solid #bae6fd; border-radius: 6px; padding: 9px 11px; background: #f8fafc; }
    .inco-strip { display: grid; grid-template-columns: repeat(${Math.max(1, incoItems.length)}, 1fr); gap: 8px; border: 1px solid #0c4a6e; border-radius: 5px; padding: 7px 10px; margin-bottom: 12px; font-size: 8.8px; }
    .intl-table th { background: #e0f2fe; color: #0c4a6e; font-size: 8.3px; text-transform: uppercase; padding: 6px; text-align: left; border-bottom: 1.5px solid #0c4a6e; }
    .intl-table td { padding: 6px; border-bottom: 1px solid #e2e8f0; font-size: 9px; }
    .landed-box { margin-top: 12px; border: 1px solid #cbd5e1; border-left: 4px solid #0c4a6e; padding: 9px 11px; background: #f8fafc; font-size: 8.6px; color: #334155; }
  </style>
  <div class="draft-watermark">EXPORT DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="intl-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 34, inverted: true })}</div>
      <div style="text-align:right;">
        <div style="font-size:13px;font-weight:700;letter-spacing:0.04em;">INTERNATIONAL COMMERCIAL OFFER</div>
        <div style="margin-top:5px;"><span class="curr-pill">CURRENCY: ${esc(cur)}</span></div>
      </div>
    </header>
    <div class="party-grid">
      <div class="p-card"><div class="muted" style="font-size:7.8px;text-transform:uppercase;font-weight:700;">Exporter / Seller</div><div class="strong">${esc(doc.seller.legalName)}</div>${renderPartyLines(doc.seller)}</div>
      ${
        showBuyer
          ? `<div class="p-card">
              <div class="muted" style="font-size:7.8px;text-transform:uppercase;font-weight:700;">Buyer / Importer</div>
              ${doc.buyer.legalName ? `<div class="strong">${esc(doc.buyer.legalName)}</div>` : ''}
              ${renderPartyLines(doc.buyer)}
              ${doc.shipTo?.legalName || doc.shipTo?.address ? `<div class="muted" style="font-size:7.6px;text-transform:uppercase;font-weight:700;margin-top:5px;">Consignee / Ship To</div><div class="strong">${esc(doc.shipTo.legalName || '')}</div>${renderPartyLines(doc.shipTo)}` : ''}
            </div>`
          : ''
      }
    </div>
    ${incoItems.length > 0 ? `<div class="inco-strip">${incoItems.join('')}</div>` : ''}
    <table class="intl-table">
      <thead><tr><th class="num">#</th><th>Part / SKU</th><th>Goods &amp; Classification</th><th class="num">Qty</th><th class="num">Unit (${esc(cur)})</th><th class="num">Amount (${esc(cur)})</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="${termsHtml ? 'display:grid;grid-template-columns:1.2fr 1fr;gap:14px;' : 'display:flex;justify-content:flex-end;'}margin-top:12px;" class="keep-together">
      ${
        termsHtml
          ? `<div class="landed-box" style="margin-top:0;">
              <div class="strong" style="margin-bottom:4px;">Commercial &amp; Export Terms</div>
              <div>${termsHtml}</div>
            </div>`
          : ''
      }
      <div style="border:1.5px solid #0c4a6e;border-radius:6px;padding:10px 12px;${termsHtml ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}${sigHtml}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render19StudioProposal(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const items = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      return `<div class="st-item keep-together">
        <div class="st-idx">${String(l.ordinal).padStart(2, '0')}</div>
        <div style="flex:1;">
          <div style="font-size:12px;font-weight:700;color:#0f172a;">${esc(l.itemTitle)}${l.itemCode ? ` <span class="mono muted" style="font-size:8.5px;font-weight:500;">${esc(l.itemCode)}</span>` : ''}</div>
          ${sub ? `<div style="font-size:9.2px;color:#475569;margin-top:3px;">${esc(sub)}</div>` : ''}
          <div class="mono muted" style="font-size:8.4px;margin-top:5px;">${fmtQty(l.quotedQuantity, l.unit)}${l.billingBasis ? ` · ${esc(fmtBasis(l.billingBasis))}` : ''} · ${fmtMoney(l.unitPrice, cur, doc.locale)}</div>
        </div>
        <div class="mono strong" style="font-size:11.5px;white-space:nowrap;">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</div>
      </div>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#18181b' })}
    .studio-top { display: grid; grid-template-columns: 1.6fr 0.9fr; gap: 20px; padding-bottom: 18px; border-bottom: 1px solid #d4d4d8; margin-bottom: 18px; }
    .studio-h1 { font-size: 24px; line-height: 1.15; font-weight: 700; letter-spacing: -0.02em; margin: 12px 0 6px; color: #09090b; }
    .studio-rail { border-left: 1px solid #d4d4d8; padding-left: 14px; font-size: 8.8px; color: #52525b; display: flex; flex-direction: column; justify-content: flex-end; gap: 3px; }
    .studio-body { display: grid; grid-template-columns: 1.45fr 0.85fr; gap: 20px; align-items: start; }
    .st-item { display: flex; gap: 12px; padding: 12px 0; border-bottom: 1px solid #e4e4e7; }
    .st-idx { font-family: monospace; font-size: 11px; font-weight: 700; color: #71717a; padding-top: 2px; }
    .inv-rail { background: #fafafa; border: 1px solid #e4e4e7; border-radius: 10px; padding: 14px; }
    .rev-note { margin-top: 12px; padding-top: 10px; border-top: 1px dashed #d4d4d8; font-size: 8.5px; color: #52525b; }
  </style>
  <div class="draft-watermark">STUDIO DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="studio-top">
      <div>
        ${renderSellerLogoOrMark(doc, { maxHeightPx: 32 })}
        ${renderPartyLines(doc.seller)}
        <h1 class="studio-h1">${esc(doc.projectTitle || 'Creative & Custom Work Proposal')}</h1>
        ${buyerDisplayName(doc) ? `<div style="font-size:10px;color:#52525b;">Prepared exclusively for <strong>${esc(buyerDisplayName(doc))}</strong></div>` : ''}
        ${hasBuyerInfo(doc.buyer) ? `<div style="margin-top:4px;">${renderPartyLines(doc.buyer)}</div>` : ''}
      </div>
      <div class="studio-rail">
        <div><strong>Proposal Ref</strong></div>
        <div class="mono">${esc(doc.isPreview ? 'INTERNAL PREVIEW' : doc.draftCode)}</div>
        <div style="margin-top:6px;"><strong>Date</strong></div>
        <div>${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${doc.seller.email ? `<div style="margin-top:6px;">${esc(doc.seller.email)}</div>` : ''}
      </div>
    </header>
    <div class="studio-body">
      <div>
        <div style="font-size:8.5px;text-transform:uppercase;letter-spacing:0.12em;color:#71717a;font-weight:700;margin-bottom:4px;">Deliverables &amp; Scope</div>
        ${items}
        ${renderExcludedLinesBlock(doc)}
      </div>
      <aside class="inv-rail keep-together">
        <div style="font-size:8.5px;text-transform:uppercase;letter-spacing:0.12em;color:#71717a;font-weight:700;margin-bottom:8px;">Investment Summary</div>
        ${renderTotalsRows(doc.totals, doc.locale)}
        ${
          termsHtml
            ? `<div class="rev-note">
                <div class="strong" style="color:#18181b;margin-bottom:3px;">Terms &amp; Notes</div>
                <div>${termsHtml}</div>
              </div>`
            : ''
        }
        ${sigHtml}
      </aside>
    </div>
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render20TenderDossier(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const showBuyer = hasBuyerInfo(doc.buyer);
  const rows = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      return `<tr>
        <td class="num mono">${String(l.ordinal).padStart(3, '0')}</td>
        <td class="mono">${esc(l.buyerRef || l.itemCode || '—')}${l.buyerRef && l.itemCode ? `<div class="muted" style="font-size:7.6px;">${esc(l.itemCode)}</div>` : ''}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${sub ? `<div class="muted" style="font-size:8.2px;">${esc(sub)}</div>` : ''}</td>
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td>
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#0f172a' })}
    .cover-box { border: 2px solid #0f172a; padding: 18px 20px; margin-bottom: 16px; background: #ffffff; }
    .cover-kicker { font-size: 8.5px; text-transform: uppercase; letter-spacing: 0.16em; color: #475569; font-weight: 700; }
    .cover-title { font-size: 20px; font-weight: 700; margin: 8px 0 6px; color: #0f172a; }
    .toc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; border: 1px solid #cbd5e1; padding: 10px 12px; background: #f8fafc; margin-bottom: 16px; }
    .toc-list { margin: 4px 0 0; padding-left: 16px; font-size: 9px; color: #334155; }
    .app-banner { background: #0f172a; color: #fff; padding: 5.5px 10px; font-size: 9.2px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin: 14px 0 7px; }
    .td-table th { background: #f1f5f9; color: #0f172a; font-size: 8.2px; text-transform: uppercase; padding: 5.5px 6px; border: 1px solid #cbd5e1; text-align: left; }
    .td-table td { padding: 5.5px 6px; border: 1px solid #e2e8f0; font-size: 8.7px; vertical-align: top; }
    .accept-grid { display: grid; grid-template-columns: ${showBuyer ? '1fr 1fr' : '1fr'}; gap: 16px; border: 1.5px solid #0f172a; padding: 12px 14px; margin-top: 14px; }
  </style>
  <div class="draft-watermark">TENDER DOSSIER DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <section class="cover-box">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;">
        <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 40 })}</div>
        <div class="mono" style="text-align:right;font-size:9px;">
          <div><strong>BID REF:</strong> ${esc(doc.referenceNumber || (doc.isPreview ? 'PREVIEW' : doc.draftCode))}</div>
          <div><strong>VERSION:</strong> v${doc.versionNumber}</div>
          <div><strong>DATE:</strong> ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        </div>
      </div>
      <div style="margin-top:14px;">
        <div class="cover-kicker">Formal Commercial Bid &amp; Tender Dossier</div>
        <h1 class="cover-title">${esc(doc.projectTitle || (buyerDisplayName(doc) ? `Commercial Bid Submission for ${buyerDisplayName(doc)}` : 'Formal Commercial Bid Submission'))}</h1>
        <div class="muted">Submitted by <strong>${esc(doc.seller.legalName)}</strong>${buyerDisplayName(doc) ? ` to <strong>${esc(buyerDisplayName(doc))}</strong>` : ''}</div>
      </div>
    </section>

    <section class="toc-grid keep-together">
      <div>
        <div class="strong" style="font-size:9.2px;text-transform:uppercase;">Reference Index</div>
        <ol class="toc-list">
          <li>Bid Control &amp; Bidder Credentials</li>
          <li>Appendix A — Priced Commercial Schedule (${doc.includedLines.length} lines)</li>
          <li>Appendix B — Financial Summary</li>
          <li>Appendix C — Party Credentials${sigHtml ? ' &amp; Signatory' : ''}</li>
        </ol>
      </div>
      <div>
        <div class="strong" style="font-size:9.2px;text-transform:uppercase;">Lot &amp; Bid Summary</div>
        <div style="margin-top:5px;">${renderTotalsRows(doc.totals, doc.locale)}</div>
      </div>
    </section>

    <div class="app-banner">Appendix A — Priced Commercial Bid Schedule</div>
    <table class="td-table">
      <thead><tr><th class="num" style="width:36px">Item</th><th style="width:84px">Ref / Code</th><th>Specification &amp; Offered Item</th><th class="num" style="width:66px">Qty</th><th class="num" style="width:82px">Unit Rate</th><th class="num" style="width:92px">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="app-banner">Appendix B — Financial Summary</div>
    <div style="${termsHtml ? 'display:grid;grid-template-columns:1.2fr 1fr;gap:14px;' : 'display:flex;justify-content:flex-end;'}" class="keep-together">
      ${termsHtml ? `<div style="font-size:9px;color:#334155;">${termsHtml}</div>` : ''}
      <div style="border:1px solid #0f172a;padding:10px 12px;background:#f8fafc;${termsHtml ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>

    ${renderExcludedLinesBlock(doc)}

    <div class="app-banner">Appendix C — Bidder &amp; Buyer Credentials</div>
    <div class="accept-grid keep-together">
      <div>
        <div class="strong" style="font-size:9px;text-transform:uppercase;margin-bottom:4px;">Submitted For Bidder</div>
        ${renderPartyLines(doc.seller)}
        ${sigHtml}
      </div>
      ${
        showBuyer
          ? `<div>
              <div class="strong" style="font-size:9px;text-transform:uppercase;margin-bottom:4px;">Procuring Authority</div>
              ${doc.buyer.legalName ? `<div class="strong">${esc(doc.buyer.legalName)}</div>` : ''}
              ${renderPartyLines(doc.buyer)}
            </div>`
          : ''
      }
    </div>
    ${renderDraftFooter(doc)}
  </div>`;
}
