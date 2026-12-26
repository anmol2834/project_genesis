/**
 * Versioned registry of all 20 distinct backend PDF quotation templates,
 * compatibility validation, deterministic intelligent selector, and lightweight
 * static SVG thumbnail metadata (never triggers 20 live PDF renders per request).
 */
import type { QuoteDocument, QuotePartyBlock, QuoteTemplateId } from './quote-document.model.js';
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
  signals: string[];
  alternatives: QuoteTemplateId[];
  gallery: TemplateCompatibilityHint[];
}

export type TemplateSelectionDocumentInput = Pick<
  QuoteDocument,
  'includedLines' | 'excludedLines' | 'totals' | 'incoterms' | 'referenceNumber' | 'buyer'
> & {
  seller?: Partial<QuotePartyBlock> | null;
  shipTo?: Partial<QuotePartyBlock> | null;
  projectTitle?: string | null;
  terms?: Partial<QuoteDocument['terms']> | null;
  portOfLoading?: string | null;
  portOfDischarge?: string | null;
};

/**
 * Enterprise, compatibility-first autonomous template selection engine.
 *
 * Inspects the full commercial structure of the final quotation (offering mix,
 * line cardinality, billing model, tax verification & registration IDs,
 * multi-site destinations, staged dispatch / freight, cross-border / Incoterms,
 * RFQ compliance & tender scope, technical specs, volume tiers, alternatives,
 * and header formality) to deterministically pick the optimal A4 layout out of
 * 20 distinct templates with zero LLM latency and zero hardcoded business logic.
 */
export function selectQuoteTemplate(
  doc: TemplateSelectionDocumentInput,
  opts?: {
    requestedTemplateId?: string | null;
    fromRfq?: boolean;
  },
): TemplateSelectionResult {
  const lines = doc.includedLines;
  const lineCount = lines.length;
  const excludedCount = doc.excludedLines.length;
  const allLineText = lines
    .map((l) => `${l.itemTitle ?? ''} ${l.requirementText ?? ''} ${l.billingBasis ?? ''} ${l.unit ?? ''}`)
    .join(' ');
  const termsText = [
    doc.terms?.paymentTerms ?? '',
    doc.terms?.deliveryTerms ?? '',
    doc.terms?.warrantyTerms ?? '',
    doc.terms?.notes ?? '',
    doc.projectTitle ?? '',
    doc.referenceNumber ?? '',
  ].join(' ');

  // 1) Offering mix (products vs services vs hybrid supply + install)
  const serviceTitleRe =
    /\b(install(?:ation)?|commission(?:ing)?|setup|deployment|consulting|advisory|design|branding|development|audit|training|inspection|calibration|repair|service|labor|labour|manpower|engineering\s+services?)\b/i;
  const isLineService = (l: QuoteDocument['includedLines'][number]) =>
    l.itemKind === 'service_offering' ||
    (/hour|hr|day|visit|month|retainer|seat|user|tm/i.test(l.billingBasis ?? '') && !l.itemCode) ||
    (l.itemKind !== 'product_variant' && serviceTitleRe.test(`${l.itemTitle} ${l.requirementText}`));

  const serviceLines = lines.filter(isLineService);
  const productLines = lines.filter((l) => !isLineService(l));
  const hasServices = serviceLines.length > 0;
  const hasProducts = productLines.length > 0;
  const hasInstallOrCommissioning =
    hasProducts &&
    (hasServices ||
      lines.some((l) => /\b(install(?:ation)?|commission(?:ing)?|site\s+work|erection|mounting|cabling|labor|labour)\b/i.test(`${l.itemTitle} ${l.requirementText}`)) ||
      /\b(supply\s*(?:&|and)\s*install|installation\s+included|commissioning\s+included)\b/i.test(termsText));

  // 2) Multi-site / Multi-location
  const uniqueSites = new Set(
    lines
      .flatMap((l) => [
        l.siteName?.trim() || null,
        l.location && l.location.trim().toLowerCase() !== 'default' ? l.location.trim() : null,
      ])
      .filter((x): x is string => Boolean(x)),
  );
  const isMultiSite = uniqueSites.size > 1;

  const normTokens = (s: string | null | undefined) => (s ?? '').replace(/[_-]+/g, ' ');

  // 3) Specialized commercial models
  const hasRental =
    lines.some((l) =>
      Boolean(
        l.rentalStartDate ||
          l.rentalEndDate ||
          l.securityDeposit ||
          /\b(rent|rental|hire|lease|leasing)\b/i.test(`${normTokens(l.billingBasis)} ${normTokens(l.itemTitle)} ${normTokens(l.requirementText)}`),
      ),
    ) || Boolean(doc.totals.refundableDepositTotal && Number(doc.totals.refundableDepositTotal) > 0);

  // Only classify as SaaS/Recurring when billing cadence (monthly/annual/seat/user) appears in billingBasis or unit,
  // OR explicit subscription/retainer/license wording appears in title — NEVER trigger on hardware titles like "(Warranty: 1 Year)"!
  const hasRecurring = lines.some((l) => {
    const basisAndUnit = `${normTokens(l.billingBasis)} ${normTokens(l.unit)}`;
    const titleWithoutWarranty = normTokens(l.itemTitle).replace(/\b\d+\s*(?:year|yr|month|mo)s?\s*warrant(?:y|ies)\b|\bwarrant(?:y|ies)\s*[:=-]?\s*\d+\s*(?:year|yr|month|mo)s?\b/gi, '');
    return (
      /\b(month|monthly|quarter|quarterly|annual|annually|yearly|per\s+year|per\s+month|per\s+seat|per\s+user|subscri(?:ption|be)|retainer|saas|license|licence)\b/i.test(
        basisAndUnit,
      ) ||
      /\b(monthly\s+plan|annual\s+plan|subscri(?:ption|be)|retainer|saas\s+plan|per\s+seat|per\s+user|software\s+licen[cs]e)\b/i.test(
        titleWithoutWarranty,
      )
    );
  });

  const hasAmc =
    lines.some((l) =>
      /\b(amc|annual\s+maintenance|preventive\s+maintenance|support\s+coverage|maintenance\s+contract|sla\s+support|camc)\b/i.test(
        `${normTokens(l.itemTitle)} ${normTokens(l.requirementText)} ${normTokens(l.billingBasis)}`,
      ),
    ) || /\b(annual\s+maintenance|amc|preventive\s+maintenance|sla\s+coverage)\b/i.test(termsText);

  const hasHourlyOrDaily = lines.some((l) =>
    /\b(hour|hourly|hrs?|per\s+hour|day|daily|man\s+day|per\s+day|t\s*&\s*m|time\s+and\s+materials?)\b/i.test(
      `${normTokens(l.billingBasis)} ${normTokens(l.unit)}`,
    ),
  );

  const milestonePctHits = (doc.terms?.paymentTerms ?? '').match(/\b\d{1,3}\s*%/g) ?? [];
  const hasMilestones =
    lines.some((l) => Boolean(l.phaseName || l.milestonePct)) ||
    milestonePctHits.length >= 2 ||
    /\b(phase\s*[1-9]|milestone\s*[1-9]|staged\s+payment|tranche)\b/i.test(termsText);

  const hasAlternatives = lines.some((l) => Boolean(l.optionGroup || l.isAlternativeExcludedFromTotal));
  const hasTiers = lines.some((l) => Boolean(l.tierBreaks && l.tierBreaks.length > 0));

  const hasSeparateShipTo = Boolean(
    doc.shipTo?.address?.trim() &&
      doc.shipTo.address.trim().toLowerCase() !== (doc.buyer.address ?? '').trim().toLowerCase(),
  );
  const hasDispatchPlan =
    lines.some((l) => Boolean(l.dispatchLot || l.dispatchDate)) ||
    /\b(dispatch\s+(?:plan|schedule|lot)|staged\s+(?:delivery|fulfillment|shipment)|lot\s*[1-9]|batch\s+delivery|partial\s+shipments?)\b/i.test(
      termsText,
    ) ||
    (hasSeparateShipTo && doc.totals.freightMode === 'chargeable');

  // 4) Cross-border / International
  const sellerCountry = doc.seller?.country?.trim().toLowerCase() || '';
  const buyerCountry = doc.buyer.country?.trim().toLowerCase() || '';
  const foreignBuyer = Boolean(
    buyerCountry && ((sellerCountry && buyerCountry !== sellerCountry) || (!sellerCountry && !/india/i.test(buyerCountry))),
  );
  const hasIncotermText = /\b(fob|cif|cfr|exw|ddp|dap|fca|cpt|cip|incoterms?|export\s+packing|port\s+of\s+loading|bill\s+of\s+lading)\b/i.test(
    `${doc.incoterms ?? ''} ${termsText}`,
  );
  const isInternational = Boolean(
    doc.incoterms ||
      doc.portOfLoading ||
      doc.portOfDischarge ||
      hasIncotermText ||
      (foreignBuyer && doc.totals.currency && doc.totals.currency.toUpperCase() !== 'INR'),
  );

  // 5) RFQ Compliance & Large Tender Dossier
  const isTender =
    lineCount >= 25 ||
    (Boolean(opts?.fromRfq) && lineCount >= 18) ||
    /\b(tender|rfp|nit\b|bid\s+(?:no|number|dossier|submission)|boq\s+bid)\b/i.test(termsText);
  const hasCompliance = Boolean(
    (opts?.fromRfq && (lineCount >= 4 || excludedCount > 0)) ||
      lines.some((l) => Boolean(l.buyerRef || l.complianceStatus)),
  );

  // 6) Tax-detailed B2B commercial offer
  const hasTaxComponents = Boolean(doc.totals.taxBreakdown && doc.totals.taxBreakdown.length > 0);
  const hasHsnSac = lines.some((l) => Boolean(l.hsnSacCode));
  const hasBothTaxIds = Boolean(doc.buyer.taxId?.trim() && doc.seller?.taxId?.trim());
  const hasConfirmedTaxAmount = Boolean(doc.totals.taxConfirmed && doc.totals.taxAmount && Number(doc.totals.taxAmount) > 0);
  const isTaxDetailedB2B =
    !isInternational &&
    doc.totals.taxConfirmed &&
    (hasHsnSac || hasTaxComponents || hasBothTaxIds || (Boolean(doc.buyer.taxId?.trim()) && hasConfirmedTaxAmount));

  // 7) Technical specs & Creative/Studio proposals
  const hasExplicitSpecs = lines.some((l) => Boolean(l.requestedSpec || l.offeredSpec));
  const techSpecSignals = (
    allLineText.match(/\b(\d+\s*(?:w|kw|v|vac|hz|rpm|db|mm|cm|m3\/h|cfm|psi|bar|ip\d{2}|ss\s*304|ss\s*316|kva|amp|mah))\b/gi) ?? []
  ).length;
  const hasRichTechnicalSpecs = hasExplicitSpecs || (hasProducts && lineCount >= 3 && techSpecSignals >= 4);

  const isCreativeStudio =
    hasServices &&
    !hasProducts &&
    !hasAmc &&
    !hasRecurring &&
    !hasHourlyOrDaily &&
    lineCount <= 16 &&
    /\b(brand(?:ing)?|creative|design|ui\/?ux|website|campaign|video|shoot|identity|copywriting|studio|interior|architectural|custom\s+build)\b/i.test(
      `${allLineText} ${termsText}`,
    );

  // 8) Formality signal (executive formal letter vs crisp visual product spotlight)
  const hasFormalHeaderContext = Boolean(
    doc.projectTitle?.trim() ||
      doc.referenceNumber?.trim() ||
      doc.buyer.contactName?.trim() ||
      doc.buyer.address?.trim() ||
      (doc.terms?.paymentTerms?.trim() && doc.terms?.validityDays),
  );
  const hasBulkWholesale = lineCount >= 10 && !isTender;

  const detectedSignals: string[] = [];
  if (isTender) detectedSignals.push(`large bid/tender (${lineCount} lines)`);
  if (hasCompliance) detectedSignals.push('RFQ compliance traceability');
  if (isInternational) detectedSignals.push('cross-border / international terms');
  if (isMultiSite) detectedSignals.push(`${uniqueSites.size} delivery sites`);
  if (hasRental) detectedSignals.push('equipment rental schedule');
  if (hasRecurring) detectedSignals.push('recurring / subscription billing');
  if (hasAmc) detectedSignals.push('AMC / maintenance coverage');
  if (hasInstallOrCommissioning) detectedSignals.push('combined product supply & installation');
  if (hasHourlyOrDaily && hasServices) detectedSignals.push('time & materials rate ledger');
  if (hasMilestones) detectedSignals.push('phased milestones');
  if (hasAlternatives) detectedSignals.push('mutually exclusive option comparison');
  if (hasTiers) detectedSignals.push('quantity tier breaks');
  if (hasDispatchPlan) detectedSignals.push('staged dispatch / shipping destination');
  if (isTaxDetailedB2B) detectedSignals.push('verified B2B tax breakdown');
  if (hasRichTechnicalSpecs) detectedSignals.push('technical specifications');
  if (isCreativeStudio) detectedSignals.push('custom creative/studio deliverables');
  if (hasBulkWholesale) detectedSignals.push(`high-SKU catalog (${lineCount} lines)`);

  const scored: TemplateCompatibilityHint[] = QUOTE_TEMPLATE_REGISTRY.map((tpl) => {
    let compatible = true;
    let incompatibilityReason: string | null = null;
    let score = 10;

    // Hard structural compatibility gates
    if (lineCount > tpl.maxRecommendedLines) {
      compatible = false;
      incompatibilityReason = `Designed for up to ${tpl.maxRecommendedLines} line(s); this quote has ${lineCount}.`;
    }
    if (hasServices && !hasProducts && !tpl.supportsServices) {
      compatible = false;
      incompatibilityReason = 'Tailored for physical product supply rather than service engagements.';
    }

    // Strict guardrails preventing specialized layouts from winning on ordinary quotes
    if (tpl.id === '13-comparison-brief' && !hasAlternatives) score -= 50;
    if (tpl.id === '15-rental-schedule' && !hasRental) score -= 50;
    if (tpl.id === '07-recurring-plans' && !hasRecurring) score -= 50;
    if (tpl.id === '08-maintenance-coverage' && !hasAmc) score -= 45;
    if (tpl.id === '12-quantity-tiers' && !hasTiers) score -= 45;
    if (tpl.id === '18-international-offer' && !isInternational) score -= 45;
    if (tpl.id === '11-multiple-sites' && !isMultiSite) score -= 45;
    if (tpl.id === '16-dispatch-plan' && !hasDispatchPlan) score -= 35;
    if (isInternational && !tpl.supportsInternational) score -= 45;
    if (isMultiSite && !tpl.supportsMultiSite && lineCount > 8) score -= 18;

    // Weighted multi-signal scoring across all 20 distinct layouts
    if (tpl.id === '15-rental-schedule' && hasRental) score += 62;
    if (tpl.id === '13-comparison-brief' && hasAlternatives) score += 60;
    if (tpl.id === '12-quantity-tiers' && hasTiers) score += 58;
    if (tpl.id === '18-international-offer' && isInternational) score += 58;
    if (tpl.id === '11-multiple-sites' && isMultiSite) score += 56;
    if (tpl.id === '20-tender-dossier' && isTender) score += 55;
    if (tpl.id === '10-rfq-compliance' && hasCompliance) score += isTender ? 44 : 52;
    if (tpl.id === '07-recurring-plans' && hasRecurring && !hasAmc) score += 54;
    if (tpl.id === '08-maintenance-coverage' && hasAmc) score += 58;
    if (tpl.id === '09-supply-install' && hasInstallOrCommissioning) score += 52;
    if (tpl.id === '14-time-materials' && hasHourlyOrDaily && hasServices) score += 50;
    if (tpl.id === '06-milestone-proposal' && hasMilestones) score += hasServices ? 48 : 42;
    if (tpl.id === '16-dispatch-plan' && hasDispatchPlan) score += 48;
    if (tpl.id === '17-tax-breakdown' && isTaxDetailedB2B) {
      score += hasHsnSac || hasBothTaxIds ? 47 : 40;
    } else if (tpl.id === '17-tax-breakdown' && doc.totals.taxConfirmed && !isInternational) {
      score += 22;
    }
    if (tpl.id === '02-precision-ledger' && hasBulkWholesale) score += 46;
    if (tpl.id === '04-technical-schedule' && hasRichTechnicalSpecs) score += hasExplicitSpecs ? 45 : 34;
    if (tpl.id === '19-studio-proposal' && isCreativeStudio) score += 46;
    if (tpl.id === '05-service-scope' && hasServices && !hasProducts) score += 40;

    // Default clean layouts for standard 1-9 line commercial quotes
    if (tpl.id === '03-product-spotlight' && hasProducts && !hasServices && lineCount >= 1 && lineCount <= 3) {
      score += hasFormalHeaderContext ? 28 : 36;
    }
    if (tpl.id === '01-executive-letter' && lineCount >= 1 && lineCount <= 9) {
      score += hasFormalHeaderContext || lineCount >= 4 ? 34 : 26;
    }
    if (tpl.id === '01-executive-letter' && lineCount === 0) {
      score += 25;
    }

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

  const signalSummary =
    detectedSignals.length > 0
      ? detectedSignals.slice(0, 3).join(', ')
      : `${lineCount} line${lineCount === 1 ? '' : 's'}${doc.totals.taxConfirmed ? ', verified tax' : ''}`;
  const reason = requested
    ? `Selected explicitly (${chosen.name}).`
    : `Auto-selected ${chosen.name} — best fit for ${chosen.bestFit.toLowerCase()} (${signalSummary}).`;

  return {
    selectedId: chosen.id,
    version: chosen.version,
    mode: requested ? 'user_selected' : 'auto',
    reason,
    signals: detectedSignals,
    alternatives,
    gallery: scored,
  };
}

export function renderQuoteDocumentHtml(doc: QuoteDocument): {
  html: string;
  template: QuoteTemplateDefinition;
} {
  const cfg = doc.documentConfig ?? null;
  const sellerOvr = cfg?.sellerOverrides ?? null;
  const mergedSeller: QuotePartyBlock = sellerOvr
    ? {
        ...doc.seller,
        ...(sellerOvr.legalName !== undefined && sellerOvr.legalName !== null ? { legalName: sellerOvr.legalName } : {}),
        ...(sellerOvr.address !== undefined ? { address: sellerOvr.address } : {}),
        ...(sellerOvr.email !== undefined ? { email: sellerOvr.email } : {}),
        ...(sellerOvr.phone !== undefined ? { phone: sellerOvr.phone } : {}),
        ...(sellerOvr.website !== undefined ? { website: sellerOvr.website } : {}),
        ...(sellerOvr.taxId !== undefined ? { taxId: sellerOvr.taxId } : {}),
      }
    : doc.seller;

  // Always enforce clean sequential 1-based row numbering (1, 2, 3, ...) across ALL 20 templates
  // so removing/skipping an item never creates gaps like 1, 2, 4, 6, 7...
  const normalizedDoc: QuoteDocument = {
    ...doc,
    createdAt: cfg?.quoteDate?.trim() ? cfg.quoteDate.trim() : doc.createdAt,
    documentTitle: cfg?.documentTitle?.trim() ? cfg.documentTitle.trim() : doc.documentTitle,
    referenceNumber: cfg?.referenceCode !== undefined ? cfg.referenceCode : doc.referenceNumber,
    seller: mergedSeller,
    includedLines: doc.includedLines.map((l, idx) => ({
      ...l,
      ordinal: idx + 1,
    })),
    excludedLines: [],
  };

  const template = getQuoteTemplate(normalizedDoc.templateId);
  let html = template.render(normalizedDoc);
  if (normalizedDoc.isPreview || normalizedDoc.lifecycleState === 'preview') {
    html = html
      .replace(/<div class="draft-watermark">[\s\S]*?<\/div>/gi, '')
      .replace(/\.draft-watermark\s*\{[^}]*\}/gi, '');
  } else if (isIssuedCommercialDocument(normalizedDoc)) {
    // Confirmed commercial quotation (not pending approval / not rejected): remove diagonal watermark cleanly
    html = html
      .replace(/<div class="draft-watermark">[\s\S]*?<\/div>/gi, '')
      .replace(/\.draft-watermark\s*\{[^}]*\}/gi, '');
  } else {
    // Pending approval or rejected quotations carry an explicit status watermark
    const watermarkText = normalizedDoc.approvalStatus === 'rejected' ? 'REJECTED' : 'PENDING APPROVAL';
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
