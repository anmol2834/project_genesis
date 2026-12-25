/**
 * Templates 01–05:
 *  01 Executive Letter   — Editorial letterhead, salutation, compact inset table, closing & signature
 *  02 Precision Ledger   — A4 Landscape dense ruled financial ledger, narrow strip, reconciliation bar
 *  03 Product Spotlight  — Split top hero, large model identity cards, stacked spec panels & price band
 *  04 Technical Schedule — Engineering numbered sections, side-by-side requested vs offered specs
 *  05 Service Scope      — Wide scope narrative, included/excluded columns, deliverables checklist, bottom fee panel
 */
import type { QuoteDocument } from '../quote-document.model.js';
import {
  buildBasePrintCss,
  cleanLineSubtitle,
  esc,
  fmtBasis,
  fmtDate,
  fmtMoney,
  fmtQty,
  formatVerifiedStockBadge,
  buyerDisplayName,
  hasAnyDiscount,
  hasAnyVerifiedStock,
  hasBuyerInfo,
  renderBuyerInline,
  renderCustomFieldsBlock,
  renderDraftBanner,
  renderDraftFooter,
  renderExcludedLinesBlock,
  renderPartyLines,
  renderSellerLogoOrMark,
  renderSignatoryBlock,
  renderTermsList,
  renderTotalsRows,
} from '../template-primitives.js';

export function render01ExecutiveLetter(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const hidden = doc.documentConfig?.hiddenSections ?? {};
  const showDisc = hasAnyDiscount(doc);
  const showStock = hasAnyVerifiedStock(doc);
  const showSku = !hidden.skuCodes;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasClosing = Boolean(termsHtml || sigHtml);
  const headerCustom = renderCustomFieldsBlock(doc, 'header');
  const buyerCustom = renderCustomFieldsBlock(doc, 'buyer');
  const docTitle = doc.documentConfig?.documentTitle?.trim() || doc.documentTitle?.trim() || 'Commercial Quotation Summary';
  const greetingText =
    doc.documentConfig?.greetingText?.trim() ||
    `Thank you for your inquiry${doc.projectTitle ? ` regarding ${doc.projectTitle}` : ''}. We are pleased to submit our formal commercial quotation below.`;

  const colCount = 5 + (showStock ? 1 : 0) + (showDisc ? 1 : 0);
  const rows = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      const stockBadge = showStock ? formatVerifiedStockBadge(l.stockStatus) : null;
      return `<tr>
        <td style="width:28px" class="num muted">${l.ordinal}</td>
        <td>
          <div class="strong">${esc(l.itemTitle)}</div>
          ${showSku && l.itemCode ? `<div class="mono muted" style="font-size:8.5px;">${esc(l.itemCode)}</div>` : ''}
          ${sub ? `<div class="muted" style="font-size:8.5px;">${esc(sub)}</div>` : ''}
        </td>
        <td class="num">${fmtQty(l.quotedQuantity, l.unit)}</td>
        ${showStock ? `<td>${stockBadge ? `<span class="status-pill">${esc(stockBadge)}</span>` : '—'}</td>` : ''}
        <td class="num mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</td>
        ${showDisc ? `<td class="num">${Number(l.discountPct) > 0 ? `${esc(l.discountPct)}%` : '—'}</td>` : ''}
        <td class="num strong mono">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#1e293b' })}
    .letterhead { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 14px; border-bottom: 1.5px solid #0f172a; margin-bottom: 18px; }
    .lh-right { text-align: right; max-width: 260px; }
    .letter-date { display: flex; justify-content: space-between; margin-bottom: 16px; font-size: 9.8px; color: #334155; }
    .recipient-box { margin-bottom: 16px; }
    .salutation { font-size: 11px; font-weight: 600; margin-bottom: 8px; }
    .prose { font-size: 10px; color: #334155; margin: 0 0 14px 0; line-height: 1.6; max-width: 640px; }
    .inset-card { border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; margin: 14px 0 16px; }
    .inset-head { background: #f8fafc; padding: 7px 12px; font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; border-bottom: 1px solid #e2e8f0; }
    .inset-table th { background: #ffffff; font-size: 8.5px; text-transform: uppercase; color: #64748b; padding: 7px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    .inset-table td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; }
    .inset-totals { background: #f8fafc; padding: 10px 14px; display: flex; justify-content: flex-end; border-top: 1px solid #e2e8f0; }
    .inset-totals-inner { width: 270px; }
    .closing-row { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; margin-top: 18px; }
    .terms-mini { flex: 1; font-size: 9px; color: #475569; line-height: 1.55; }
  </style>
  <div class="draft-watermark">DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    ${
      !hidden.sellerHeader
        ? `<header class="letterhead">
            <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 44 })}</div>
            <div class="lh-right">${renderPartyLines(doc.seller)}${headerCustom}</div>
          </header>`
        : ''
    }
    <div class="letter-date">
      <div><strong>Date:</strong> ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
      <div class="mono"><strong>Ref:</strong> ${esc(doc.isPreview ? 'DRAFT PREVIEW' : doc.draftCode)}${doc.referenceNumber ? ` · ${esc(doc.referenceNumber)}` : ''}</div>
    </div>
    ${
      !hidden.buyerBlock && (hasBuyerInfo(doc.buyer) || buyerCustom)
        ? `<div class="recipient-box">
            ${doc.buyer.legalName ? `<div class="strong" style="font-size:11px;">${esc(doc.buyer.legalName)}</div>` : ''}
            ${renderPartyLines(doc.buyer)}
            ${buyerCustom}
          </div>`
        : ''
    }
    ${
      !hidden.greeting
        ? `<div class="salutation">Dear ${esc(doc.buyer.contactName || doc.buyer.legalName || 'Sir / Madam')},</div>
           <p class="prose">${esc(greetingText)}</p>`
        : ''
    }
    <div class="inset-card">
      <div class="inset-head">${esc(docTitle)}</div>
      <table class="inset-table">
        <thead>
          <tr><th class="num">#</th><th>Description</th><th class="num">Qty</th>${showStock ? '<th>Stock</th>' : ''}<th class="num">Unit Rate</th>${showDisc ? '<th class="num">Disc.</th>' : ''}<th class="num">Amount</th></tr>
        </thead>
        <tbody>${rows || `<tr><td colspan="${colCount}" class="muted">No included lines.</td></tr>`}</tbody>
      </table>
      <div class="inset-totals">
        <div class="inset-totals-inner">${renderTotalsRows(doc.totals, doc.locale)}</div>
      </div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${
      hasClosing
        ? `<div class="closing-row keep-together">
            ${termsHtml ? `<div class="terms-mini">${termsHtml}</div>` : '<div></div>'}
            ${sigHtml}
          </div>`
        : ''
    }
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render02PrecisionLedger(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const showDisc = hasAnyDiscount(doc);
  const showStock = hasAnyVerifiedStock(doc);
  const showBuyer = hasBuyerInfo(doc.buyer);
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftRecon = Boolean(termsHtml || sigHtml);
  const colSpan = 6 + (showDisc ? 2 : 0) + (showStock ? 1 : 0);
  const rows = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      const stockBadge = formatVerifiedStockBadge(l.stockStatus);
      return `<tr>
        <td class="num mono">${String(l.ordinal).padStart(2, '0')}</td>
        <td class="mono">${esc(l.itemCode || '—')}</td>
        <td><div class="strong">${esc(l.itemTitle)}</div>${sub ? `<div class="muted" style="font-size:8px">${esc(sub)}</div>` : ''}</td>
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</td>
        ${showDisc ? `<td class="num mono">${fmtMoney(l.lineGross, l.currency ?? cur, doc.locale)}</td><td class="num mono">${Number(l.discountPct) > 0 ? `${esc(l.discountPct)}%` : '—'}</td>` : ''}
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
        ${showStock ? `<td>${stockBadge ? `<span class="status-pill">${esc(stockBadge)}</span>` : ''}</td>` : ''}
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ landscape: true, accent: '#0f172a' })}
    .ledger-bar { display: grid; grid-template-columns: ${showBuyer ? '1.4fr 1.2fr 1fr' : '1.5fr 1fr'}; gap: 10px; border: 1.5px solid #0f172a; padding: 8px 11px; margin-bottom: 10px; background: #f8fafc; }
    .ledger-col-label { font-size: 7.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; font-weight: 700; margin-bottom: 2px; }
    .ledger-table { border: 1px solid #94a3b8; }
    .ledger-table th { background: #0f172a; color: #ffffff; font-size: 8px; text-transform: uppercase; letter-spacing: 0.05em; padding: 5.5px 6px; border-right: 1px solid #334155; text-align: left; }
    .ledger-table td { padding: 4.5px 6px; border-bottom: 1px solid #cbd5e1; border-right: 1px solid #e2e8f0; font-size: 8.8px; }
    .ledger-table tbody tr:nth-child(even) { background: #f8fafc; }
    .recon-strip { margin-top: 10px; display: ${hasLeftRecon ? 'grid; grid-template-columns: 1.5fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} border: 1.5px solid #0f172a; padding: 10px 12px; background: #ffffff; }
    .recon-meta { font-size: 8.8px; color: #334155; display: flex; flex-direction: column; gap: 4px; }
  </style>
  <div class="draft-watermark">DRAFT LEDGER</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <div class="ledger-bar">
      <div>
        <div class="ledger-col-label">Seller</div>
        ${renderSellerLogoOrMark(doc, { maxHeightPx: 28 })}
        ${renderPartyLines(doc.seller)}
      </div>
      ${
        showBuyer
          ? `<div>
              <div class="ledger-col-label">Buyer / Account</div>
              ${doc.buyer.legalName ? `<div class="strong" style="font-size:10.5px;">${esc(doc.buyer.legalName)}</div>` : ''}
              ${renderPartyLines(doc.buyer)}
            </div>`
          : ''
      }
      <div style="text-align:right;">
        <div class="ledger-col-label">Quotation Ledger Control</div>
        <div class="mono strong" style="font-size:11px;">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · v${doc.versionNumber}</div>
        <div class="p-line">Date: ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        <div class="p-line">Lines: ${doc.includedLines.length}</div>
        ${cur ? `<div class="p-line">Currency: ${esc(cur)}</div>` : ''}
      </div>
    </div>
    <table class="ledger-table">
      <thead>
        <tr>
          <th class="num" style="width:30px">#</th>
          <th style="width:92px">SKU / Code</th>
          <th>Item Description</th>
          <th class="num" style="width:74px">Qty</th>
          <th class="num" style="width:86px">Unit Rate</th>
          ${showDisc ? '<th class="num" style="width:86px">Gross</th><th class="num" style="width:46px">Disc</th>' : ''}
          <th class="num" style="width:94px">Amount</th>
          ${showStock ? '<th style="width:92px">Stock</th>' : ''}
        </tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="${colSpan}" class="muted">No active ledger lines.</td></tr>`}</tbody>
    </table>
    <div class="recon-strip keep-together">
      ${
        hasLeftRecon
          ? `<div class="recon-meta">
              ${termsHtml ? `<div class="ledger-col-label">Commercial Terms</div>${termsHtml}` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="${hasLeftRecon ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render03ProductSpotlight(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftBand = Boolean(termsHtml || sigHtml);
  const buyerInline = renderBuyerInline(doc.buyer);
  const cards = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      const stockBadge = formatVerifiedStockBadge(l.stockStatus);
      return `<article class="spot-card keep-together">
        <div class="spot-left">
          <div class="spot-eyebrow">ITEM ${String(l.ordinal).padStart(2, '0')}${l.itemCode ? ` · ${esc(l.itemCode)}` : ''}</div>
          <h2 class="spot-title">${esc(l.itemTitle)}</h2>
          ${sub ? `<p class="spot-desc">${esc(sub)}</p>` : ''}
          <div class="spot-specs">
            <div class="spec-chip"><span>Quantity</span><strong>${fmtQty(l.quotedQuantity, l.unit)}</strong></div>
            ${l.billingBasis ? `<div class="spec-chip"><span>Billing Basis</span><strong>${esc(fmtBasis(l.billingBasis))}</strong></div>` : ''}
            ${stockBadge ? `<div class="spec-chip"><span>Availability</span><strong>${esc(stockBadge)}</strong></div>` : ''}
            ${Number(l.discountPct) > 0 ? `<div class="spec-chip"><span>Discount</span><strong>${esc(l.discountPct)}%</strong></div>` : ''}
          </div>
        </div>
        <div class="spot-price-box">
          <div class="spot-price-label">Unit Rate</div>
          <div class="spot-unit mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</div>
          <div class="spot-sub-label">Line Total</div>
          <div class="spot-line-total mono">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</div>
        </div>
      </article>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#312e81' })}
    .hero-split { display: grid; grid-template-columns: 1.35fr 1fr; gap: 16px; padding: 16px 18px; border-radius: 10px; background: #0f172a; color: #ffffff; margin-bottom: 14px; }
    .hero-kicker { font-size: 8.5px; text-transform: uppercase; letter-spacing: 0.14em; color: #a5b4fc; margin-bottom: 6px; font-weight: 700; }
    .hero-h1 { margin: 0 0 6px; font-size: 18px; line-height: 1.2; font-weight: 700; }
    .hero-meta { border-left: 1px solid rgba(255,255,255,0.18); padding-left: 14px; font-size: 9px; color: #e2e8f0; display: flex; flex-direction: column; justify-content: center; gap: 3px; }
    .spot-card { display: grid; grid-template-columns: 1fr 185px; gap: 14px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px 16px; margin-bottom: 12px; background: #ffffff; }
    .spot-eyebrow { font-size: 8px; font-weight: 700; letter-spacing: 0.1em; color: #4338ca; text-transform: uppercase; }
    .spot-title { margin: 3px 0 8px; font-size: 14px; color: #0f172a; }
    .spot-desc { margin: 0 0 10px; font-size: 9.5px; color: #475569; }
    .spot-specs { display: flex; flex-wrap: wrap; gap: 8px; }
    .spec-chip { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; font-size: 8.5px; }
    .spec-chip span { display: block; color: #64748b; font-size: 7.5px; text-transform: uppercase; }
    .spot-price-box { background: #f8fafc; border-left: 2px solid #4338ca; border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; justify-content: center; text-align: right; }
    .spot-price-label, .spot-sub-label { font-size: 7.8px; text-transform: uppercase; color: #64748b; letter-spacing: 0.06em; }
    .spot-unit { font-size: 12px; font-weight: 600; color: #1e293b; margin-bottom: 8px; }
    .spot-line-total { font-size: 15px; font-weight: 700; color: #0f172a; }
    .price-band { margin-top: 14px; border-radius: 10px; border: 1.5px solid #0f172a; padding: 14px 16px; display: ${hasLeftBand ? 'grid; grid-template-columns: 1.2fr 1fr; gap: 18px;' : 'flex; justify-content: flex-end;'} background: #f8fafc; }
  </style>
  <div class="draft-watermark">DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="hero-split">
      <div>
        <div class="hero-kicker">Product Spotlight Proposal</div>
        <div style="margin-bottom:8px;">${renderSellerLogoOrMark(doc, { maxHeightPx: 34, inverted: true })}</div>
        <h1 class="hero-h1">${esc(doc.projectTitle || 'Commercial Product Quotation')}</h1>
        ${renderPartyLines(doc.seller) ? `<div style="font-size:8px;color:#cbd5e1;margin-top:4px;opacity:0.9;">${[doc.seller.address, doc.seller.cityStateZip, doc.seller.phone, doc.seller.taxId ? `${doc.seller.registrationLabel || 'Tax ID'}: ${doc.seller.taxId}` : null].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
      </div>
      <div class="hero-meta">
        <div><strong>Quotation:</strong> <span class="mono">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)}</span></div>
        <div><strong>Date:</strong> ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${doc.terms.validityDays ? `<div><strong>Valid For:</strong> ${doc.terms.validityDays} days</div>` : ''}
        ${doc.seller.email ? `<div><strong>Contact:</strong> ${esc(doc.seller.email)}</div>` : ''}
      </div>
    </header>
    ${buyerInline ? `<div style="margin:0 0 12px;padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;font-size:8.8px;color:#1e293b;"><strong>Prepared For:</strong> ${buyerInline}</div>` : ''}
    ${cards}
    <div class="price-band keep-together">
      ${
        hasLeftBand
          ? `<div style="font-size:9px;color:#334155;line-height:1.6;">
              ${termsHtml ? `<div class="strong" style="margin-bottom:4px;font-size:10px;">Terms &amp; Assurance</div>${termsHtml}` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="${hasLeftBand ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render04TechnicalSchedule(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const showBuyer = hasBuyerInfo(doc.buyer);
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftComm = Boolean(termsHtml || sigHtml);
  const specRows = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      return `<tr>
        <td class="num mono">${l.ordinal}</td>
        <td class="mono strong">${esc(l.itemCode || '—')}</td>
        <td>${esc(l.requestedSpec || l.itemTitle)}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${sub ? `<div class="muted" style="font-size:8.5px;margin-top:2px;">${esc(sub)}</div>` : ''}</td>
        <td><span class="status-pill">${esc((l.complianceStatus || 'compliant').toUpperCase())}</span></td>
      </tr>`;
    })
    .join('');

  const commRows = doc.includedLines
    .map(
      (l) => `<tr>
        <td class="num mono">${l.ordinal}</td>
        <td class="mono">${esc(l.itemCode || '—')}</td>
        <td>${esc(l.itemTitle)}</td>
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
      </tr>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#0369a1' })}
    .sec-head { display: flex; align-items: center; gap: 8px; margin: 14px 0 8px; border-bottom: 1.5px solid #0369a1; padding-bottom: 4px; }
    .sec-num { background: #0369a1; color: #fff; font-family: monospace; font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 3px; }
    .sec-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #0f172a; }
    .ctrl-grid { display: grid; grid-template-columns: ${showBuyer ? '1fr 1fr' : '1fr'}; gap: 10px; border: 1px solid #cbd5e1; padding: 10px; background: #f8fafc; }
    .eng-table { border: 1px solid #cbd5e1; }
    .eng-table th { background: #e0f2fe; color: #0c4a6e; font-size: 8.5px; text-transform: uppercase; padding: 6px; border: 1px solid #bae6fd; text-align: left; }
    .eng-table td { padding: 6px; border: 1px solid #e2e8f0; font-size: 9px; vertical-align: top; }
    .comm-bottom { display: ${hasLeftComm ? 'grid; grid-template-columns: 1.2fr 1fr; gap: 16px;' : 'flex; justify-content: flex-end;'} margin-top: 12px; }
    .tot-box { border: 1px solid #0369a1; padding: 10px 12px; background: #f0f9ff; border-radius: 4px; ${hasLeftComm ? '' : 'min-width:290px;'} }
  </style>
  <div class="draft-watermark">TECHNICAL DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 38 })}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;letter-spacing:0.03em;">TECHNICAL &amp; COMMERCIAL SCHEDULE</div>
        <div class="mono muted">Doc: ${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · Rev v${doc.versionNumber} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
      </div>
    </div>

    <div class="sec-head"><span class="sec-num">1.0</span><span class="sec-title">Document Control &amp; Parties</span></div>
    <div class="ctrl-grid">
      <div><div class="muted" style="font-size:8px;text-transform:uppercase;font-weight:700;">Supplier</div><div class="strong">${esc(doc.seller.legalName)}</div>${renderPartyLines(doc.seller)}</div>
      ${
        showBuyer
          ? `<div><div class="muted" style="font-size:8px;text-transform:uppercase;font-weight:700;">Client / Engineering Authority</div>${doc.buyer.legalName ? `<div class="strong">${esc(doc.buyer.legalName)}</div>` : ''}${renderPartyLines(doc.buyer)}</div>`
          : ''
      }
    </div>

    <div class="sec-head"><span class="sec-num">2.0</span><span class="sec-title">Technical Specification Matrix</span></div>
    <table class="eng-table">
      <thead><tr><th class="num" style="width:28px">#</th><th style="width:88px">Model / SKU</th><th>Requested Specification</th><th>Offered Equipment / Model</th><th style="width:76px">Status</th></tr></thead>
      <tbody>${specRows}</tbody>
    </table>

    <div class="sec-head"><span class="sec-num">3.0</span><span class="sec-title">Commercial Price Schedule</span></div>
    <table class="eng-table">
      <thead><tr><th class="num" style="width:28px">#</th><th style="width:88px">SKU</th><th>Equipment</th><th class="num" style="width:70px">Qty</th><th class="num" style="width:90px">Unit Price</th><th class="num" style="width:96px">Amount</th></tr></thead>
      <tbody>${commRows}</tbody>
    </table>

    <div class="comm-bottom keep-together">
      ${
        hasLeftComm
          ? `<div>
              ${termsHtml ? `<div class="sec-head" style="margin-top:0;"><span class="sec-num">4.0</span><span class="sec-title">Commercial Conditions</span></div><div style="font-size:9px;color:#334155;">${termsHtml}</div>` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div class="tot-box">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render05ServiceScope(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftFee = Boolean(termsHtml || sigHtml);
  const inclusions = doc.terms.inclusions?.length
    ? doc.terms.inclusions
    : doc.includedLines.map((l) => `${l.itemTitle} (${fmtQty(l.quotedQuantity, l.unit)})`);
  const exclusions = doc.terms.exclusions?.length ? doc.terms.exclusions : [];

  const deliverables = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      return `<div class="deliv-row keep-together">
        <span class="deliv-box">☐</span>
        <div style="flex:1;">
          <div class="strong">${esc(l.itemTitle)}${l.itemCode ? ` <span class="mono muted">(${esc(l.itemCode)})</span>` : ''}</div>
          ${sub ? `<div class="muted" style="font-size:8.8px;">${esc(sub)}</div>` : ''}
        </div>
        <div class="num mono" style="min-width:110px;">
          <div>${fmtQty(l.quotedQuantity, l.unit)}</div>
          <div class="strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</div>
        </div>
      </div>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#0f766e' })}
    .scope-top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f766e; padding-bottom: 12px; margin-bottom: 14px; }
    .narrative { background: #f0fdfa; border-left: 4px solid #0f766e; padding: 10px 14px; border-radius: 0 6px 6px 0; margin-bottom: 14px; }
    .inc-exc { display: grid; grid-template-columns: ${exclusions.length ? '1fr 1fr' : '1fr'}; gap: 12px; margin-bottom: 14px; }
    .col-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }
    .col-card h3 { margin: 0 0 6px; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; }
    .col-card ul { margin: 0; padding-left: 15px; font-size: 9px; color: #334155; }
    .col-card li { margin-bottom: 3px; }
    .deliv-head { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #0f766e; margin-bottom: 6px; }
    .deliv-row { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 6px; }
    .deliv-box { font-size: 12px; color: #0f766e; line-height: 1.2; }
    .fee-panel { margin-top: 14px; border-top: 2px solid #0f766e; background: #f8fafc; padding: 12px 14px; display: ${hasLeftFee ? 'grid; grid-template-columns: 1.2fr 1fr; gap: 16px;' : 'flex; justify-content: flex-end;'} border-radius: 6px; }
  </style>
  <div class="draft-watermark">SERVICE DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="scope-top">
      <div>
        ${renderSellerLogoOrMark(doc, { maxHeightPx: 38 })}
        <div style="margin-top:6px;">${renderPartyLines(doc.seller)}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:15px;font-weight:700;color:#0f766e;">SERVICE SCOPE &amp; FEE PROPOSAL</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:6px;"><strong>Client:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    <div class="narrative">
      <div class="strong" style="color:#115e59;margin-bottom:3px;">Engagement Scope Narrative</div>
      <div style="font-size:9.5px;color:#1e293b;">
        This service proposal defines the deliverables and commercial fees for ${esc(doc.projectTitle || (buyerDisplayName(doc) ? `services rendered to ${buyerDisplayName(doc)}` : 'the requested services'))}.
      </div>
    </div>
    <div class="inc-exc">
      <div class="col-card" style="border-top:3px solid #0f766e;">
        <h3 style="color:#0f766e;">Included in Scope</h3>
        <ul>${inclusions.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
      </div>
      ${
        exclusions.length
          ? `<div class="col-card" style="border-top:3px solid #64748b;">
              <h3 style="color:#475569;">Explicitly Excluded</h3>
              <ul>${exclusions.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
            </div>`
          : ''
      }
    </div>
    <div class="deliv-head">Deliverables &amp; Activity Checklist</div>
    ${deliverables}
    <div class="fee-panel keep-together">
      ${
        hasLeftFee
          ? `<div style="font-size:9px;color:#334155;">
              ${termsHtml ? `<div class="strong" style="margin-bottom:4px;">Commercial &amp; Engagement Terms</div>${termsHtml}` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="${hasLeftFee ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderDraftFooter(doc)}
  </div>`;
}
