/**
 * Templates 06–10:
 *  06 Milestone Proposal   — Vertical phase timeline, achievement criteria, payment schedule, milestone summary
 *  07 Recurring Plans      — Plan columns, setup fees separated from recurring charges, billing cadence & renewal strip
 *  08 Maintenance Coverage — Asset roster, coverage matrix, service windows, separate exclusions panel
 *  09 Supply & Install     — Two independent Material (A) & Labor (B) schedules, handover conditions, totals bridge
 *  10 RFQ Compliance       — Buyer-prescribed line order, dedicated buyer ref column, compliance/deviation cells, crosswalk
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

export function render06MilestoneProposal(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftPay = Boolean(termsHtml || sigHtml);
  const phases = doc.includedLines
    .map((l) => {
      const sub = cleanLineSubtitle(l);
      return `<div class="ms-node keep-together">
        <div class="ms-badge">P${l.ordinal}</div>
        <div class="ms-body">
          <div class="ms-head">
            <span class="strong" style="font-size:10.5px;">${esc(l.phaseName || `Phase ${l.ordinal}: ${l.itemTitle}`)}${l.itemCode ? ` <span class="mono muted" style="font-size:8.5px;">(${esc(l.itemCode)})</span>` : ''}</span>
            <span class="mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</span>
          </div>
          ${sub ? `<div class="muted" style="font-size:9px;margin-top:2px;"><strong>Achievement Criteria:</strong> ${esc(sub)}</div>` : ''}
          <div class="ms-meta">Qty/Scope: ${fmtQty(l.quotedQuantity, l.unit)}${l.billingBasis ? ` · Basis: ${esc(fmtBasis(l.billingBasis))}` : ''}${l.milestonePct ? ` · Weight: ${esc(l.milestonePct)}%` : ''}</div>
        </div>
      </div>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#4f46e5' })}
    .ms-header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #4f46e5; padding-bottom: 12px; margin-bottom: 16px; }
    .timeline { position: relative; padding-left: 20px; border-left: 2px solid #c7d2fe; margin-left: 12px; }
    .ms-node { position: relative; margin-bottom: 12px; display: flex; gap: 10px; }
    .ms-badge { position: absolute; left: -34px; top: 2px; width: 26px; height: 26px; border-radius: 50%; background: #4f46e5; color: #fff; font-size: 9px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
    .ms-body { flex: 1; border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 12px; background: #ffffff; }
    .ms-head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
    .ms-meta { margin-top: 4px; font-size: 8.3px; color: #64748b; }
    .pay-sched { margin-top: 16px; display: ${hasLeftPay ? 'grid; grid-template-columns: 1.25fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} }
    .pay-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
  </style>
  <div class="draft-watermark">DRAFT PROPOSAL</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="ms-header">
      <div>
        ${renderSellerLogoOrMark(doc, { maxHeightPx: 38 })}
        <div style="margin-top:4px;">${renderPartyLines(doc.seller)}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:15px;font-weight:700;color:#312e81;">MILESTONE IMPLEMENTATION PROPOSAL</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:6px;"><strong>Client:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    <div style="font-size:9.5px;font-weight:700;text-transform:uppercase;color:#4f46e5;letter-spacing:0.06em;margin-bottom:10px;">Execution Phases &amp; Sign-Off Gates</div>
    <div class="timeline">${phases}</div>
    <div class="pay-sched keep-together">
      ${
        hasLeftPay
          ? `<div class="pay-box">
              ${termsHtml ? `<div class="strong" style="font-size:9.5px;margin-bottom:6px;">Payment Schedule &amp; Governance</div><div style="font-size:9px;color:#334155;">${termsHtml}</div>` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div class="pay-box" style="border-color:#4f46e5;background:#eef2ff;${hasLeftPay ? '' : 'min-width:290px;'}">
        <div class="strong" style="font-size:9.5px;color:#312e81;margin-bottom:6px;">Milestone Investment Summary</div>
        ${renderTotalsRows(doc.totals, doc.locale)}
      </div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render07RecurringPlans(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftMeta = Boolean(termsHtml || sigHtml);
  const setupLines = doc.includedLines.filter(
    (l) => l.scheduleGroup === 'setup' || /setup|onboarding|implementation|one[-\s]?time/i.test(`${l.billingBasis ?? ''} ${l.itemTitle}`),
  );
  const recurringLines = doc.includedLines.filter((l) => !setupLines.includes(l));

  const sumGroup = (items: typeof doc.includedLines) => {
    let acc = new Decimal(0);
    for (const i of items) if (i.lineSubtotal) acc = acc.plus(new Decimal(i.lineSubtotal));
    return acc.toFixed(2);
  };

  const planCards = recurringLines
    .slice(0, 3)
    .map(
      (l) => `<div class="plan-col keep-together">
        <div class="plan-cadence">${esc(fmtBasis(l.billingBasis || 'per_month'))}</div>
        <div class="plan-name">${esc(l.itemTitle)}</div>
        <div class="plan-price mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</div>
        <div class="muted" style="font-size:8.5px;">Qty/Seats: ${fmtQty(l.quotedQuantity, l.unit)}</div>
        <div class="plan-net mono">Subtotal: ${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</div>
      </div>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#2563eb' })}
    .saas-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; margin-bottom: 14px; }
    .plan-grid { display: grid; grid-template-columns: repeat(${Math.max(1, Math.min(3, recurringLines.length))}, 1fr); gap: 10px; margin-bottom: 14px; }
    .plan-col { border: 1.5px solid #2563eb; border-radius: 8px; padding: 12px; background: #ffffff; }
    .plan-cadence { display: inline-block; background: #dbeafe; color: #1d4ed8; font-size: 8px; font-weight: 700; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; margin-bottom: 6px; }
    .plan-name { font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 6px; }
    .plan-price { font-size: 15px; font-weight: 700; color: #1e40af; margin-bottom: 4px; }
    .plan-net { margin-top: 8px; padding-top: 6px; border-top: 1px solid #e2e8f0; font-size: 9.5px; font-weight: 700; }
    .split-tables { display: grid; grid-template-columns: ${setupLines.length > 0 ? '1fr 1fr' : '1fr'}; gap: 12px; margin-bottom: 14px; }
    .sub-card { border: 1px solid #cbd5e1; border-radius: 6px; overflow: hidden; }
    .sub-card-h { background: #f1f5f9; padding: 6px 10px; font-size: 8.8px; font-weight: 700; text-transform: uppercase; color: #334155; display: flex; justify-content: space-between; }
    .sub-card td { padding: 6px 9px; border-bottom: 1px solid #f1f5f9; font-size: 8.8px; }
    .renewal-strip { background: #0f172a; color: #f8fafc; padding: 10px 14px; border-radius: 6px; display: flex; justify-content: space-between; align-items: center; font-size: 9px; margin-bottom: 12px; }
  </style>
  <div class="draft-watermark">SUBSCRIPTION DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="saas-head">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 34 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div class="strong" style="font-size:13px;color:#1e3a8a;">RECURRING SUBSCRIPTION &amp; SETUP QUOTE</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)}${buyerDisplayName(doc) ? ` · Prepared for ${esc(buyerDisplayName(doc))}` : ''}</div>
        <div class="p-line">Date: ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? renderPartyLines(doc.buyer) : ''}
      </div>
    </header>
    ${recurringLines.length > 0 ? `<div class="plan-grid">${planCards}</div>` : ''}
    <div class="split-tables">
      ${
        recurringLines.length > 0
          ? `<div class="sub-card">
              <div class="sub-card-h"><span>Recurring Charges</span><span class="mono">${fmtMoney(sumGroup(recurringLines), cur, doc.locale)}</span></div>
              <table><tbody>
                ${recurringLines.map((l) => `<tr><td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? ` <span class="mono muted" style="font-size:8px;">(${esc(l.itemCode)})</span>` : ''}<div class="muted">${fmtQty(l.quotedQuantity, l.unit)}${l.billingBasis ? ` · ${esc(fmtBasis(l.billingBasis))}` : ''}</div></td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
              </tbody></table>
            </div>`
          : ''
      }
      ${
        setupLines.length > 0
          ? `<div class="sub-card">
              <div class="sub-card-h"><span>One-Time Setup / Onboarding</span><span class="mono">${fmtMoney(sumGroup(setupLines), cur, doc.locale)}</span></div>
              <table><tbody>
                ${setupLines.map((l) => `<tr><td><strong>${esc(l.itemTitle)}</strong>${l.itemCode ? ` <span class="mono muted" style="font-size:8px;">(${esc(l.itemCode)})</span>` : ''}<div class="muted">${fmtQty(l.quotedQuantity, l.unit)}</div></td><td class="num mono strong">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
              </tbody></table>
            </div>`
          : ''
      }
    </div>
    ${
      doc.terms.paymentTerms
        ? `<div class="renewal-strip keep-together">
            <div><strong>Billing Cadence &amp; Payment:</strong> ${esc(doc.terms.paymentTerms)}</div>
            <div class="mono">Date: ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
          </div>`
        : ''
    }
    <div style="${hasLeftMeta ? 'display:grid;grid-template-columns:1.2fr 1fr;gap:14px;' : 'display:flex;justify-content:flex-end;'}" class="keep-together">
      ${hasLeftMeta ? `<div style="font-size:9px;color:#334155;">${termsHtml}${sigHtml}</div>` : ''}
      <div style="border:1px solid #bfdbfe;background:#f8fafc;padding:10px 12px;border-radius:6px;${hasLeftMeta ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render08MaintenanceCoverage(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftMeta = Boolean(termsHtml || sigHtml);
  const covBoxes: string[] = [];
  if (doc.terms.deliveryTerms) covBoxes.push(`<div class="cov-box"><span>Service Window</span><strong>${esc(doc.terms.deliveryTerms)}</strong></div>`);
  if (doc.terms.warrantyTerms) covBoxes.push(`<div class="cov-box"><span>SLA &amp; Preventive Visits</span><strong>${esc(doc.terms.warrantyTerms)}</strong></div>`);
  covBoxes.push(`<div class="cov-box"><span>Covered Assets</span><strong>${doc.includedLines.length} Registered Line(s)</strong></div>`);

  const rosterRows = doc.includedLines
    .map(
      (l) => `<tr>
        <td class="num mono">${l.ordinal}</td>
        <td class="mono">${esc(l.itemCode || '—')}</td>
        <td><strong>${esc(l.itemTitle)}</strong>${l.siteName ? `<div class="muted" style="font-size:8.2px;">Site: ${esc(l.siteName)}</div>` : ''}</td>
        <td class="num">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td>${esc(fmtBasis(l.billingBasis || 'annual_amc'))}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
      </tr>`,
    )
    .join('');

  return `<style>
    ${buildBasePrintCss({ accent: '#047857' })}
    .amc-head { display: flex; justify-content: space-between; border-bottom: 2px solid #047857; padding-bottom: 10px; margin-bottom: 14px; }
    .cov-grid { display: grid; grid-template-columns: repeat(${covBoxes.length}, 1fr); gap: 8px; margin-bottom: 14px; }
    .cov-box { border: 1px solid #a7f3d0; background: #ecfdf5; border-radius: 6px; padding: 8px 10px; }
    .cov-box span { display: block; font-size: 7.8px; text-transform: uppercase; color: #065f46; font-weight: 700; }
    .cov-box strong { font-size: 10px; color: #0f172a; }
    .roster th { background: #064e3b; color: #fff; font-size: 8.5px; text-transform: uppercase; padding: 6px; text-align: left; }
    .roster td { padding: 6.5px 6px; border-bottom: 1px solid #e2e8f0; font-size: 9px; }
    .excl-panel { margin-top: 12px; border: 1px solid #fcd34d; background: #fffbeb; border-radius: 6px; padding: 9px 12px; font-size: 8.8px; color: #78350f; }
  </style>
  <div class="draft-watermark">AMC DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="amc-head">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;color:#065f46;">MAINTENANCE &amp; SUPPORT COVERAGE (AMC)</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Covered Account:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    <div class="cov-grid">${covBoxes.join('')}</div>
    <div class="strong" style="font-size:9.5px;text-transform:uppercase;color:#065f46;margin-bottom:5px;">Covered Asset Roster &amp; Fee</div>
    <table class="roster">
      <thead><tr><th class="num">#</th><th>Asset Code</th><th>Equipment / Coverage Scope</th><th class="num">Units</th><th>Coverage Basis</th><th class="num">Fee</th></tr></thead>
      <tbody>${rosterRows}</tbody>
    </table>
    ${
      doc.terms.exclusions?.length
        ? `<div class="excl-panel keep-together">
            <div class="strong" style="margin-bottom:3px;">Coverage Exclusions</div>
            <div>${esc(doc.terms.exclusions.join(' · '))}</div>
          </div>`
        : ''
    }
    <div style="${hasLeftMeta ? 'display:grid;grid-template-columns:1.2fr 1fr;gap:14px;' : 'display:flex;justify-content:flex-end;'}margin-top:12px;" class="keep-together">
      ${hasLeftMeta ? `<div style="font-size:9px;color:#334155;">${termsHtml}${sigHtml}</div>` : ''}
      <div style="border:1px solid #a7f3d0;background:#f8fafc;padding:10px 12px;border-radius:6px;${hasLeftMeta ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render09SupplyInstall(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const hasLeftBridge = Boolean(termsHtml || sigHtml);
  const laborLines = doc.includedLines.filter(
    (l) => l.scheduleGroup === 'labor' || l.itemKind === 'service_offering' || /install|commission|labor|labour|fitting|wiring|visit/i.test(`${l.itemTitle} ${l.billingBasis ?? ''}`),
  );
  const materialLines = doc.includedLines.filter((l) => !laborLines.includes(l));

  const sumGroup = (items: typeof doc.includedLines) => {
    let acc = new Decimal(0);
    for (const i of items) if (i.lineSubtotal) acc = acc.plus(new Decimal(i.lineSubtotal));
    return acc.toFixed(2);
  };

  const renderSched = (title: string, badge: string, items: typeof doc.includedLines) => `<div style="margin-bottom:12px;">
    <div style="display:flex;justify-content:space-between;align-items:center;background:#1e293b;color:#fff;padding:6px 10px;border-radius:5px 5px 0 0;font-size:9.2px;font-weight:700;">
      <span>${esc(badge)} · ${esc(title)}</span>
      <span class="mono">Schedule Subtotal: ${fmtMoney(sumGroup(items), cur, doc.locale)}</span>
    </div>
    <table style="border:1px solid #cbd5e1;">
      <thead><tr style="background:#f1f5f9;"><th class="num" style="padding:5px;width:28px">#</th><th style="padding:5px">Code</th><th style="padding:5px">Description</th><th class="num" style="padding:5px">Qty</th><th class="num" style="padding:5px">Rate</th><th class="num" style="padding:5px">Amount</th></tr></thead>
      <tbody>
        ${items.map((l) => `<tr><td class="num" style="padding:5.5px;border-top:1px solid #e2e8f0">${l.ordinal}</td><td class="mono" style="padding:5.5px;border-top:1px solid #e2e8f0">${esc(l.itemCode || '—')}</td><td style="padding:5.5px;border-top:1px solid #e2e8f0"><strong>${esc(l.itemTitle)}</strong></td><td class="num" style="padding:5.5px;border-top:1px solid #e2e8f0">${fmtQty(l.quotedQuantity, l.unit)}</td><td class="num mono" style="padding:5.5px;border-top:1px solid #e2e8f0">${fmtMoney(l.unitPrice, cur, doc.locale)}</td><td class="num mono strong" style="padding:5.5px;border-top:1px solid #e2e8f0">${fmtMoney(l.lineSubtotal, cur, doc.locale)}</td></tr>`).join('')}
      </tbody>
    </table>
  </div>`;

  return `<style>
    ${buildBasePrintCss({ accent: '#1e293b' })}
    .si-top { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14px; border-bottom: 2px solid #0f172a; padding-bottom: 10px; }
    .bridge { display: ${hasLeftBridge ? 'grid; grid-template-columns: 1.2fr 1fr; gap: 14px;' : 'flex; justify-content: flex-end;'} margin-top: 10px; border: 1.5px solid #0f172a; border-radius: 6px; padding: 11px 13px; background: #f8fafc; }
  </style>
  <div class="draft-watermark">SUPPLY &amp; INSTALL</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="si-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 36 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:700;">SUPPLY &amp; INSTALLATION QUOTATION</div>
        <div class="mono muted">${esc(doc.isPreview ? 'PREVIEW' : doc.draftCode)} · ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
        ${hasBuyerInfo(doc.buyer) ? `${buyerDisplayName(doc) ? `<div style="margin-top:4px;"><strong>Buyer:</strong> ${esc(buyerDisplayName(doc))}</div>` : ''}${renderPartyLines(doc.buyer)}` : ''}
      </div>
    </header>
    ${materialLines.length > 0 ? renderSched('Material & Equipment Supply', 'SCHEDULE A', materialLines) : ''}
    ${laborLines.length > 0 ? renderSched('Installation, Commissioning & Labor', 'SCHEDULE B', laborLines) : ''}
    <div class="bridge keep-together">
      ${
        hasLeftBridge
          ? `<div style="font-size:9px;color:#334155;">
              ${termsHtml ? `<div class="strong" style="margin-bottom:4px;">Commercial &amp; Handover Terms</div>${termsHtml}` : ''}
              ${sigHtml}
            </div>`
          : ''
      }
      <div style="${hasLeftBridge ? '' : 'min-width:290px;'}">
        ${materialLines.length > 0 && laborLines.length > 0 ? `<div class="t-row"><span>Schedule A (Materials)</span><span class="mono">${fmtMoney(sumGroup(materialLines), cur, doc.locale)}</span></div><div class="t-row"><span>Schedule B (Install &amp; Labor)</span><span class="mono">${fmtMoney(sumGroup(laborLines), cur, doc.locale)}</span></div><div style="border-top:1px solid #cbd5e1;margin:5px 0;"></div>` : ''}
        ${renderTotalsRows(doc.totals, doc.locale)}
      </div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}

export function render10RfqCompliance(doc: QuoteDocument): string {
  const cur = doc.totals.currency;
  const termsHtml = renderTermsList(doc);
  const sigHtml = renderSignatoryBlock(doc);
  const rows = doc.includedLines
    .map((l) => {
      const status = (l.complianceStatus || 'compliant').toUpperCase();
      const badgeColor = status === 'COMPLIANT' ? '#065f46;background:#d1fae5' : status === 'DEVIATION' ? '#92400e;background:#fef3c7' : '#334155;background:#f1f5f9';
      const reqLabel = l.requestedSpec?.trim() || cleanLineSubtitle(l) || l.itemTitle;
      return `<tr>
        <td class="mono strong">${esc(l.buyerRef || `RFQ-${String(l.ordinal).padStart(3, '0')}`)}</td>
        <td>${esc(reqLabel)}</td>
        <td><div class="strong">${esc(l.itemTitle)}</div>${l.itemCode ? `<div class="mono muted">${esc(l.itemCode)}</div>` : ''}</td>
        <td><span class="status-pill" style="color:${badgeColor}">${esc(status)}</span>${l.complianceNote ? `<div class="muted" style="font-size:8px;margin-top:2px;">${esc(l.complianceNote)}</div>` : ''}</td>
        <td class="num mono">${fmtQty(l.quotedQuantity, l.unit)}</td>
        <td class="num mono">${fmtMoney(l.unitPrice, l.currency ?? cur, doc.locale)}</td>
        <td class="num mono strong">${fmtMoney(l.lineSubtotal, l.currency ?? cur, doc.locale)}</td>
      </tr>`;
    })
    .join('');

  return `<style>
    ${buildBasePrintCss({ landscape: true, accent: '#334155' })}
    .rfq-top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #334155; padding-bottom: 9px; margin-bottom: 10px; }
    .rfq-table th { background: #334155; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5.5px 6px; text-align: left; }
    .rfq-table td { padding: 5.5px 6px; border-bottom: 1px solid #e2e8f0; font-size: 8.6px; vertical-align: top; }
    .crosswalk { margin-top: 10px; display: ${termsHtml ? 'grid; grid-template-columns: 1.4fr 1fr; gap: 12px;' : 'flex; justify-content: flex-end;'} }
    .cw-box { border: 1px solid #cbd5e1; border-radius: 5px; padding: 9px 11px; background: #f8fafc; font-size: 8.8px; }
  </style>
  <div class="draft-watermark">RFQ RESPONSE DRAFT</div>
  <div class="doc-shell">
    ${renderDraftBanner(doc)}
    <header class="rfq-top">
      <div>${renderSellerLogoOrMark(doc, { maxHeightPx: 32 })}${renderPartyLines(doc.seller)}</div>
      <div style="text-align:center;">
        <div style="font-size:13px;font-weight:700;">RFQ COMPLIANCE SCHEDULE &amp; PRICED ANNEXURE</div>
        <div class="muted" style="font-size:8.5px;">Buyer Line Order Strictly Preserved · Ref: ${esc(doc.referenceNumber || (doc.isPreview ? 'PREVIEW' : doc.draftCode))}</div>
      </div>
      <div style="text-align:right;">
        ${doc.buyer.legalName ? `<div class="strong">${esc(doc.buyer.legalName)}</div>` : ''}
        ${hasBuyerInfo(doc.buyer) ? renderPartyLines(doc.buyer) : ''}
        <div class="p-line">Date: ${fmtDate(doc.createdAt, doc.locale, doc.timezone)}</div>
      </div>
    </header>
    <table class="rfq-table">
      <thead>
        <tr><th style="width:74px">Buyer Ref</th><th>Buyer Requirement</th><th>Offered Item &amp; Code</th><th style="width:110px">Compliance</th><th class="num" style="width:68px">Qty</th><th class="num" style="width:82px">Unit Rate</th><th class="num" style="width:90px">Amount</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="crosswalk keep-together">
      ${
        termsHtml
          ? `<div class="cw-box">
              <div class="strong" style="margin-bottom:4px;">Commercial Terms &amp; Notes</div>
              ${termsHtml}
            </div>`
          : ''
      }
      <div class="cw-box" style="${termsHtml ? '' : 'min-width:290px;'}">${renderTotalsRows(doc.totals, doc.locale)}${sigHtml}</div>
    </div>
    ${renderExcludedLinesBlock(doc)}
    ${renderDraftFooter(doc)}
  </div>`;
}
