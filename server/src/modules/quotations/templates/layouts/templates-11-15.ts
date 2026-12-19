/**
 * Templates 11–15:
 *  11 Multiple Sites    — Destination divider bands, address blocks, site subtotals, consolidated recap
 *  12 Quantity Tiers    — Tier ladder, highlighted selected quantity, separate alternatives table excluded from totals
 *  13 Comparison Brief  — Side-by-side alternative columns, aligned features, nominated selection, NO sum across alternatives
 *  14 Time & Materials  — Resource/time ledger with rate & duration, separate expenses, authorized ceiling panel
 *  15 Rental Schedule   — Date-centered header, duration calendar bands, rent schedule, separately labeled refundable deposit
 */
import { Decimal } from 'decimal.js';
import type { QuoteDocument, QuoteDocumentLine } from '../quote-document.model.js';
import {
  buildBasePrintCss,
  cleanLineSubtitle,
  computeDisplayTotalAmount,
  esc,
  fmtBasis,
  fmtDate,
  fmtMoney,
  fmtQty,
  formatVerifiedStockBadge,
  buyerDisplayName,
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

export function render11MultipleSites(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const groups = new Map<string, { address: string | null; lines: QuoteDocumentLine[]; subtotal: Decimal }>();
  for (const l of doc.includedLines) {
    const siteKey = l.siteName?.trim() || l.location?.trim() || doc.shipTo?.legalName || 'Primary Destination Site';
    const existing = groups.get(siteKey) ?? {
      address: l.siteAddress ?? doc.shipTo?.address ?? null,
      lines: [],
      subtotal: new Decimal(0),
    };
    existing.lines.push(l);
    if (l.lineSubtotal) existing.subtotal = existing.subtotal.plus(new Decimal(l.lineSubtotal));
    groups.set(siteKey, existing);
  }

  const siteBlocks = [...groups.entries()]
    .map(
      ([site, data], idx) => `<section style="margin-bottom:14px;">
        <div class="site-band">
          <div><strong>SITE ${idx + 1}: ${esc(site)}</strong>${data.address ? ` <span style="opacity:0.85;font-weight:400;">— ${esc(data.address)}</span>` : ''}</div>
          <div class="mono">Site Subtotal: ${fmtMoney(data.subtotal.toFixed(2), cur, doc.locale)}</div>
        </div>
        <table class="site-table">
          <thead><tr><th class="num" style="width:28px">#</th><th style="width:90px">Code</th><th>Item / Service</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
          <tbody>
            ${data.lines.map((l) => `<tr><td class="num">${l.ordinal}</td><td class="mono">${esc(l.itemCode || '—')}</td><td><strong>${esc(l.itemTitle)}</strong></td><td class="num">${fmtQty(l.quotedQuantity, l.unit)}</td><td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
          </tbody>
        </table>
      </section>`,
    )
    .join('');

  const recapRows = [...groups.entries()]
    .map(
      ([site, data], idx) => `<tr><td>Site ${idx + 1}: ${esc(site)}</td><td class="num">${data.lines.length}</td><td class="num mono strong">${fmtMoney(data.subtotal.toFixed(2), cur, doc.locale)}</td></tr>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#1d4ed8' })}
    .ms-top { display: flex; justify-content: space-between; border-bottom: 2px solid #1d4ed8; padding-bottom: 10px; margin-bottom: 14px; }
    .site-band { background: #1e3a8a; color: #fff; padding: 6px 10px; border-radius: 5px 5px 0 0; display: flex; justify-content: space-between; font-size: 9.2px; }
    .site-table { border: 1px solid #cbd5e1; }
    .site-table th { background: #eff6ff; color: #1e3a8a; font-size: 8.2px; text-transform: uppercase; padding: 5px 6px; text-align: left; }
    .site-table td { padding: 5.5px 6px; border-top: 1px solid #e2e8f0; font-size: 8.8px; }
    .recap-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 14px; margin-top: 14px; }
    .recap-card { border: 1.5px solid #1d4ed8; border-radius: 6px; padding: 10px 12px; background: #f8fafc; }
  </style>
  <div class="draft-watermark">MULTI-SITE DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="ms-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;color:#1e3a8a;">MULTI-SITE CONSOLIDATED QUOTATION</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${groups.size} Site(s) · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Account:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    ${siteBlocks}
    <div class="recap-grid keep-together">
      <div class="recap-card">
        <div class="strong" style="font-size:9.5px;color:#1e3a8a;margin-bottom:6px;">Consolidated Site-Wise Recap</div>
        <table><thead><tr style="border-bottom:1px solid #cbd5e1;"><th>Destination Site</th><th class="num">Lines</th><th class="num">Site Net</th></tr></thead><tbody>${recapRows}</tbody></table>
        ${termsHtml ? `<div style="margin-top:8px;font-size:8.6px;color:#475569;">${termsHtml}</div>` : ''}
      </div>
      <div class="recap-card">${renderTotalsRows(doc.totals, doc.locale)}${sigHtml}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render12QuantityTiers(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const committedRows = doc.includedLines
    .filter((l) => !l.isAlternativeExcludedFromTotal)
    .map(
      (l) => `<tr>
        <td class="num">${l.ordinal}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? ` <span class="mono muted">(${esc(l.itemCode)})</span>` : ''}</td>
        <td class="num strong" style="background:#eef2ff;color:#312e81;">${fmtQty(l.quotedQuantity, l.unit)} ★</td>
        <td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td>
      </tr>`,
    )
    .join('');

  const tierBlocks = doc.includedLines
    .filter((l) => l.tierBreaks && l.tierBreaks.length > 0)
    .map(
      (l) => `<div class="tier-box keep-together">
        <div class="strong" style="font-size:9.2px;margin-bottom:4px;">Volume Break Ladder — ${esc(l.itemCode || l.itemTitle)} (Informational Alternatives — Excluded from Totals)</div>
        <div class="tier-ladder">
          ${(l.tierBreaks ?? [])
            .map(
              (tb) => `<div class="tier-step ${tb.selected ? 'tier-active' : ''}">
                <div class="tier-qty">${esc(tb.minQty)}+ ${esc(l.unit || 'units')}</div>
                <div class="tier-rate mono">${fmtMoney(tb.unitPrice, cur, doc.locale)}</div>
                ${tb.selected ? '<div class="tier-tag">SELECTED</div>' : ''}
              </div>`,
            )
            .join('')}
        </div>
      </div>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#4338ca' })}
    .qt-top { display: flex; justify-content: space-between; border-bottom: 2px solid #4338ca; padding-bottom: 10px; margin-bottom: 14px; }
    .qt-table th { background: #312e81; color: #fff; font-size: 8.5px; text-transform: uppercase; padding: 6px; text-align: left; }
    .qt-table td { padding: 6.5px 6px; border-bottom: 1px solid #e2e8f0; font-size: 9px; }
    .tier-box { margin-top: 12px; border: 1px dashed #6366f1; border-radius: 6px; padding: 9px 11px; background: #fafaff; }
    .tier-ladder { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
    .tier-step { border: 1px solid #cbd5e1; border-radius: 5px; padding: 6px 8px; background: #fff; text-align: center; }
    .tier-active { border: 2px solid #4338ca; background: #eef2ff; }
    .tier-qty { font-size: 8.5px; color: #475569; font-weight: 600; }
    .tier-rate { font-size: 11px; font-weight: 700; color: #0f172a; margin-top: 2px; }
    .tier-tag { display: inline-block; margin-top: 3px; font-size: 7px; font-weight: 700; background: #4338ca; color: #fff; padding: 1px 5px; border-radius: 999px; }
  </style>
  <div class="draft-watermark">VOLUME TIERS DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="qt-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;color:#312e81;">QUANTITY TIER &amp; VOLUME BREAK QUOTE</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Buyer:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    <div class="strong" style="font-size:9.2px;text-transform:uppercase;color:#312e81;margin-bottom:5px;">Committed Selected Quantity Schedule</div>
    <table class="qt-table">
      <thead><tr><th class="num">#</th><th>Item</th><th class="num">Selected Qty</th><th class="num">Tier Unit Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${committedRows}</tbody>
    </table>
    <div style="display:flex;justify-content:flex-end;margin-top:12px;" class="keep-together">
      <div style="width:290px;border:1.5px solid #4338ca;border-radius:6px;padding:10px 12px;background:#f8fafc;">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${tierBlocks}
    ${termsHtml || sigHtml ? `<div style="margin-top:12px;font-size:9px;color:#334155;" class="keep-together">${termsHtml}${sigHtml}</div>` : ''}
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render13ComparisonBrief(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const cols = doc.includedLines.slice(0, 4);
  const foundIdx = cols.findIndex((l) => !l.isAlternativeExcludedFromTotal);
  const nominatedIdx = foundIdx >= 0 ? foundIdx : 0;
  const nominated = cols[nominatedIdx];
  const nominatedLetter = String.fromCharCode(65 + nominatedIdx);
  const hasChargeableFreight =
    doc.totals.freightMode === 'chargeable' && doc.totals.freightAmount && Number(doc.totals.freightAmount) > 0;
  const nominatedTotal = hasChargeableFreight
    ? computeDisplayTotalAmount(doc.totals) ?? nominated?.lineSubtotal ?? null
    : nominated?.lineSubtotal ?? null;

  return `<style>
    ${buildBasePrintCss({ landscape: cols.length >= 3, accent: '#0f172a' })}
    .cmp-top { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 12px; }
    .no-sum-note { background: #fefce8; border: 1px solid #fde047; color: #713f12; padding: 7px 11px; border-radius: 5px; font-size: 9px; font-weight: 600; margin-bottom: 12px; }
    .cmp-grid { display: grid; grid-template-columns: repeat(${Math.max(1, cols.length)}, 1fr); gap: 10px; margin-bottom: 14px; }
    .cmp-col { border: 1.5px solid #cbd5e1; border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; }
    .cmp-col.primary { border-color: #0f172a; }
    .cmp-col-h { background: #f1f5f9; padding: 9px 11px; border-bottom: 1px solid #cbd5e1; }
    .cmp-col.primary .cmp-col-h { background: #0f172a; color: #ffffff; }
    .cmp-row { padding: 6px 11px; border-bottom: 1px solid #f1f5f9; font-size: 8.8px; }
    .cmp-row span { display: block; font-size: 7.5px; text-transform: uppercase; color: #64748b; }
    .nom-box { border: 1.5px solid #0f172a; border-radius: 8px; padding: 11px 14px; background: #f8fafc; display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  </style>
  <div class="draft-watermark">COMPARISON DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="cmp-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 34 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;">OPTION COMPARISON BRIEF</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)}${buyerDisplayName(doc) ? ` · For ${esc(buyerDisplayName(doc))}` : ''} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? renderPartyLines(doc.buyer) : ''}
      </div>
    </header>
    ${
      cols.length > 1
        ? `<div class="no-sum-note">
            MUTUALLY EXCLUSIVE ALTERNATIVES: Options below are presented side-by-side for selection and are NOT summed across alternatives.
          </div>`
        : ''
    }
    <div class="cmp-grid">
      ${cols
        .map((l, idx) => {
          const stockBadge = formatVerifiedStockBadge(l.stockStatus);
          const sub = cleanLineSubtitle(l);
          return `<div class="cmp-col ${idx === nominatedIdx ? 'primary' : ''} keep-together">
            <div class="cmp-col-h">
              <div style="font-size:8px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.8;">OPTION ${String.fromCharCode(65 + idx)}${idx === nominatedIdx ? ' · NOMINATED' : ''}</div>
              <div class="strong" style="font-size:11px;margin-top:2px;">${esc(l.itemTitle)}</div>
              ${l.itemCode ? `<div class="mono" style="font-size:8.5px;opacity:0.8;">${esc(l.itemCode)}</div>` : ''}
            </div>
            <div class="cmp-row"><span>Unit Rate</span><strong class="mono" style="font-size:12px;">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</strong></div>
            <div class="cmp-row"><span>Quantity${l.billingBasis ? ' &amp; Basis' : ''}</span><strong>${fmtQty(l.quotedQuantity, l.unit)}${l.billingBasis ? ` · ${esc(fmtBasis(l.billingBasis))}` : ''}</strong></div>
            <div class="cmp-row"><span>Option Total (Excl. Tax)</span><strong class="mono" style="font-size:11px;">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</strong></div>
            ${stockBadge ? `<div class="cmp-row"><span>Availability</span><strong>${esc(stockBadge)}</strong></div>` : ''}
            ${sub ? `<div class="cmp-row"><span>Specifications</span><div>${esc(sub)}</div></div>` : ''}
          </div>`;
        })
        .join('')}
    </div>
    ${
      nominated
        ? `<div class="nom-box keep-together">
            <div>
              <div style="font-size:8px;text-transform:uppercase;color:#475569;font-weight:700;">Nominated Selection Summary (Option ${nominatedLetter})</div>
              <div class="strong" style="font-size:11.5px;">${esc(nominated.itemTitle)}${nominated.itemCode ? ` (${esc(nominated.itemCode)})` : ''}</div>
              ${
                hasChargeableFreight
                  ? `<div class="muted" style="font-size:8.8px;">${esc(doc.totals.freightLabel || 'Shipping / Freight')}: ${fmtMoney(doc.totals.freightAmount, cur, doc.locale)}</div>`
                  : ''
              }
              ${
                doc.totals.taxConfirmed
                  ? `<div class="muted" style="font-size:8.8px;">${esc(doc.totals.taxLabel)}: ${doc.totals.taxAmount ? fmtMoney(doc.totals.taxAmount, cur, doc.locale) : 'applicable'}</div>`
                  : ''
              }
            </div>
            <div style="text-align:right;">
              <div class="muted" style="font-size:8px;">${hasChargeableFreight ? 'Selected Total (Excl. Tax)' : 'Selected Option Net'}</div>
              <div class="mono strong" style="font-size:16px;">${fmtMoney(nominatedTotal, cur, doc.locale)}</div>
            </div>
          </div>`
        : ''
    }
    ${termsHtml || sigHtml ? `<div style="margin-top:12px;font-size:9px;color:#334155;" class="keep-together">${termsHtml}${sigHtml}</div>` : ''}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render14TimeMaterials(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftCeiling = Boolean(termsHtml || sigHtml);
  const expenses = doc.includedLines.filter(
    (l) => l.scheduleGroup === 'expense' || /travel|expense|reimburs|lodging|freight|consumable/i.test(l.itemTitle),
  );
  const resources = doc.includedLines.filter((l) => !expenses.includes(l));

  return `<style>
    ${buildBasePrintCss({ accent: '#b45309' })}
    .tm-head { display: flex; justify-content: space-between; border-bottom: 2px solid #b45309; padding-bottom: 10px; margin-bottom: 14px; }
    .tm-table th { background: #78350f; color: #fff; font-size: 8.4px; text-transform: uppercase; padding: 6px; text-align: left; }
    .tm-table td { padding: 6px; border-bottom: 1px solid #e2e8f0; font-size: 9px; }
    .ceiling-box { margin-top: 14px; border: 1.5px solid #b45309; background: #fffbeb; border-radius: 6px; padding: 11px 14px; display: ${hasLeftCeiling ? 'grid; grid-template-columns: 1.25fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} }
  </style>
  <div class="draft-watermark">T&amp;M ESTIMATE</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="tm-head">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;color:#78350f;">TIME &amp; MATERIALS ESTIMATE</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Client:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    <div class="strong" style="font-size:9.2px;text-transform:uppercase;color:#92400e;margin-bottom:5px;">Resource &amp; Time Ledger</div>
    <table class="tm-table">
      <thead><tr><th class="num">#</th><th>Role / Resource</th><th>Billing Rate Basis</th><th class="num">Est. Duration</th><th class="num">Hourly / Unit Rate</th><th class="num">Est. Amount</th></tr></thead>
      <tbody>
        ${resources.map((l) => `<tr><td class="num">${l.ordinal}</td><td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? ` <span class="mono muted">(${esc(l.itemCode)})</span>` : ''}</td><td>${esc(fmtBasis(l.billingBasis || 'per_hour'))}</td><td class="num mono">${fmtQty(l.quotedQuantity, l.unit || 'hrs')}</td><td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
      </tbody>
    </table>
    ${
      expenses.length > 0
        ? `<div class="strong" style="font-size:9.2px;text-transform:uppercase;color:#92400e;margin:12px 0 5px;">Reimbursable Expenses &amp; Materials</div>
          <table class="tm-table">
            <thead><tr><th class="num">#</th><th>Expense Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Est. Cost</th></tr></thead>
            <tbody>${expenses.map((l) => `<tr><td class="num">${l.ordinal}</td><td>${esc(l.itemTitle)}${l.itemCode ? ` <span class="mono muted">(${esc(l.itemCode)})</span>` : ''}</td><td class="num">${fmtQty(l.quotedQuantity, l.unit)}</td><td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}</tbody>
          </table>`
        : ''
    }
    <div class="ceiling-box keep-together">
      ${
        hasLeftCeiling
          ? `<div style="font-size:9px;color:#78350f;">
              ${termsHtml ? `<div class="strong" style="margin-bottom:4px;">Commercial &amp; Billing Terms</div><div>${termsHtml}</div>` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="${hasLeftCeiling ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render15RentalSchedule(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftMeta = Boolean(termsHtml || sigHtml);
  const firstStart = doc.includedLines.find((l) => l.rentalStartDate)?.rentalStartDate;
  const firstEnd = doc.includedLines.find((l) => l.rentalEndDate)?.rentalEndDate;
  const firstDur = doc.includedLines.find((l) => l.rentalDurationLabel)?.rentalDurationLabel;

  const calCells: string[] = [];
  if (firstStart) calCells.push(`<div><span>Hire Start Date</span><strong>${fmtDate(firstStart, doc.locale, doc.timezone)}</strong></div>`);
  if (firstEnd) calCells.push(`<div><span>Hire End Date</span><strong>${fmtDate(firstEnd, doc.locale, doc.timezone)}</strong></div>`);
  if (firstDur) calCells.push(`<div><span>Duration Band</span><strong>${esc(firstDur)}</strong></div>`);

  let depositAcc = new Decimal(0);
  for (const l of doc.includedLines) {
    if (l.securityDeposit) {
      try {
        depositAcc = depositAcc.plus(new Decimal(l.securityDeposit));
      } catch {
        // ignore invalid deposit
      }
    }
  }
  const depositTotal = doc.totals.refundableDepositTotal || (depositAcc.gt(0) ? depositAcc.toFixed(2) : null);

  return `<style>
    ${buildBasePrintCss({ accent: '#0e7490' })}
    .rent-header { text-align: center; border-bottom: 2px solid #0e7490; padding-bottom: 12px; margin-bottom: 14px; }
    .cal-band { display: grid; grid-template-columns: repeat(${Math.max(1, calCells.length)}, 1fr); gap: 10px; background: #ecfeff; border: 1px solid #a5f3fc; border-radius: 8px; padding: 10px 12px; margin-bottom: 14px; text-align: center; }
    .cal-band span { display: block; font-size: 7.8px; text-transform: uppercase; color: #155e75; font-weight: 700; }
    .cal-band strong { font-size: 11px; color: #0f172a; }
    .rent-table th { background: #155e75; color: #fff; font-size: 8.4px; text-transform: uppercase; padding: 6px; text-align: left; }
    .rent-table td { padding: 6.5px 6px; border-bottom: 1px solid #e2e8f0; font-size: 9px; }
    .deposit-card { margin-top: 12px; border: 1.5px dashed #0e7490; background: #f0fdfa; border-radius: 6px; padding: 9px 12px; display: flex; justify-content: space-between; align-items: center; }
  </style>
  <div class="draft-watermark">RENTAL DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="rent-header">
      <div style="display:flex;justify-content:center;margin-bottom:6px;">${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}</div>
      <div style="font-size:15px;font-weight:700;color:#155e75;">EQUIPMENT HIRE &amp; RENTAL SCHEDULE</div>
      <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)}${buyerDisplayName(doc) ? ` · Lessee: ${esc(buyerDisplayName(doc))}` : ''} · Date ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
      ${renderPartyLines(doc.seller) ? `<div style="margin-top:4px;font-size:8.4px;color:#475569;">${[doc.seller.address, doc.seller.phone, doc.seller.email, doc.seller.taxId ? `${doc.seller.registrationLabel || 'Tax ID'}: ${doc.seller.taxId}` : null].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
      ${hasBuyerInfo(doc.buyer) ? `<div style="margin-top:3px;font-size:8.4px;color:#334155;">${renderPartyLines(doc.buyer)}</div>` : ''}
    </header>
    ${calCells.length > 0 ? `<div class="cal-band">${calCells.join('')}</div>` : ''}
    <table class="rent-table">
      <thead><tr><th class="num">#</th><th>Equipment / Asset</th><th>Hire Basis</th><th class="num">Qty / Duration</th><th class="num">Hire Rate</th><th class="num">Rental Charge</th></tr></thead>
      <tbody>
        ${doc.includedLines.map((l) => `<tr><td class="num">${l.ordinal}</td><td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? ` <span class="mono muted">(${esc(l.itemCode)})</span>` : ''}</td><td>${esc(fmtBasis(l.billingBasis || 'per_day'))}</td><td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td><td class="num mono">${fmtMoney(l.unitPrice, cur, doc.locale)}</td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
      </tbody>
    </table>
    ${
      depositTotal
        ? `<div class="deposit-card keep-together">
            <div><strong style="color:#155e75;">Refundable Security Deposit (Held Separately — Not Rental Income)</strong><div class="muted" style="font-size:8.4px;">Refundable upon inspection and return of equipment in working order.</div></div>
            <div class="mono strong" style="font-size:13px;color:#0f172a;">${fmtMoney(depositTotal, cur, doc.locale)}</div>
          </div>`
        : ''
    }
    <div style="${hasLeftMeta ? 'display:grid;grid-template-columns:1.2fr 1fr;gap:14px;' : 'display:flex;justify-content:flex-end;'}margin-top:12px;" class="keep-together">
      ${hasLeftMeta ? `<div style="font-size:9px;color:#334155;">${termsHtml}${sigHtml}</div>` : ''}
      <div style="border:1px solid #a5f3fc;background:#f8fafc;padding:10px 12px;border-radius:6px;${hasLeftMeta ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}
