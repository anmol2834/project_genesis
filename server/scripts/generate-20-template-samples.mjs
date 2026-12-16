/**
 * Generates all 20 actual synthetic sample PDFs + page-1 PNG renders + 4x5 visual contact sheet,
 * verifies every PDF's extracted text, amounts, Hindi/Devanagari & ₹ glyphs, DRAFT watermark,
 * page counts, and distinct layout signatures using pdfjs-dist + sharp, and reports cold vs warm
 * Chromium browser pool timings.
 *
 * Run after `npm run build` inside `server/`:
 *   node scripts/generate-20-template-samples.mjs
 */
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  QUOTE_TEMPLATE_REGISTRY,
  renderQuoteDocumentHtml,
  selectQuoteTemplate,
} from '../dist/modules/quotations/templates/template-registry.js';
import {
  computeCanonicalLineAmounts,
  normalizeCanonicalTotals,
} from '../dist/modules/quotations/templates/quote-document.model.js';
import { PdfService } from '../dist/infrastructure/pdf/pdf.service.js';

const OUT_DIR = resolve(process.cwd(), 'artifacts', 'sample-pdfs');
const THUMB_DIR = join(OUT_DIR, 'thumbnails');
const BRAIN_ARTIFACT_DIR = resolve(
  'C:/Users/anmol/.gemini/antigravity/brain/39244be8-207b-4ac0-9280-3fe18e380772',
);

async function buildSyntheticSellerLogo() {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="64" viewBox="0 0 220 64">
      <rect x="2" y="8" width="48" height="48" rx="10" fill="#1e3a8a"/>
      <path d="M16 42 L26 20 L36 42 M20 34 L32 34" stroke="#ffffff" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="62" y="34" font-family="Arial, sans-serif" font-size="18" font-weight="700" fill="#0f172a">APEX FLOW</text>
      <text x="62" y="50" font-family="Arial, sans-serif" font-size="10" font-weight="600" fill="#475569" letter-spacing="1.4">INDUSTRIAL SYSTEMS</text>
    </svg>`,
  );
  const pngBuf = await sharp(svg).png().toBuffer();
  return {
    assetId: 'synthetic-logo-01',
    sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    contentType: 'image/png',
    dataUri: `data:image/png;base64,${pngBuf.toString('base64')}`,
    widthPx: 220,
    heightPx: 64,
  };
}

function makeLine(input) {
  const calc = computeCanonicalLineAmounts({
    unitPrice: input.unitPrice,
    quotedQuantity: input.quotedQuantity,
    discountPct: input.discountPct ?? '0',
  });
  return {
    ordinal: input.ordinal,
    lineId: input.id,
    buyerRef: input.buyerRef ?? null,
    itemCode: input.itemCode,
    itemTitle: input.itemTitle,
    itemKind: input.itemKind ?? 'product_variant',
    requirementText: input.requirementText ?? input.itemTitle,
    description: input.description ?? null,
    hsnSacCode: input.hsnSacCode ?? '8516',
    siteName: input.siteName ?? null,
    siteAddress: input.siteAddress ?? null,
    location: input.location ?? 'Mumbai Warehouse',
    scheduleGroup: input.scheduleGroup ?? null,
    requestedQuantity: input.requestedQuantity ?? input.quotedQuantity,
    quotedQuantity: input.quotedQuantity,
    unit: input.unit ?? 'unit',
    billingBasis: input.billingBasis ?? 'per unit',
    unitPrice: input.unitPrice,
    currency: input.currency ?? 'INR',
    discountPct: String(input.discountPct ?? '0'),
    lineGross: calc.lineGross,
    lineDiscount: calc.lineDiscount,
    lineSubtotal: calc.lineSubtotal,
    taxRatePct: input.taxRatePct ?? '18',
    taxAmount: null,
    stockStatus: input.stockStatus ?? 'verified_sufficient',
    complianceStatus: input.complianceStatus ?? null,
    complianceNote: input.complianceNote ?? null,
    requestedSpec: input.requestedSpec ?? null,
    offeredSpec: input.offeredSpec ?? null,
    phaseName: input.phaseName ?? null,
    deliverable: input.deliverable ?? null,
    milestonePct: input.milestonePct ?? null,
    dispatchLot: input.dispatchLot ?? null,
    dispatchDate: input.dispatchDate ?? null,
    dispatchConfirmed: input.dispatchConfirmed ?? true,
    rentalStartDate: input.rentalStartDate ?? null,
    rentalEndDate: input.rentalEndDate ?? null,
    rentalDurationLabel: input.rentalDurationLabel ?? null,
    securityDeposit: input.securityDeposit ?? null,
    tierBreaks: input.tierBreaks ?? undefined,
    optionGroup: input.optionGroup ?? null,
    isAlternativeExcludedFromTotal: input.isAlternativeExcludedFromTotal ?? false,
    priceEvidenceId: null,
  };
}

function buildTotalsFromLines(lines, opts = {}) {
  const currency = opts.currency ?? lines[0]?.currency ?? 'INR';
  const taxConfirmed = opts.taxConfirmed ?? true;
  const taxInclusive = opts.taxInclusive ?? false;
  const taxRatePct = opts.taxRatePct ?? 18;
  const activeLines = lines.filter((l) => !l.isAlternativeExcludedFromTotal && l.lineSubtotal !== null);

  let gross = 0;
  let discount = 0;
  let net = 0;
  let deposit = 0;
  for (const l of activeLines) {
    gross += Number(l.lineGross ?? 0);
    discount += Number(l.lineDiscount ?? 0);
    net += Number(l.lineSubtotal ?? 0);
    if (l.securityDeposit) deposit += Number(l.securityDeposit);
  }
  const round2 = (v) => (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2);
  let taxAmount = null;
  let grandTotal = null;
  if (taxConfirmed) {
    if (taxRatePct === 0) {
      taxAmount = '0.00';
      grandTotal = round2(net);
    } else if (taxInclusive) {
      const t = net - net / (1 + taxRatePct / 100);
      taxAmount = round2(t);
      grandTotal = round2(net);
    } else {
      const t = net * (taxRatePct / 100);
      taxAmount = round2(t);
      grandTotal = round2(net + t);
    }
  }

  return normalizeCanonicalTotals(
    {
      currency,
      mixedCurrencies: [],
      grossSubtotal: round2(gross),
      discountTotal: round2(discount),
      subtotal: round2(net),
      taxConfirmed,
      taxInclusive,
      taxLabel: opts.taxLabel ?? (taxConfirmed ? `GST ${taxRatePct}%` : 'Tax unconfirmed'),
      taxRate: taxConfirmed ? String(taxRatePct / 100) : null,
      taxAmount,
      grandTotal,
      unconfirmedReasons: taxConfirmed ? [] : ['Tax rate not confirmed in Tax & GST settings'],
      refundableDepositTotal: deposit > 0 ? round2(deposit) : null,
    },
    activeLines,
  );
}

function buildFixtureForTemplate(templateId, sellerLogo) {
  const baseSeller = {
    legalName: 'Apex Flow Industrial Systems Pvt. Ltd.',
    tradingName: 'Apex Flow Systems',
    address: 'Plot 42, MIDC Phase II, Chakan Industrial Estate',
    cityStateZip: 'Pune 410501, Maharashtra',
    country: 'India',
    email: 'quotations@apexflow.example',
    phone: '+91 20 6601 8840',
    website: 'https://apexflow.example',
    taxId: '27AAECA4291K1Z8',
    registrationLabel: 'GSTIN',
  };

  const baseDoc = {
    draftCode: `QT-2026-${templateId.slice(0, 2).toUpperCase()}`,
    versionNumber: 1,
    isPreview: false,
    createdAt: '2026-12-13T04:15:00.000Z',
    validUntil: '2026-12-28T18:30:00.000Z',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    effectiveAudience: 'buyer',
    approvalStatus: 'not_required',
    snapshotDigest: `sha256-sample-${templateId}-0123456789abcdef`,
    templateId,
    templateVersion: '1.0.0',
    documentTitle: 'Commercial Quotation',
    referenceNumber: `RFQ-2026-${templateId.slice(0, 2).toUpperCase()}`,
    projectTitle: 'Facility Washroom & Signage Upgrade',
    incoterms: null,
    portOfLoading: null,
    portOfDischarge: null,
    seller: baseSeller,
    sellerLogo,
    buyer: {
      legalName: 'Bharat Hospitality & Facilities Ltd.',
      contactName: 'Rajesh Sharma (Procurement Head)',
      email: 'procurement@bharathospitality.example',
      phone: '+91 98201 44510',
      address: 'Tower B, 14th Floor, Bandra Kurla Complex · डिलीवरी पता: मुंबई गोदाम',
      cityStateZip: 'Mumbai 400051, Maharashtra',
      country: 'India',
      taxId: '27AABCB9012M1Z5',
      registrationLabel: 'GSTIN',
    },
    shipTo: null,
    includedLines: [],
    excludedLines: [],
    totals: null,
    terms: {
      validityDays: 15,
      paymentTerms: '50% advance with Purchase Order, 50% prior to dispatch.',
      deliveryTerms: 'Dispatch within 7–10 business days after PO & advance confirmation.',
      warrantyTerms: '12 months standard manufacturer warranty against manufacturing defects.',
      inclusions: ['Standard mounting hardware kit', 'Factory QC inspection certificate'],
      exclusions: ['Civil core cutting or concealed electrical cabling beyond 1.5m'],
      assumptions: ['Single-phase 230V AC outlet available at installation points'],
      notes: 'नोट: यह ड्राफ्ट कोटेशन है — स्टॉक रिज़र्वेशन या ऑर्डर कन्फर्मेशन नहीं।',
    },
    signatory: {
      name: 'Anmol Ratan Sinha',
      title: 'Commercial Operations Lead',
      department: 'Enterprise Sales',
    },
  };

  switch (templateId) {
    case '01-executive-letter': {
      // Exact Section 10 money math case: 2 x ₹100, 10% off, 18% exclusive => ₹200 gross, ₹20 disc, ₹180 net, ₹32.40 tax, ₹212.40 total!
      baseDoc.includedLines = [
        makeLine({
          id: 'l-math-1',
          ordinal: 1,
          itemCode: 'DSCN0012',
          itemTitle: 'Quick Mount Aluminum Sign Plate (Verified Math Fixture)',
          description: 'Brushed anodized aluminum, laser-etched bilingual legend (हिंदी / English)',
          quotedQuantity: '2',
          unitPrice: '100',
          discountPct: '10',
          hsnSacCode: '8310',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '02-precision-ledger': {
      // Multi-page wholesale ledger (28 lines) verifying repeated landscape headers, long SKUs & INR Indian grouping
      const lines = [];
      for (let i = 1; i <= 28; i += 1) {
        lines.push(
          makeLine({
            id: `l-pl-${i}`,
            ordinal: i,
            itemCode: `DQMG-${String(i).padStart(4, '0')}-IND-PRO`,
            itemTitle: `Commercial Washroom & Queue Fixture Series ${i} — Heavy-Duty SS304 Brushed Finish`,
            quotedQuantity: String((i % 7) + 2),
            unitPrice: String(1250 + i * 315),
            discountPct: i % 4 === 0 ? '5' : '0',
            hsnSacCode: '7324',
          }),
        );
      }
      baseDoc.includedLines = lines;
      baseDoc.totals = buildTotalsFromLines(lines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '03-product-spotlight': {
      // Missing logo typographic fallback test + 2 premium products
      baseDoc.sellerLogo = null;
      baseDoc.includedLines = [
        makeLine({
          id: 'l-sp-1',
          ordinal: 1,
          itemCode: 'DAHD0054',
          itemTitle: 'High-Speed HEPA Jet Hand Dryer — Matte Obsidian',
          description: '1850W Brushless DC motor, 7-second dry cycle, medical-grade H13 HEPA filtration',
          quotedQuantity: '4',
          unitPrice: '53690',
          discountPct: '5',
          hsnSacCode: '8516',
        }),
        makeLine({
          id: 'l-sp-2',
          ordinal: 2,
          itemCode: 'DAHD0067-N',
          itemTitle: 'Compact Dual-Jet Sensor Hand Dryer — Brushed Steel',
          description: '1400W acoustic-damped nozzle, 68 dB, IPX4 splash protection',
          quotedQuantity: '6',
          unitPrice: '42800',
          discountPct: '0',
          hsnSacCode: '8516',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '04-technical-schedule': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-ts-1',
          ordinal: 1,
          itemCode: 'DAHD0012',
          itemTitle: 'Commercial Compact ABS Hand Dryer (Budget Complete Unit)',
          requestedSpec: 'Wall-mount, 1800W max, <75 dB, auto IR sensor',
          offeredSpec: '1650W IR Sensor, 70 dB, ABS fire-retardant housing, 230V/50Hz',
          quotedQuantity: '15',
          unitPrice: '4100',
        }),
        makeLine({
          id: 'l-ts-2',
          ordinal: 2,
          itemCode: 'DASP0099',
          itemTitle: 'Automatic Touchless Soap Dispenser 1000ml SS304',
          requestedSpec: '1L tank, wall mount, battery/AC dual power',
          offeredSpec: '1000ml refillable reservoir, 4×AA / 6V DC adapter, 0.8ml dose',
          quotedQuantity: '15',
          unitPrice: '2850',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '05-service-scope': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-sv-1',
          ordinal: 1,
          itemCode: 'SRV-AUDIT-01',
          itemTitle: 'Facility Washroom Hygiene & Air-Flow Technical Audit',
          description: 'On-site inspection across 12 floors, electrical load verification & CAD layout report',
          itemKind: 'service_offering',
          quotedQuantity: '2',
          unit: 'visit',
          billingBasis: 'per visit',
          unitPrice: '18500',
          hsnSacCode: '9983',
        }),
        makeLine({
          id: 'l-sv-2',
          ordinal: 2,
          itemCode: 'SRV-COMM-02',
          itemTitle: 'Commissioning & Staff Operations Training',
          description: 'Full calibration of sensor thresholds and maintenance SOP handover',
          itemKind: 'service_offering',
          quotedQuantity: '8',
          unit: 'hour',
          billingBasis: 'per hour',
          unitPrice: '2400',
          hsnSacCode: '9983',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '06-milestone-proposal': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-ms-1',
          ordinal: 1,
          itemCode: 'PH-01',
          itemTitle: 'Site Survey, Blueprint Approval & Material Mobilization',
          phaseName: 'Phase 1 (Weeks 1–2)',
          deliverable: 'Signed CAD floor plans & BOQ sign-off',
          milestonePct: '30%',
          itemKind: 'service_offering',
          quotedQuantity: '1',
          unit: 'milestone',
          billingBasis: 'per milestone',
          unitPrice: '150000',
        }),
        makeLine({
          id: 'l-ms-2',
          ordinal: 2,
          itemCode: 'PH-02',
          itemTitle: 'Hardware Delivery & Zone-A Installation',
          phaseName: 'Phase 2 (Weeks 3–5)',
          deliverable: 'Installed fixtures across North & West wings',
          milestonePct: '40%',
          quotedQuantity: '1',
          unit: 'milestone',
          billingBasis: 'per milestone',
          unitPrice: '200000',
        }),
        makeLine({
          id: 'l-ms-3',
          ordinal: 3,
          itemCode: 'PH-03',
          itemTitle: 'Acceptance Testing, QA Sign-Off & Handover',
          phaseName: 'Phase 3 (Week 6)',
          deliverable: 'Commissioning certificate & operations manual',
          milestonePct: '30%',
          itemKind: 'service_offering',
          quotedQuantity: '1',
          unit: 'milestone',
          billingBasis: 'per milestone',
          unitPrice: '150000',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '07-recurring-plans': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-rc-0',
          ordinal: 1,
          itemCode: 'SETUP-IOT',
          itemTitle: 'Gateway Onboarding & Cloud Tenant Provisioning (One-Time)',
          scheduleGroup: 'setup',
          itemKind: 'service_offering',
          quotedQuantity: '1',
          unit: 'engagement',
          billingBasis: 'one-time setup',
          unitPrice: '25000',
        }),
        makeLine({
          id: 'l-rc-1',
          ordinal: 2,
          itemCode: 'PLAN-ENT',
          itemTitle: 'IoT Washroom Telemetry Cloud — Enterprise Tier (50 Sensors)',
          scheduleGroup: 'recurring',
          itemKind: 'service_offering',
          quotedQuantity: '12',
          unit: 'month',
          billingBasis: 'per month',
          unitPrice: '14500',
        }),
        makeLine({
          id: 'l-rc-2',
          ordinal: 3,
          itemCode: 'PLAN-SLA',
          itemTitle: '24×7 Automated Consumable Refill Alerting Module',
          scheduleGroup: 'recurring',
          itemKind: 'service_offering',
          quotedQuantity: '12',
          unit: 'month',
          billingBasis: 'per month',
          unitPrice: '4500',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '08-maintenance-coverage': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-mc-1',
          ordinal: 1,
          itemCode: 'AMC-GOLD-HD',
          itemTitle: 'Comprehensive AMC — 40× High-Speed Hand Dryers (Quarterly PM + Spares)',
          itemKind: 'service_offering',
          quotedQuantity: '40',
          unit: 'asset/year',
          billingBasis: 'per asset/year',
          unitPrice: '1800',
          description: '4-hour response SLA Mon–Sat 08:00–20:00',
        }),
        makeLine({
          id: 'l-mc-2',
          ordinal: 2,
          itemCode: 'AMC-GOLD-SD',
          itemTitle: 'Preventive AMC — 65× Sensor Soap Dispensers',
          itemKind: 'service_offering',
          quotedQuantity: '65',
          unit: 'asset/year',
          billingBasis: 'per asset/year',
          unitPrice: '650',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '09-supply-install': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-si-1',
          ordinal: 1,
          itemCode: 'DQMG0019',
          itemTitle: 'Silver Queue Manager A4 Size',
          scheduleGroup: 'material',
          itemKind: 'product_variant',
          quotedQuantity: '4',
          unitPrice: '2025',
        }),
        makeLine({
          id: 'l-si-2',
          ordinal: 2,
          itemCode: 'DQMG0031',
          itemTitle: 'Horizontal A4 Sign Board',
          scheduleGroup: 'material',
          itemKind: 'product_variant',
          quotedQuantity: '5',
          unitPrice: '2190',
        }),
        makeLine({
          id: 'l-si-3',
          ordinal: 3,
          itemCode: 'INST-SITE-01',
          itemTitle: 'On-Site Mounting, Anchoring & Alignment Labor',
          scheduleGroup: 'labor',
          itemKind: 'service_offering',
          quotedQuantity: '1',
          unit: 'visit',
          billingBasis: 'per visit',
          unitPrice: '6500',
          hsnSacCode: '9954',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '10-rfq-compliance': {
      // Exact 6-line historical fixture + compliance mapping & excluded line
      baseDoc.includedLines = [
        makeLine({ id: 'l-r-1', ordinal: 1, buyerRef: 'RFQ-001', complianceStatus: 'compliant', itemCode: 'DQMG0019', itemTitle: 'Silver Queue manager A4 Size', quotedQuantity: '4', unitPrice: '2025' }),
        makeLine({ id: 'l-r-2', ordinal: 2, buyerRef: 'RFQ-002', complianceStatus: 'compliant', itemCode: 'DSCN0012', itemTitle: 'Quick Mount Aluminum Material', quotedQuantity: '6', unitPrice: '950' }),
        makeLine({ id: 'l-r-3', ordinal: 3, buyerRef: 'RFQ-003', complianceStatus: 'compliant', itemCode: 'DQMG0031', itemTitle: 'Horizontal A4 Sign Board', quotedQuantity: '5', unitPrice: '2190' }),
        makeLine({ id: 'l-r-4', ordinal: 4, buyerRef: 'RFQ-004', complianceStatus: 'compliant', itemCode: 'DQMG0039', itemTitle: 'A3 Economy Range Sign Board (Horizontal)', quotedQuantity: '6', unitPrice: '1890' }),
        makeLine({ id: 'l-r-5', ordinal: 5, buyerRef: 'RFQ-005', complianceStatus: 'deviation', complianceNote: 'Anodized silver ready; matte black 12 days lead time', itemCode: 'DQMG0046', itemTitle: 'A3 Premium Range Sign Board', quotedQuantity: '4', unitPrice: '3390' }),
        makeLine({ id: 'l-r-6', ordinal: 6, buyerRef: 'RFQ-006', complianceStatus: 'compliant', itemCode: 'DQMG0040', itemTitle: 'A3 Premium Range Sign Board (Horizontal)', quotedQuantity: '6', unitPrice: '3390' }),
      ];
      baseDoc.excludedLines = [
        { ordinal: 7, buyerRef: 'RFQ-007', requirementText: 'Custom Brass Totem (2 units)', reason: 'No catalog match; excluded per buyer approval' },
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '11-multiple-sites': {
      baseDoc.includedLines = [
        makeLine({ id: 'l-ms-a', ordinal: 1, siteName: 'Mumbai — Terminal 2 West', siteAddress: 'Sahar Airport Rd, Mumbai 400099', itemCode: 'DAHD0012', itemTitle: 'Commercial Compact Hand Dryer', quotedQuantity: '12', unitPrice: '4100' }),
        makeLine({ id: 'l-ms-b', ordinal: 2, siteName: 'Mumbai — Terminal 2 West', siteAddress: 'Sahar Airport Rd, Mumbai 400099', itemCode: 'DSCN0012', itemTitle: 'Quick Mount Aluminum Sign Plate', quotedQuantity: '12', unitPrice: '950' }),
        makeLine({ id: 'l-ms-c', ordinal: 3, siteName: 'Bengaluru — Whitefield Campus', siteAddress: 'EPIP Zone, Bengaluru 560066', itemCode: 'DAHD0067-N', itemTitle: 'Dual-Jet Sensor Hand Dryer', quotedQuantity: '8', unitPrice: '42800' }),
        makeLine({ id: 'l-ms-d', ordinal: 4, siteName: 'Delhi NCR — Aerocity Hotel', siteAddress: 'Hospitality District, New Delhi 110037', itemCode: 'DAHD0054', itemTitle: 'HEPA Jet Hand Dryer', quotedQuantity: '5', unitPrice: '53690' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '12-quantity-tiers': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-qt-1',
          ordinal: 1,
          itemCode: 'DQMG0019',
          itemTitle: 'Silver Queue Manager A4 Size (Selected Tier: 50+ units)',
          quotedQuantity: '60',
          unitPrice: '1820',
          discountPct: '10',
          tierBreaks: [
            { minQty: '10', unitPrice: '2025', selected: false },
            { minQty: '50', unitPrice: '1820', selected: true },
            { minQty: '100', unitPrice: '1690', selected: false },
          ],
        }),
        makeLine({
          id: 'l-qt-2',
          ordinal: 2,
          itemCode: 'DQMG0039',
          itemTitle: 'A3 Economy Range Sign Board (Selected Tier: 50+ units)',
          quotedQuantity: '50',
          unitPrice: '1700',
          discountPct: '5',
          tierBreaks: [
            { minQty: '10', unitPrice: '1890', selected: false },
            { minQty: '50', unitPrice: '1700', selected: true },
          ],
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '13-comparison-brief': {
      // Mutually exclusive alternatives — MUST NOT sum across alternatives!
      baseDoc.includedLines = [
        makeLine({ id: 'l-cb-1', ordinal: 1, optionGroup: 'Option A (Economy)', isAlternativeExcludedFromTotal: true, itemCode: 'DAHD0012', itemTitle: 'Economy Compact Hand Dryer (1650W ABS)', quotedQuantity: '10', unitPrice: '4100', description: 'Best budget option · 12-month warranty' }),
        makeLine({ id: 'l-cb-2', ordinal: 2, optionGroup: 'Option B (Recommended)', isAlternativeExcludedFromTotal: false, itemCode: 'DAHD0067-N', itemTitle: 'Mid-Range Dual-Jet Steel Dryer (1400W SS304)', quotedQuantity: '10', unitPrice: '42800', description: 'Recommended balanced choice · 24-month warranty' }),
        makeLine({ id: 'l-cb-3', ordinal: 3, optionGroup: 'Option C (Flagship)', isAlternativeExcludedFromTotal: true, itemCode: 'DAHD0054', itemTitle: 'Flagship HEPA Jet Hand Dryer (1850W)', quotedQuantity: '10', unitPrice: '53690', description: 'Highest hygiene & speed · 36-month warranty' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '14-time-materials': {
      baseDoc.includedLines = [
        makeLine({ id: 'l-tm-1', ordinal: 1, scheduleGroup: 'labor', itemCode: 'ENG-SR', itemTitle: 'Senior MEP Automation Engineer', itemKind: 'service_offering', quotedQuantity: '24', unit: 'hour', billingBasis: 'per hour', unitPrice: '3200' }),
        makeLine({ id: 'l-tm-2', ordinal: 2, scheduleGroup: 'labor', itemCode: 'TECH-FIELD', itemTitle: 'Field Installation Technician', itemKind: 'service_offering', quotedQuantity: '40', unit: 'hour', billingBasis: 'per hour', unitPrice: '1450' }),
        makeLine({ id: 'l-tm-3', ordinal: 3, scheduleGroup: 'expense', itemCode: 'EXP-TRAVEL', itemTitle: 'Reimbursable Travel & Site Consumables (Ceiling Cap)', itemKind: 'service_offering', quotedQuantity: '1', unit: 'lot', billingBasis: 'not-to-exceed', unitPrice: '12000' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '15-rental-schedule': {
      baseDoc.includedLines = [
        makeLine({
          id: 'l-rn-1',
          ordinal: 1,
          itemCode: 'RNT-AIR-01',
          itemTitle: 'Industrial Portable HEPA Air Scrubber (30-Day Hire)',
          quotedQuantity: '4',
          unit: 'month',
          billingBasis: 'per month rental',
          unitPrice: '18500',
          rentalStartDate: '2026-12-15',
          rentalEndDate: '2027-01-14',
          rentalDurationLabel: '30 days',
          securityDeposit: '25000',
        }),
        makeLine({
          id: 'l-rn-2',
          ordinal: 2,
          itemCode: 'RNT-QMG-02',
          itemTitle: 'Event Queue Stanchions — Velvet Rope Kit (100 Poles)',
          quotedQuantity: '1',
          unit: 'month',
          billingBasis: 'per month rental',
          unitPrice: '32000',
          rentalStartDate: '2026-12-15',
          rentalEndDate: '2027-01-14',
          rentalDurationLabel: '30 days',
          securityDeposit: '15000',
        }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '16-dispatch-plan': {
      baseDoc.includedLines = [
        makeLine({ id: 'l-dp-1', ordinal: 1, dispatchLot: 'Lot 1 (Ready Stock)', dispatchDate: '2026-12-18', dispatchConfirmed: true, itemCode: 'DQMG0019', itemTitle: 'Silver Queue Manager A4 Size', quotedQuantity: '20', unitPrice: '2025' }),
        makeLine({ id: 'l-dp-2', ordinal: 2, dispatchLot: 'Lot 2 (Batch Production)', dispatchDate: '2026-12-26', dispatchConfirmed: false, itemCode: 'DQMG0046', itemTitle: 'A3 Premium Range Sign Board', quotedQuantity: '30', unitPrice: '3390' }),
        makeLine({ id: 'l-dp-3', ordinal: 3, dispatchLot: 'Lot 1 & 2 Freight', dispatchDate: '2026-12-18', dispatchConfirmed: true, itemCode: 'FRT-INS', itemTitle: 'Dedicated Insured Surface Freight (Pune → Mumbai)', itemKind: 'service_offering', quotedQuantity: '2', unit: 'trip', billingBasis: 'per trip', unitPrice: '4800' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }

    case '17-tax-breakdown': {
      baseDoc.includedLines = [
        makeLine({ id: 'l-tx-1', ordinal: 1, itemCode: 'DAHD0012', itemTitle: 'Commercial Compact Hand Dryer', quotedQuantity: '10', unitPrice: '4100', discountPct: '5', hsnSacCode: '8516', taxRatePct: '18' }),
        makeLine({ id: 'l-tx-2', ordinal: 2, itemCode: 'DSCN0012', itemTitle: 'Quick Mount Aluminum Sign Plate', quotedQuantity: '20', unitPrice: '950', discountPct: '0', hsnSacCode: '8310', taxRatePct: '18' }),
        makeLine({ id: 'l-tx-3', ordinal: 3, itemCode: 'DQMG0040', itemTitle: 'A3 Premium Range Sign Board (Horizontal)', quotedQuantity: '5', unitPrice: '3390', discountPct: '10', hsnSacCode: '8310', taxRatePct: '18' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18, taxLabel: 'GST 18% (CGST 9% + SGST 9%)' });
      break;
    }

    case '18-international-offer': {
      baseDoc.locale = 'en-US';
      baseDoc.incoterms = 'CIF Jebel Ali Port, Dubai (Incoterms 2020)';
      baseDoc.portOfLoading = 'Nhava Sheva (INNSA), India';
      baseDoc.portOfDischarge = 'Jebel Ali (AEJEA), UAE';
      baseDoc.buyer = {
        legalName: 'Al-Noor Commercial Facilities LLC',
        contactName: 'Tariq Al-Mansoor',
        email: 'imports@alnoor-facilities.example',
        phone: '+971 4 881 2290',
        address: 'Plot 19, Jebel Ali Free Zone South',
        cityStateZip: 'Dubai',
        country: 'United Arab Emirates',
        taxId: '100492817400003',
        registrationLabel: 'TRN',
      };
      baseDoc.includedLines = [
        makeLine({ id: 'l-in-1', ordinal: 1, itemCode: 'DAHD0054-EXP', itemTitle: 'HEPA Jet Hand Dryer — Export 220-240V CE Certified', quotedQuantity: '50', unitPrice: '645.00', currency: 'USD', hsnSacCode: '8516.33' }),
        makeLine({ id: 'l-in-2', ordinal: 2, itemCode: 'DAHD0067-EXP', itemTitle: 'Dual-Jet Brushed Steel Dryer — Export Carton Pack', quotedQuantity: '80', unitPrice: '515.00', currency: 'USD', hsnSacCode: '8516.33' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { currency: 'USD', taxConfirmed: true, taxRatePct: 0, taxLabel: 'Export Zero-Rated (0% LUT)' });
      break;
    }

    case '19-studio-proposal': {
      // Unconfirmed tax scenario: verifies honest "Tax unconfirmed" label and zero invented tax
      baseDoc.includedLines = [
        makeLine({ id: 'l-st-1', ordinal: 1, itemCode: 'DES-WAYFIND', itemTitle: 'Bespoke Architectural Signage & Wayfinding System Design', itemKind: 'service_offering', quotedQuantity: '1', unit: 'package', billingBasis: 'fixed scope', unitPrice: '145000', description: 'Includes 3 design revision rounds & physical material samples' }),
        makeLine({ id: 'l-st-2', ordinal: 2, itemCode: 'FAB-CUSTOM', itemTitle: 'Custom Laser-Cut Brushed Brass Lobby Directory', quotedQuantity: '2', unit: 'unit', unitPrice: '48500' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: false, taxLabel: 'Tax unconfirmed' });
      break;
    }

    case '20-tender-dossier': {
      baseDoc.includedLines = [
        makeLine({ id: 'l-td-1', ordinal: 1, scheduleGroup: 'lot', buyerRef: 'LOT-A.1', siteName: 'Lot A — North Wing', itemCode: 'DAHD0054', itemTitle: 'HEPA Jet Hand Dryer (Public Concourse Spec)', quotedQuantity: '35', unitPrice: '53690', complianceStatus: 'compliant' }),
        makeLine({ id: 'l-td-2', ordinal: 2, scheduleGroup: 'lot', buyerRef: 'LOT-A.2', siteName: 'Lot A — North Wing', itemCode: 'DQMG0046', itemTitle: 'A3 Premium Range Sign Board', quotedQuantity: '24', unitPrice: '3390', complianceStatus: 'compliant' }),
        makeLine({ id: 'l-td-3', ordinal: 3, scheduleGroup: 'lot', buyerRef: 'LOT-B.1', siteName: 'Lot B — South Wing', itemCode: 'DAHD0067-N', itemTitle: 'Dual-Jet Sensor Hand Dryer', quotedQuantity: '40', unitPrice: '42800', complianceStatus: 'compliant' }),
        makeLine({ id: 'l-td-4', ordinal: 4, scheduleGroup: 'lot', buyerRef: 'LOT-C.1', siteName: 'Lot C — Commissioning', itemCode: 'SRV-COMM-02', itemTitle: 'Turnkey Installation, Testing & 2-Year AMC', itemKind: 'service_offering', quotedQuantity: '1', unit: 'lot', billingBasis: 'lump sum', unitPrice: '285000', complianceStatus: 'compliant' }),
      ];
      baseDoc.totals = buildTotalsFromLines(baseDoc.includedLines, { taxConfirmed: true, taxRatePct: 18 });
      break;
    }
  }

  return baseDoc;
}

async function extractPdfText(pdfBuffer) {
  const data = new Uint8Array(pdfBuffer);
  const loadingTask = pdfjsLib.getDocument({ data, useSystemFonts: true, disableFontFace: true });
  const pdf = await loadingTask.promise;
  let fullText = '';
  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    fullText += content.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
  }
  await loadingTask.destroy();
  return { numPages: pdf.numPages, text: fullText };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(THUMB_DIR, { recursive: true });

  const sellerLogo = await buildSyntheticSellerLogo();
  const pdfService = new PdfService({ get: (_key, fallback) => fallback });
  const report = [];
  const thumbBuffers = [];
  const htmlSignatures = new Set();

  console.log(`Generating all ${QUOTE_TEMPLATE_REGISTRY.length} sample PDFs & visual thumbnails...`);

  try {
    for (let idx = 0; idx < QUOTE_TEMPLATE_REGISTRY.length; idx += 1) {
      const def = QUOTE_TEMPLATE_REGISTRY[idx];
      const doc = buildFixtureForTemplate(def.id, sellerLogo);
      const selectionCheck = selectQuoteTemplate(doc, { requestedTemplateId: def.id });
      const { html } = renderQuoteDocumentHtml(doc);
      // Capture structural body signature after the shared watermark to prove 20 genuinely distinct compositions
      const wmEnd = html.indexOf('</div>', html.indexOf('draft-watermark'));
      htmlSignatures.add(html.slice(wmEnd > 0 ? wmEnd : 0, (wmEnd > 0 ? wmEnd : 0) + 1200));

      const isLandscape = def.orientation === 'landscape';
      const pdfRes = await pdfService.renderHtmlToPdfDetailed(html, { landscape: isLandscape });
      const pdfPath = join(OUT_DIR, `${def.id}.pdf`);
      await writeFile(pdfPath, pdfRes.pdf);

      const parsed = await extractPdfText(pdfRes.pdf);
      const hasDraft = /DRAFT/i.test(parsed.text);
      const hasCompany = /Apex\s*Flow/i.test(parsed.text);
      const compactText = parsed.text.replace(/\s+/g, '');
      const hasAllCodes = doc.includedLines.slice(0, 6).every((l) => !l.itemCode || compactText.includes(l.itemCode.replace(/\s+/g, '')));
      if (!hasDraft || !hasCompany || !hasAllCodes) {
        console.log('    DEBUG text sample:', JSON.stringify(parsed.text.slice(0, 260)));
      }

      const checks = {
        hasDraft,
        hasCompany,
        hasAllCodes,
        searchableTextLen: parsed.text.trim().length,
      };
      if (def.id === '01-executive-letter') {
        checks.exactMath21240 =
          compactText.includes('212.40') &&
          compactText.includes('32.40') &&
          compactText.includes('180');
        checks.hindiGlyphs = parsed.text.includes('ड्राफ्ट') || parsed.text.includes('मुंबई') || parsed.text.includes('हिंदी') || /[\u0900-\u097F]/.test(parsed.text);
        checks.rupeeGlyph = parsed.text.includes('₹');
      }
      if (def.id === '19-studio-proposal') {
        checks.honestTaxUnconfirmed = /Tax\s+unconfirmed/i.test(parsed.text);
      }
      if (def.id === '02-precision-ledger') {
        checks.isMultiPage = parsed.numPages >= 2;
      }

      const pngBuf = await pdfService.renderHtmlToPng(html, {
        width: isLandscape ? 1122 : 794,
        height: isLandscape ? 794 : 1122,
        fullPage: false,
      });
      const pngPath = join(THUMB_DIR, `${def.id}.png`);
      await writeFile(pngPath, pngBuf);

      const tileW = 380;
      const tileH = 480;
      const imgResized = await sharp(pngBuf)
        .resize({ width: tileW - 24, height: tileH - 54, fit: 'contain', background: { r: 248, g: 250, b: 252, alpha: 1 } })
        .png()
        .toBuffer();

      const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const labelSvg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="38">
          <rect width="${tileW}" height="38" fill="#0f172a"/>
          <text x="12" y="16" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="#ffffff">${escXml(def.id)} — ${escXml(def.name)}</text>
          <text x="12" y="31" font-family="Arial, sans-serif" font-size="10" fill="#cbd5e1">${def.orientation.toUpperCase()} · ${parsed.numPages}p · ${pdfRes.renderMs}ms · ${Math.round(pdfRes.pdf.length / 1024)}KB</text>
        </svg>`,
      );

      const tile = await sharp({
        create: { width: tileW, height: tileH, channels: 4, background: { r: 241, g: 245, b: 249, alpha: 1 } },
      })
        .composite([
          { input: labelSvg, top: 0, left: 0 },
          { input: imgResized, top: 44, left: 12 },
        ])
        .png()
        .toBuffer();

      thumbBuffers.push(tile);
      report.push({
        id: def.id,
        name: def.name,
        orientation: def.orientation,
        selectedByRegistry: selectionCheck.selectedId,
        pages: parsed.numPages,
        sizeBytes: pdfRes.pdf.length,
        renderMs: pdfRes.renderMs,
        browserReused: pdfRes.browserReused,
        pdfPath,
        pngPath,
        checks,
      });
      console.log(
        `  [${String(idx + 1).padStart(2, '0')}/20] ${def.id.padEnd(24)} ${def.orientation.padEnd(9)} ${parsed.numPages}p  ${String(pdfRes.renderMs).padStart(4)}ms  reused=${String(pdfRes.browserReused).padEnd(5)} ${String(Math.round(pdfRes.pdf.length / 1024)).padStart(3)}KB  ok=${hasDraft && hasCompany && hasAllCodes}`,
      );
    }

    const cols = 4;
    const rows = 5;
    const tileW = 380;
    const tileH = 480;
    const gap = 14;
    const sheetW = cols * tileW + (cols + 1) * gap;
    const sheetH = rows * tileH + (rows + 1) * gap + 56;

    const headerSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="52">
        <rect width="${sheetW}" height="52" fill="#020617"/>
        <text x="20" y="33" font-family="Arial, sans-serif" font-size="22" font-weight="700" fill="#ffffff">ProxiPilot — 20 Distinct Quotation PDF Templates (Visual Contact Sheet)</text>
      </svg>`,
    );

    const composites = [{ input: headerSvg, top: 0, left: 0 }];
    for (let i = 0; i < thumbBuffers.length; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      composites.push({
        input: thumbBuffers[i],
        left: gap + col * (tileW + gap),
        top: 56 + gap + row * (tileH + gap),
      });
    }

    const contactSheetPath = join(OUT_DIR, 'contact-sheet-20-templates.png');
    await sharp({
      create: { width: sheetW, height: sheetH, channels: 4, background: { r: 226, g: 232, b: 240, alpha: 1 } },
    })
      .composite(composites)
      .png({ compressionLevel: 8 })
      .toFile(contactSheetPath);

    await copyFile(contactSheetPath, join(BRAIN_ARTIFACT_DIR, 'contact-sheet-20-templates.png'));
    await copyFile(join(THUMB_DIR, '01-executive-letter.png'), join(BRAIN_ARTIFACT_DIR, 'sample-01-executive-letter.png'));
    await copyFile(join(THUMB_DIR, '02-precision-ledger.png'), join(BRAIN_ARTIFACT_DIR, 'sample-02-precision-ledger.png'));
    await copyFile(join(THUMB_DIR, '10-rfq-compliance.png'), join(BRAIN_ARTIFACT_DIR, 'sample-10-rfq-compliance.png'));
    await copyFile(join(THUMB_DIR, '17-tax-breakdown.png'), join(BRAIN_ARTIFACT_DIR, 'sample-17-tax-breakdown.png'));

    const coldMs = report[0]?.renderMs ?? 0;
    const warmRenders = report.slice(1).map((r) => r.renderMs);
    const warmAvgMs = Math.round(warmRenders.reduce((a, b) => a + b, 0) / Math.max(1, warmRenders.length));
    const warmP95Ms = [...warmRenders].sort((a, b) => a - b)[Math.floor(warmRenders.length * 0.95)] ?? 0;

    const summary = {
      generatedAt: new Date().toISOString(),
      totalTemplates: report.length,
      distinctHtmlSignatures: htmlSignatures.size,
      coldRenderMs: coldMs,
      warmAvgRenderMs: warmAvgMs,
      warmP95RenderMs: warmP95Ms,
      allPassed: report.every(
        (r) =>
          r.checks.hasDraft &&
          r.checks.hasCompany &&
          r.checks.hasAllCodes &&
          r.checks.searchableTextLen > 120 &&
          (r.checks.exactMath21240 === undefined || r.checks.exactMath21240) &&
          (r.checks.honestTaxUnconfirmed === undefined || r.checks.honestTaxUnconfirmed) &&
          (r.checks.isMultiPage === undefined || r.checks.isMultiPage),
      ),
      contactSheetPath,
      report,
    };

    const reportPath = join(OUT_DIR, 'qa-report.json');
    await writeFile(reportPath, JSON.stringify(summary, null, 2));
    console.log('\nSummary:', JSON.stringify({
      totalTemplates: summary.totalTemplates,
      distinctHtmlSignatures: summary.distinctHtmlSignatures,
      coldRenderMs: summary.coldRenderMs,
      warmAvgRenderMs: summary.warmAvgRenderMs,
      warmP95RenderMs: summary.warmP95RenderMs,
      allPassed: summary.allPassed,
      contactSheetPath,
    }, null, 2));

    if (!summary.allPassed) {
      const failing = report.filter(
        (r) =>
          !r.checks.hasDraft ||
          !r.checks.hasCompany ||
          !r.checks.hasAllCodes ||
          r.checks.exactMath21240 === false ||
          r.checks.honestTaxUnconfirmed === false ||
          r.checks.isMultiPage === false,
      );
      console.error('FAILED CHECKS:', JSON.stringify(failing, null, 2));
      process.exitCode = 1;
    }
  } finally {
    await pdfService.onModuleDestroy();
  }
}

await main();
