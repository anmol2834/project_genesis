/**
 * Versioned registry of all 20 distinct backend PDF quotation templates,
 * compatibility validation, deterministic intelligent selector, and lightweight
 * static SVG thumbnail metadata (never triggers 20 live PDF renders per request).
 */
import type { QuoteDocument, QuoteTemplateId } from './quote-document.model.js';
import { isIssuedCommercialDocument } from './template-primitives.js';
import {
  render01ExecutiveLetter,
  render02PrecisionLedger,
  render03ProductSpotlight,
  render04TechnicalSchedule,
  render05ServiceScope,
} from './layouts/templates-01-05.js';
import {
  render06MilestoneProposal,
  render07RecurringPlans,
  render08MaintenanceCoverage,
  render09SupplyInstall,
  render10RfqCompliance,
} from './layouts/templates-06-10.js';
import {
  render11MultipleSites,
  render12QuantityTiers,
  render13ComparisonBrief,
  render14TimeMaterials,
  render15RentalSchedule,
} from './layouts/templates-11-15.js';
import {
  render16DispatchPlan,
  render17TaxBreakdown,
  render18InternationalOffer,
  render19StudioProposal,
  render20TenderDossier,
} from './layouts/templates-16-20.js';

export interface QuoteTemplateDefinition {
  id: QuoteTemplateId;
  number: number;
  name: string;
  version: string;
  bestFit: string;
  composition: string;
  orientation: 'portrait' | 'landscape';
  paperSize: 'A4';
  maxRecommendedLines: number;
  supportsMultiSite: boolean;
  supportsServices: boolean;
  supportsCompliance: boolean;
  supportsTaxDetail: boolean;
  supportsInternational: boolean;
  accentHex: string;
  render: (doc: QuoteDocument) => string;
}

export const QUOTE_TEMPLATE_REGISTRY: readonly QuoteTemplateDefinition[] = [
  {
    id: '01-executive-letter',
    number: 1,
    name: 'Executive Letter',
    version: '1.0.0',
    bestFit: 'Short formal quotes',
    composition: 'Editorial letterhead, salutation, compact pricing inset, lower signature and closing',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 12,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#1e293b',
    render: render01ExecutiveLetter,
  },
  {
    id: '02-precision-ledger',
    number: 2,
    name: 'Precision Ledger',
    version: '1.0.0',
    bestFit: 'Wholesale / many SKUs',
    composition: 'Landscape dense ruled ledger, narrow metadata strip, running subtotals and final reconciliation',
    orientation: 'landscape',
    paperSize: 'A4',
    maxRecommendedLines: 1500,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: true,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#0f172a',
    render: render02PrecisionLedger,
  },
  {
    id: '03-product-spotlight',
    number: 3,
    name: 'Product Spotlight',
    version: '1.0.0',
    bestFit: 'One to three premium items',
    composition: 'Split dark hero header, large model identity showcase cards, stacked specification panels and price band',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 5,
    supportsMultiSite: false,
    supportsServices: false,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#312e81',
    render: render03ProductSpotlight,
  },
  {
    id: '04-technical-schedule',
    number: 4,
    name: 'Technical Schedule',
    version: '1.0.0',
    bestFit: 'Equipment and engineering',
    composition: 'Numbered sections, side-by-side requested vs offered specifications, separate commercial schedule',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 100,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: true,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#0369a1',
    render: render04TechnicalSchedule,
  },
  {
    id: '05-service-scope',
    number: 5,
    name: 'Service Scope',
    version: '1.0.0',
    bestFit: 'Professional services',
    composition: 'Wide scope narrative, included/excluded columns, deliverables checklist and bottom fee panel',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 40,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#0f766e',
    render: render05ServiceScope,
  },
  {
    id: '06-milestone-proposal',
    number: 6,
    name: 'Milestone Proposal',
    version: '1.0.0',
    bestFit: 'Projects and implementation',
    composition: 'Vertical phase timeline, achievement criteria, payment schedule and milestone summary',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 30,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#4f46e5',
    render: render06MilestoneProposal,
  },
  {
    id: '07-recurring-plans',
    number: 7,
    name: 'Recurring Plans',
    version: '1.0.0',
    bestFit: 'SaaS and subscriptions',
    composition: 'Plan columns, setup fees separated from recurring charges, billing cadence and renewal strip',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 30,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#2563eb',
    render: render07RecurringPlans,
  },
  {
    id: '08-maintenance-coverage',
    number: 8,
    name: 'Maintenance Coverage',
    version: '1.0.0',
    bestFit: 'AMC and support',
    composition: 'Asset roster, coverage matrix, service windows and separate exclusions panel',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 80,
    supportsMultiSite: true,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#047857',
    render: render08MaintenanceCoverage,
  },
  {
    id: '09-supply-install',
    number: 9,
    name: 'Supply & Install',
    version: '1.0.0',
    bestFit: 'Product and labor bundles',
    composition: 'Two independent material and labor schedules, handover conditions and unified totals bridge',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 120,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#1e293b',
    render: render09SupplyInstall,
  },
  {
    id: '10-rfq-compliance',
    number: 10,
    name: 'RFQ Compliance',
    version: '1.0.0',
    bestFit: 'Buyer-prescribed line order',
    composition: 'Buyer references in a dedicated column, compliance/deviation cells, clause crosswalk and priced annexure',
    orientation: 'landscape',
    paperSize: 'A4',
    maxRecommendedLines: 1500,
    supportsMultiSite: true,
    supportsServices: true,
    supportsCompliance: true,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#334155',
    render: render10RfqCompliance,
  },
  {
    id: '11-multiple-sites',
    number: 11,
    name: 'Multiple Sites',
    version: '1.0.0',
    bestFit: 'Site-wise supply or service',
    composition: 'Destination divider bands, address blocks, site subtotals and consolidated recap',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 300,
    supportsMultiSite: true,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#1d4ed8',
    render: render11MultipleSites,
  },
  {
    id: '12-quantity-tiers',
    number: 12,
    name: 'Quantity Tiers',
    version: '1.0.0',
    bestFit: 'Alternative volume breaks',
    composition: 'Tier ladder, highlighted selected quantity and separate alternatives table excluded from committed totals',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 30,
    supportsMultiSite: false,
    supportsServices: false,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#4338ca',
    render: render12QuantityTiers,
  },
  {
    id: '13-comparison-brief',
    number: 13,
    name: 'Comparison Brief',
    version: '1.0.0',
    bestFit: 'Mutually exclusive options',
    composition: 'Side-by-side alternative columns, aligned features and nominated selection summary, no sum across alternatives',
    orientation: 'landscape',
    paperSize: 'A4',
    maxRecommendedLines: 4,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: false,
    supportsInternational: true,
    accentHex: '#0f172a',
    render: render13ComparisonBrief,
  },
  {
    id: '14-time-materials',
    number: 14,
    name: 'Time & Materials',
    version: '1.0.0',
    bestFit: 'Hourly work and expenses',
    composition: 'Resource/time ledger with rate and duration, separate expenses, estimate or authorized ceiling panel',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 60,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#b45309',
    render: render14TimeMaterials,
  },
  {
    id: '15-rental-schedule',
    number: 15,
    name: 'Rental Schedule',
    version: '1.0.0',
    bestFit: 'Equipment hire',
    composition: 'Date-centered header, duration calendar bands, rent schedule and separately labeled refundable deposits',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 60,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#0e7490',
    render: render15RentalSchedule,
  },
  {
    id: '16-dispatch-plan',
    number: 16,
    name: 'Dispatch Plan',
    version: '1.0.0',
    bestFit: 'Staged fulfillment',
    composition: 'Shipment-lot rows, destination and freight breakdown, tentative vs confirmed dates and delivery summary',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 150,
    supportsMultiSite: true,
    supportsServices: false,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#1e40af',
    render: render16DispatchPlan,
  },
  {
    id: '17-tax-breakdown',
    number: 17,
    name: 'Tax Breakdown',
    version: '1.0.0',
    bestFit: 'Tax-detailed B2B offers',
    composition: 'Paired registration panels, tax classification and verified component columns, rate-wise summary and amount block',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 120,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: false,
    accentHex: '#0f172a',
    render: render17TaxBreakdown,
  },
  {
    id: '18-international-offer',
    number: 18,
    name: 'International Offer',
    version: '1.0.0',
    bestFit: 'Cross-border quotes',
    composition: 'Seller and consignee grid, currency emphasis, shipping terms and packaging schedule, separate landed-cost assumptions',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 120,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: false,
    supportsInternational: true,
    accentHex: '#0c4a6e',
    render: render18InternationalOffer,
  },
  {
    id: '19-studio-proposal',
    number: 19,
    name: 'Studio Proposal',
    version: '1.0.0',
    bestFit: 'Creative or custom work',
    composition: 'Asymmetric title, spacious deliverable sections, revision allowances and a right-aligned investment summary',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 20,
    supportsMultiSite: false,
    supportsServices: true,
    supportsCompliance: false,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#18181b',
    render: render19StudioProposal,
  },
  {
    id: '20-tender-dossier',
    number: 20,
    name: 'Tender Dossier',
    version: '1.0.0',
    bestFit: 'Large multi-section bids',
    composition: 'Cover, reference index, lot summaries, consecutively numbered appendices and acceptance page',
    orientation: 'portrait',
    paperSize: 'A4',
    maxRecommendedLines: 1500,
    supportsMultiSite: true,
    supportsServices: true,
    supportsCompliance: true,
    supportsTaxDetail: true,
    supportsInternational: true,
    accentHex: '#0f172a',
    render: render20TenderDossier,
  },
] as const;

export const QUOTE_TEMPLATE_MAP = new Map<QuoteTemplateId, QuoteTemplateDefinition>(
  QUOTE_TEMPLATE_REGISTRY.map((t) => [t.id, t]),
);

export function getQuoteTemplate(id: string | null | undefined): QuoteTemplateDefinition {
  if (id && QUOTE_TEMPLATE_MAP.has(id as QuoteTemplateId)) {
    return QUOTE_TEMPLATE_MAP.get(id as QuoteTemplateId)!;
  }
  return QUOTE_TEMPLATE_REGISTRY[0];
}

export interface TemplateCompatibilityHint {
  id: QuoteTemplateId;
  number: number;
  name: string;
  version: string;
  bestFit: string;
  composition: string;
  orientation: 'portrait' | 'landscape';
  accentHex: string;
  compatible: boolean;
  incompatibilityReason: string | null;
  score: number;
}

export interface TemplateSelectionResult {
  selectedId: QuoteTemplateId;
  version: string;
  mode: 'auto' | 'user_selected';
  reason: string;
  alternatives: QuoteTemplateId[];
  gallery: TemplateCompatibilityHint[];
}

/**
 * Deterministic, compatibility-first template selection engine (Section 8).
 * Zero LLM calls required for normal quotation formatting.
 */
export function selectQuoteTemplate(
  doc: Pick<QuoteDocument, 'includedLines' | 'excludedLines' | 'totals' | 'incoterms' | 'referenceNumber' | 'buyer'>,
  opts?: {
    requestedTemplateId?: string | null;
    fromRfq?: boolean;
  },
): TemplateSelectionResult {
  const lines = doc.includedLines;
  const lineCount = lines.length;
  const uniqueSites = new Set(lines.map((l) => l.siteName?.trim()).filter(Boolean));
  const hasServices = lines.some((l) => l.itemKind === 'service_offering');
  const hasProducts = lines.some((l) => l.itemKind !== 'service_offering');
  const hasHourly = lines.some((l) => /hour|hr|day|tm/i.test(l.billingBasis ?? ''));
  const hasRecurring = lines.some((l) => /month|annual|year|subscri|retainer|seat/i.test(l.billingBasis ?? ''));
  const hasRental = lines.some((l) => Boolean(l.rentalStartDate || l.securityDeposit || /rent|hire/i.test(l.billingBasis ?? '')));
  const hasAmc = lines.some((l) => /amc|maintenance|support\s+coverage/i.test(`${l.itemTitle} ${l.billingBasis ?? ''}`));
  const hasMilestones = lines.some((l) => Boolean(l.phaseName || l.milestonePct));
  const hasTiers = lines.some((l) => Boolean(l.tierBreaks && l.tierBreaks.length > 0));
  const hasDispatchLots = lines.some((l) => Boolean(l.dispatchLot || l.dispatchDate));
  const hasCompliance = Boolean(opts?.fromRfq || lines.some((l) => Boolean(l.buyerRef || l.complianceStatus)));
  const hasSpecs = lines.some((l) => Boolean(l.requestedSpec || l.offeredSpec));
  const isInternational = Boolean(
    doc.incoterms || (doc.totals.currency && doc.totals.currency !== 'INR' && doc.buyer.country && !/india/i.test(doc.buyer.country)),
  );
  const hasDetailedTax = Boolean(doc.totals.taxConfirmed && lines.some((l) => Boolean(l.hsnSacCode)));

  const scored: TemplateCompatibilityHint[] = QUOTE_TEMPLATE_REGISTRY.map((tpl) => {
    let compatible = true;
    let incompatibilityReason: string | null = null;
    let score = 10;

    if (lineCount > tpl.maxRecommendedLines) {
      compatible = false;
      incompatibilityReason = `Designed for up to ${tpl.maxRecommendedLines} line(s); this quote has ${lineCount}.`;
    }
    if (uniqueSites.size > 1 && !tpl.supportsMultiSite && lineCount > 10) {
      score -= 10;
    }
    if (hasServices && !hasProducts && !tpl.supportsServices) {
      compatible = false;
      incompatibilityReason = 'Tailored for physical product supply rather than service engagements.';
    }

    // Domain-aware deterministic scoring
    if (tpl.id === '10-rfq-compliance' && hasCompliance) score += 45;
    if (tpl.id === '20-tender-dossier' && lineCount >= 25) score += 38;
    if (tpl.id === '02-precision-ledger' && lineCount >= 12) score += 42;
    if (tpl.id === '11-multiple-sites' && uniqueSites.size > 1) score += 48;
    if (tpl.id === '09-supply-install' && hasProducts && hasServices) score += 46;
    if (tpl.id === '18-international-offer' && isInternational) score += 46;
    if (tpl.id === '17-tax-breakdown' && (hasDetailedTax || doc.totals.taxConfirmed)) score += hasDetailedTax ? 40 : 22;
    if (tpl.id === '15-rental-schedule' && hasRental) score += 50;
    if (tpl.id === '14-time-materials' && hasHourly && hasServices) score += 44;
    if (tpl.id === '07-recurring-plans' && hasRecurring) score += 46;
    if (tpl.id === '08-maintenance-coverage' && hasAmc) score += 46;
    if (tpl.id === '06-milestone-proposal' && hasMilestones) score += 44;
    if (tpl.id === '12-quantity-tiers' && hasTiers) score += 45;
    if (tpl.id === '16-dispatch-plan' && hasDispatchLots) score += 42;
    if (tpl.id === '04-technical-schedule' && hasSpecs) score += 36;
    if (tpl.id === '05-service-scope' && hasServices && !hasProducts) score += 38;
    if (tpl.id === '03-product-spotlight' && hasProducts && !hasServices && lineCount >= 1 && lineCount <= 3) score += 30;
    if (tpl.id === '01-executive-letter' && lineCount <= 8) score += 26;
    if (tpl.id === '19-studio-proposal' && hasServices && lineCount <= 10) score += 20;

    return {
      id: tpl.id,
      number: tpl.number,
      name: tpl.name,
      version: tpl.version,
      bestFit: tpl.bestFit,
      composition: tpl.composition,
      orientation: tpl.orientation,
      accentHex: tpl.accentHex,
      compatible,
      incompatibilityReason,
      score: compatible ? score : -100,
    };
  });

  const ranked = [...scored].sort((a, b) => b.score - a.score || a.number - b.number);
  const requested = opts?.requestedTemplateId
    ? ranked.find((r) => r.id === opts.requestedTemplateId && r.compatible)
    : null;

  const chosen = requested ?? ranked.find((r) => r.compatible) ?? ranked[0];
  const alternatives = ranked
    .filter((r) => r.compatible && r.id !== chosen.id)
    .slice(0, 2)
    .map((r) => r.id);

  const reason = requested
    ? `Selected explicitly by reviewer (${chosen.name}).`
    : `Recommended ${chosen.name} — best fit for ${chosen.bestFit.toLowerCase()} (${lineCount} line${lineCount === 1 ? '' : 's'}${doc.totals.taxConfirmed ? ', verified tax' : ''}).`;

  return {
    selectedId: chosen.id,
    version: chosen.version,
    mode: requested ? 'user_selected' : 'auto',
    reason,
    alternatives,
    gallery: scored,
  };
}

export function renderQuoteDocumentHtml(doc: QuoteDocument): {
  html: string;
  template: QuoteTemplateDefinition;
} {
  const template = getQuoteTemplate(doc.templateId);
  let html = template.render(doc);
  if (doc.isPreview || doc.lifecycleState === 'preview') {
    html = html.replace(/<div class="draft-watermark">[\s\S]*?<\/div>/gi, '<div class="draft-watermark">PREVIEW</div>');
  } else if (isIssuedCommercialDocument(doc)) {
    // Explicitly issued quotation (approved / not required): remove diagonal watermark cleanly
    html = html
      .replace(/<div class="draft-watermark">[\s\S]*?<\/div>/gi, '')
      .replace(/\.draft-watermark\s*\{[^}]*\}/gi, '');
  } else {
    // All unissued drafts (including pending approval & approved-not-yet-issued) keep a clear DRAFT watermark on every page!
    const watermarkText =
      doc.approvalStatus === 'pending_approval' || doc.lifecycleState === 'pending_approval'
        ? 'DRAFT · PENDING APPROVAL'
        : 'DRAFT';
    html = html.replace(
      /<div class="draft-watermark">[\s\S]*?<\/div>/gi,
      `<div class="draft-watermark">${watermarkText}</div>`,
    );
  }
  return {
    html,
    template,
  };
}
