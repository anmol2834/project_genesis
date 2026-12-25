/**
 * Canonical knowledge fields, per category and (for the catalogue) per business
 * type. Keys match the client vocabulary (client/lib/knowledge/field-schema.ts)
 * so a mapping chosen in the UI is the mapping the server validates. The server
 * adds what only it enforces: value types, critical flags and required groups.
 */
import type { BusinessType } from '../../../infrastructure/database/schema/core.schema.js';
import type { KnowledgeCategorySlug } from './categories.js';
import { devanagariToLatin } from './transliterate.js';

export const FIELD_SCHEMA_VERSION = 5;
export const SEMANTIC_DICTIONARY_VERSION = 5;

export type FieldPolicyGroup =
  | 'identity'
  | 'commercial'
  | 'spec'
  | 'descriptive'
  | 'sensitive'
  | 'custom';

export type InventoryClassification =
  | 'finished_goods'
  | 'spare_parts'
  | 'raw_material'
  | 'consumable'
  | 'service_contract'
  | 'non_sellable';

export type FieldType =
  | 'identifier' // exact string, leading zeros kept, never numeric
  | 'text'
  | 'longtext'
  | 'money' // exact decimal + currency + basis
  | 'currency'
  | 'percent'
  | 'quantity' // decimal + unit
  | 'integer'
  | 'duration' // minutes, with min / typical / up_to qualifier
  | 'date'
  | 'basis' // hourly | per_visit | fixed_project | per_unit ...
  | 'list'
  | 'boolean'
  | 'item_type';

export interface TargetField {
  key: string;
  label: string;
  group: string;
  type: FieldType;
  synonyms: readonly string[];
  /** Synonyms that match but must be confirmed (e.g. bare "Rate"). */
  ambiguous?: readonly string[];
  /**
   * Financial or hard technical values: a fuzzy or model suggestion can never
   * publish them; an exact alias, an approved template or a reviewer must.
   */
  critical?: boolean;
}

export type CatalogKind = 'product' | 'service';

const f = (
  key: string,
  label: string,
  group: string,
  type: FieldType,
  synonyms: string[],
  extra: { ambiguous?: string[]; critical?: boolean } = {},
): TargetField => ({ key, label, group, type, synonyms, ...extra });

const CURRENCY = f('price.currency', 'Currency', 'Pricing', 'currency', ['currency', 'curr', 'ccy']);
/**
 * Tax rates and rules belong to the Tax & GST module. A rate column in an
 * upload is never published as a fact: the mapper ignores it with this reason.
 */
export const TAX_RATE_HEADERS = ['gst', 'gst %', 'gst pct', 'gst rate', 'tax', 'tax %', 'tax rate', 'vat', 'igst', 'cgst', 'sgst'];
export const TAX_RATE_IGNORE_REASON = 'Tax rates are managed in Tax & GST, not uploaded as knowledge';

const PRODUCT_FIELDS: readonly TargetField[] = [
  f('product.sku', 'SKU / Item code', 'Identity', 'identifier', ['sku', 'sku code', 'item code', 'item id', 'item_code', 'part no', 'part number', 'part_no', 'code', 'product code', 'product_code', 'model', 'model no', 'model number', 'model code', 'item no', 'article code', 'material code', 'product ref', 'catalog no', 'catalogue no', 'kod'], { ambiguous: ['model'] }),
  f('product.name', 'Product name', 'Identity', 'text', ['product name', 'product_name', 'item name', 'item_name', 'name', 'product', 'item', 'title', 'particulars', 'description of goods', 'naam', 'saman', 'saman ka naam', 'maal ka naam', 'vastu', 'utpad', 'product ka naam']),
  f('product.family', 'Product family / series', 'Identity', 'text', ['family', 'series', 'product family', 'product line', 'range']),
  f('product.variant', 'Variant / Size / Grade', 'Identity', 'text', ['variant', 'size', 'grade', 'colour', 'color', 'material', 'variant name', 'rang', 'naap', 'saiz', 'shade', 'finish']),
  f('product.category', 'Product category', 'Identity', 'text', ['category', 'product category', 'product type', 'product_type', 'item type', 'sub category', 'subcategory', 'segment', 'department', 'group', 'shreni', 'varg']),
  f('product.aliases', 'Aliases / other names', 'Identity', 'list', ['aliases', 'alias', 'also known as', 'aka', 'other names', 'keywords']),
  f('product.unit', 'Unit of measure', 'Pricing', 'text', ['unit', 'uom', 'unit of measure', 'ikai', 'unit type']),
  f('product.pack_size', 'Pack size', 'Pricing', 'quantity', ['pack', 'pack size', 'pack_size', 'pack qty', 'carton qty']),
  f('price.dealer_net', 'Net / dealer price (quote base)', 'Pricing', 'money', ['unit price', 'unit_price', 'unit_price_inr', 'net price', 'net_price', 'dealer price', 'dealer_price', 'dealer net', 'wholesale rate', 'wholesale price', 'distributor price', 'distributor rate', 'price', 'rate', 'selling price', 'sale price', 'daam', 'dam', 'keemat', 'kimat', 'mulya', 'bhav'], { ambiguous: ['price', 'rate', 'amount', 'value', 'cost', 'daam', 'dam', 'keemat', 'kimat', 'mulya', 'bhav'], critical: true }),
  f('price.list_mrp', 'List price / MRP', 'Pricing', 'money', ['mrp', 'mrp inr', 'mrp rs', 'maximum retail price', 'list price', 'list_price', 'list rate', 'retail price', 'msrp', 'catalogue price', 'catalog price'], { critical: true }),
  CURRENCY,
  f('price.tier_discount_pct', 'Tier / volume discount %', 'Pricing', 'percent', ['tier discount', 'tier_discount_pct', 'discount %', 'discount_pct', 'volume discount'], { critical: true }),
  f('price.valid_until', 'Price valid until', 'Pricing', 'date', ['valid until', 'valid_until', 'price validity', 'valid till']),
  f('order.moq', 'Minimum order qty (MOQ)', 'Ordering', 'quantity', ['moq', 'min order', 'minimum order', 'minimum order quantity', 'minimum order qty', 'min qty', 'min_order_qty']),
  f('order.lead_time_days', 'Lead time (days)', 'Ordering', 'integer', ['lead time', 'lead_time', 'lead_time_days', 'lead time days', 'delivery days', 'dispatch days', 'lead days', 'delivery time']),
  f('stock.available', 'Sellable / available stock', 'Inventory', 'quantity', ['available', 'available qty', 'available quantity', 'qty available', 'sellable', 'free stock', 'sellable stock'], { ambiguous: ['available'], critical: true }),
  f('stock.on_hand', 'On-hand (physical) stock', 'Inventory', 'quantity', ['on hand', 'on_hand', 'onhand', 'closing stock', 'closing qty', 'closing balance', 'physical stock', 'stock', 'stock_qty', 'in stock', 'inventory', 'godown stock', 'maal stock', 'stock maal', 'bacha maal', 'qty in hand', 'quantity in hand', 'balance qty'], { ambiguous: ['stock', 'stock_qty', 'closing qty', 'closing stock', 'closing balance', 'inventory'], critical: true }),
  f('stock.reserved', 'Reserved stock', 'Inventory', 'quantity', ['reserved', 'reserved qty', 'allocated', 'committed'], { critical: true }),
  f('stock.location', 'Stock location / warehouse', 'Inventory', 'text', ['warehouse', 'location', 'godown', 'store', 'depot']),
  f('tax.hsn', 'HSN code (classification id)', 'Tax', 'identifier', ['hsn', 'hsn code', 'hsn_code', 'hsn/sac', 'hsn sac']),
  f('details.specs', 'Specifications / notes', 'Details', 'longtext', ['specs', 'specifications', 'description', 'details', 'notes', 'remarks', 'features', 'vivran', 'vivaran', 'jankari', 'specification']),
  f('details.conditions', 'Operating conditions', 'Details', 'longtext', ['conditions', 'operating conditions', 'test conditions', 'load condition']),
];

const SERVICE_FIELDS: readonly TargetField[] = [
  f('service.code', 'Service code', 'Identity', 'identifier', ['service code', 'service_code', 'code', 'service id', 'service_id', 'service ref', 'job code', 'id']),
  f('service.name', 'Service name', 'Identity', 'text', ['service name', 'service_name', 'service', 'name', 'title', 'offering', 'particulars', 'service description', 'seva', 'seva naam']),
  f('service.aliases', 'Aliases / other names', 'Identity', 'list', ['aliases', 'alias', 'also known as', 'keywords']),
  f('service.scope', "Scope / what's included", 'Identity', 'longtext', ['scope', 'scope of work', 'inclusions', 'included', 'deliverables', 'description']),
  f('service.exclusions', 'Exclusions', 'Identity', 'longtext', ['exclusions', 'excluded', 'not included']),
  f('service.billing_basis', 'Billing basis (hourly, per visit, project)', 'Pricing', 'basis', ['billing basis', 'billing_basis', 'billing', 'pricing model', 'charge type', 'basis', 'per'], { critical: true }),
  f('service.rate', 'Rate / fee', 'Pricing', 'money', ['rate', 'fee', 'price', 'charge', 'amount', 'service charge', 'visit fee', 'hourly rate', 'day rate', 'visit rate', 'amc charge', 'consultation fee', 'cost', 'daam', 'keemat', 'kimat', 'shulk', 'seva shulk'], { ambiguous: ['rate', 'price', 'amount', 'cost', 'charge', 'fee', 'value', 'daam', 'keemat', 'kimat', 'shulk'], critical: true }),
  CURRENCY,
  f('service.duration', 'Duration', 'Delivery', 'duration', ['duration', 'hours', 'effort', 'time', 'duration_minutes', 'duration hours'], { critical: true }),
  f('service.area', 'Service area / locations', 'Delivery', 'list', ['service area', 'service_area', 'area', 'location', 'locations', 'region', 'regions', 'city', 'cities']),
  f('service.sla_hours', 'Response SLA (hours)', 'Delivery', 'integer', ['sla', 'response time', 'response_sla_hours', 'sla hours', 'turnaround', 'tat']),
  f('service.capacity', 'Capacity (slots / day)', 'Delivery', 'quantity', ['capacity', 'slots', 'slots per day', 'daily capacity'], { ambiguous: ['capacity'], critical: true }),
  f('service.skill', 'Required skill / team', 'Delivery', 'text', ['skill', 'required skill', 'team', 'technician', 'resource']),
  f('tax.sac', 'SAC code (classification id)', 'Tax', 'identifier', ['sac', 'sac code', 'sac_code']),
  f('details.notes', 'Notes / terms', 'Details', 'longtext', ['notes', 'remarks', 'terms', 'conditions']),
];

export const ITEM_TYPE_FIELD = f('catalog.item_type', 'Item type (product or service)', 'Identity', 'item_type', ['type', 'item type', 'item_type', 'kind', 'product/service'], { ambiguous: ['type', 'kind'] });

const HYBRID_FIELDS: readonly TargetField[] = [
  ITEM_TYPE_FIELD,
  f('catalog.code', 'SKU or service code', 'Identity', 'identifier', ['code', 'sku', 'service code', 'item code', 'item id', 'material code', 'article number', 'part number', 'product ref', 'maal code', 'वस्तु कोड', 'id']),
  f('catalog.name', 'Product or service name', 'Identity', 'text', ['name', 'product name', 'service name', 'item name', 'particulars', 'description of goods', 'naam', 'vastu', 'वस्तु का नाम', 'item', 'title']),
  f('catalog.description', 'Description / scope', 'Identity', 'longtext', ['description', 'scope', 'specs', 'specifications', 'details', 'विवरण']),
  f('catalog.unit_or_basis', 'Unit or billing basis', 'Pricing', 'text', ['unit', 'uom', 'billing basis', 'unit_or_billing_basis', 'basis'], { critical: true }),
  f('catalog.price_or_rate', 'Price or rate', 'Pricing', 'money', ['price', 'rate', 'price_or_rate', 'unit price', 'selling price', 'sale price', 'mrp', 'list price', 'dealer net', 'wholesale rate', 'distributor price', 'service charge', 'visit fee', 'hourly rate', 'bechne ka rate', 'बिक्री मूल्य', 'fee', 'amount', 'cost', 'value'], { ambiguous: ['price', 'rate', 'fee', 'amount', 'cost', 'value'], critical: true }),
  CURRENCY,
  f('catalog.stock_or_area', 'Stock or service area', 'Delivery', 'text', ['stock', 'stock_or_service_area', 'service area', 'area', 'qty', 'available', 'available quantity', 'sellable stock', 'closing balance', 'godown', 'godown qty', 'उपलब्ध स्टॉक', 'balance', 'quantity'], { ambiguous: ['stock', 'qty', 'available', 'balance', 'quantity'] }),
  f('tax.hsn_sac', 'HSN / SAC code (classification id)', 'Tax', 'identifier', ['hsn', 'sac', 'hsn/sac', 'hsn_code', 'sac_code']),
  f('details.notes', 'Notes / terms', 'Details', 'longtext', ['notes', 'remarks', 'terms']),
];

const OFFER_FIELDS: readonly TargetField[] = [
  f('offer.code', 'Coupon / offer code', 'Offer', 'identifier', ['coupon_code', 'coupon code', 'code', 'offer code', 'promo code']),
  f('offer.title', 'Offer title', 'Offer', 'text', ['offer_title', 'offer title', 'title', 'name', 'offer']),
  f('offer.discount_type', 'Discount type (% or flat)', 'Offer', 'text', ['discount_type', 'discount type', 'type'], { critical: true }),
  f('offer.discount_value', 'Discount value', 'Offer', 'money', ['discount_value', 'discount value', 'discount', 'value', 'amount'], { critical: true }),
  CURRENCY,
  f('offer.min_order', 'Minimum order value (threshold)', 'Rules', 'money', ['min_order_inr', 'min order', 'minimum order', 'min_order', 'threshold'], { critical: true }),
  f('offer.max_discount', 'Maximum discount (cap)', 'Rules', 'money', ['cap', 'max discount', 'max_discount', 'maximum discount', 'upto'], { critical: true }),
  f('offer.valid_from', 'Valid from', 'Rules', 'date', ['valid_from', 'valid from', 'start date', 'starts']),
  f('offer.valid_until', 'Valid until', 'Rules', 'date', ['valid_until', 'valid until', 'expiry', 'expires', 'end date']),
  f('offer.eligibility', 'Eligibility', 'Rules', 'longtext', ['eligibility', 'eligible', 'applies to', 'conditions']),
  f('offer.exclusions', 'Exclusions', 'Rules', 'longtext', ['exclusions', 'excluded', 'not valid on']),
  f('offer.stacking', 'Stacking rule', 'Rules', 'text', ['stacking', 'stackable', 'combinable', 'stackability']),
];

const FAQ_FIELDS: readonly TargetField[] = [
  f('faq.question', 'Question', 'FAQ', 'longtext', ['question', 'q', 'query', 'faq']),
  f('faq.answer', 'Approved answer', 'FAQ', 'longtext', ['approved_answer', 'answer', 'a', 'response', 'reply']),
  f('faq.condition', 'Condition / caveat', 'FAQ', 'longtext', ['condition', 'caveat', 'applies when', 'note']),
  f('faq.audience', 'Audience', 'FAQ', 'text', ['audience', 'for', 'segment']),
  f('faq.language', 'Language', 'FAQ', 'text', ['language', 'lang', 'locale']),
  f('faq.tag', 'Topic / tag', 'FAQ', 'text', ['category_tag', 'tag', 'topic', 'category']),
  f('faq.governing_ref', 'Governing policy / clause', 'FAQ', 'text', ['policy', 'policy ref', 'linked policy', 'clause', 'reference']),
];

const GENERIC_FIELDS: readonly TargetField[] = [
  f('record.id', 'Record ID', 'Record', 'identifier', ['record_id', 'id', 'code']),
  f('record.title', 'Title', 'Record', 'text', ['title', 'name', 'subject', 'heading']),
  f('record.content', 'Content', 'Record', 'longtext', ['content', 'text', 'body', 'details', 'description', 'clause']),
];

export function allowedCatalogKinds(businessType: BusinessType | null): readonly CatalogKind[] {
  if (businessType === 'product') return ['product'];
  if (businessType === 'service') return ['service'];
  return ['product', 'service'];
}

export function targetFieldsFor(categorySlug: KnowledgeCategorySlug, businessType: BusinessType | null): readonly TargetField[] {
  switch (categorySlug) {
    case 'products-services':
      if (businessType === 'product') return PRODUCT_FIELDS;
      if (businessType === 'service') return SERVICE_FIELDS;
      return HYBRID_FIELDS;
    case 'coupons-offers':
      return OFFER_FIELDS;
    case 'faqs-playbooks':
      return FAQ_FIELDS;
    default:
      return GENERIC_FIELDS;
  }
}

export function fieldByKey(fields: readonly TargetField[], key: string | null | undefined): TargetField | undefined {
  return key ? fields.find((field) => field.key === key) : undefined;
}

/** Groups of fields where at least one must be mapped for rows to be usable. */
export function requiredFieldGroups(
  categorySlug: KnowledgeCategorySlug,
  businessType: BusinessType | null,
  inferredSheetKind: CatalogKind | 'mixed' | null = null,
): ReadonlyArray<readonly string[]> {
  switch (categorySlug) {
    case 'products-services':
      if (businessType === 'product' || inferredSheetKind === 'product') {
        return [['product.sku', 'product.name', 'catalog.code', 'catalog.name']];
      }
      if (businessType === 'service' || inferredSheetKind === 'service') {
        return [['service.code', 'service.name', 'catalog.code', 'catalog.name']];
      }
      return [['catalog.code', 'catalog.name', 'product.sku', 'product.name', 'service.code', 'service.name']];
    case 'coupons-offers':
      return [['offer.code', 'offer.title']];
    case 'faqs-playbooks':
      return [['faq.question'], ['faq.answer']];
    default:
      return [['record.title', 'record.content']];
  }
}

export function fieldPolicyGroup(field: TargetField | undefined): FieldPolicyGroup {
  if (!field) return 'custom';
  if (field.group === 'Identity') return 'identity';
  if (field.group === 'Pricing' || field.group === 'Inventory' || field.group === 'Ordering' || field.critical) {
    return 'commercial';
  }
  if (field.group === 'Delivery') return 'spec';
  if (field.group === 'Details' || field.group === 'FAQ') return 'descriptive';
  return 'custom';
}

const SENSITIVE_HEADER_RE =
  /\b(purchase\s*(?:cost|price|rate)|buying\s*(?:cost|price|rate)|landing\s*cost|cogs|cost\s*price|margin|profit|markup|internal\s*(?:note|cost|rate|floor|price)|vendor\s*cost|supplier\s*cost|floor\s*price|commission|salary|pan|aadhaar|aadhar|bank\s*account)\b/i;

export function isSensitiveHeader(header: string): boolean {
  return SENSITIVE_HEADER_RE.test(normalizeHeader(header));
}

export function inferInventoryClassification(value: string | undefined | null): InventoryClassification | null {
  const v = normalizeHeader(value ?? '');
  if (!v) return null;
  if (/\b(non\s*sellable|accounting|adjustment|discount\s*line|migration)\b/.test(v)) return 'non_sellable';
  if (/\b(finished\s*goods?|fg|finish\s*goods?)\b/.test(v)) return 'finished_goods';
  // Keep "accessories" distinct from spare parts: categories like
  // "Hotel Bathroom Accessories" or "Bathroom Accessories" are sellable finished lines.
  if (/\b(spare\s*parts?|spares?|replacement\s*parts?|components?|sub[\s-]?assembl(?:y|ies))\b/.test(v)) return 'spare_parts';
  if (/\b(raw\s*materials?|rm|ingot|sheet|coil)\b/.test(v)) return 'raw_material';
  if (/\b(consumables?|packaging)\b/.test(v)) return 'consumable';
  if (/\b(amc|annual\s*maintenance|retainer|service\s*contract|service\s*items?)\b/.test(v)) return 'service_contract';
  return null;
}

/** Semantic classification of accounting/metadata spreadsheet rows (never hardcoded tenant SKUs). */
export function isAccountingNonSellableRow(
  title: string | null | undefined,
  code: string | null | undefined,
  hasPriceObservation: boolean,
): boolean {
  const t = (title ?? '').trim().toLowerCase();
  const c = (code ?? '').trim().toLowerCase();
  if (!t) return false;
  if (
    /^(?:discount|discounts|subtotal|sub[\s-]?total|grand\s+total|total|tax|gst|cgst|sgst|igst|vat|rounding|round\s+off|adjustment|misc\s+adjustment|opening\s+balance|migration|header|summary)$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (!hasPriceObservation && /^(?:mig|adj|disc|tax)[-_]?\d+$/i.test(c) && t.length <= 24) {
    return true;
  }
  return false;
}

/**
 * Header comparison key. Devanagari headers are romanised (कीमत → kimat) and
 * other scripts keep their letters, so a non-Latin header never collapses to
 * an empty key that would match every other non-Latin header.
 */
export function normalizeHeader(value: string): string {
  return devanagariToLatin(value.normalize('NFKC'))
    .toLowerCase()
    .replace(/[_\-./]+/g, ' ')
    .replace(/[^\p{L}\p{N}%₹$€ ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function rowCatalogKind(value: string | undefined | null): CatalogKind | null {
  const v = normalizeHeader(value ?? '');
  if (!v) return null;
  if (/^(product|products|goods|item|items|sku|part|parts|equipment|hardware|unit|finished goods?|finish goods?|spare parts?|raw materials?|consumables?)$/.test(v)) {
    return 'product';
  }
  if (/^(service|services|service items?|labour|labor|amc|work|installation|commissioning|maintenance|consulting|retainer|visit|repair)$/.test(v)) {
    return 'service';
  }
  return null;
}

export interface SheetCatalogKindInference {
  kind: CatalogKind | 'mixed' | null;
  confidence: number;
  productScore: number;
  serviceScore: number;
  signals: string[];
}

/**
 * Multi-signal offering-kind detector for product-only, service-only, and
 * mixed sheets inside hybrid or unset workspaces (§4B). Never treats inventory
 * classifications ("Finished Goods", "Spare Parts") as services.
 */
export function inferCatalogKindFromSignals(input: {
  headers: readonly string[];
  mappedTargets: readonly (string | null | undefined)[];
  sampleCellValues?: readonly string[];
  sheetName?: string | null;
  fileName?: string | null;
  businessType?: BusinessType | null;
}): SheetCatalogKindInference {
  if (input.businessType === 'product') {
    return { kind: 'product', confidence: 1, productScore: 10, serviceScore: 0, signals: ['workspace:product'] };
  }
  if (input.businessType === 'service') {
    return { kind: 'service', confidence: 1, productScore: 0, serviceScore: 10, signals: ['workspace:service'] };
  }

  let productScore = 0;
  let serviceScore = 0;
  const signals: string[] = [];

  for (const target of input.mappedTargets) {
    if (!target) continue;
    if (target.startsWith('product.') || target.startsWith('stock.') || target.startsWith('order.') || target === 'tax.hsn') {
      productScore += 3;
      signals.push(`field:${target}`);
    } else if (target.startsWith('service.') || target === 'tax.sac') {
      serviceScore += 3;
      signals.push(`field:${target}`);
    }
  }

  for (const rawHeader of input.headers) {
    const h = normalizeHeader(rawHeader);
    if (!h) continue;
    if (/\b(sku|hsn|moq|mrp|warehouse|godown|brand|pack\s*size|stock|finished\s*goods?|spare\s*parts?|raw\s*material|lead\s*time|weight|dimensions?|vastu|maal|saman|bikri|stok|stak|bechne|upalabdha|uplabdh)\b/.test(h)) {
      productScore += 2;
      signals.push(`header_product:${h}`);
    }
    if (/\b(service\s*code|service\s*name|service\s*charge|billing\s*basis|service\s*area|hourly|per\s*visit|retainer|sla|turnaround|technician|sac\b|scope\s*of\s*work|amc|seva|marammat)\b/.test(h)) {
      serviceScore += 2;
      signals.push(`header_service:${h}`);
    }
  }

  let explicitProductRows = 0;
  let explicitServiceRows = 0;
  for (const cell of input.sampleCellValues ?? []) {
    const kind = rowCatalogKind(cell);
    if (kind === 'product') explicitProductRows += 1;
    else if (kind === 'service') explicitServiceRows += 1;
    else if (/\b(hourly|per\s*visit|per\s*day|retainer|fixed[\s_-]?project|annual\s*maintenance)\b/i.test(cell)) {
      explicitServiceRows += 1;
    }
  }
  if (explicitProductRows > 0) {
    productScore += Math.min(6, explicitProductRows * 2);
    signals.push(`rows_product:${explicitProductRows}`);
  }
  if (explicitServiceRows > 0) {
    serviceScore += Math.min(6, explicitServiceRows * 2);
    signals.push(`rows_service:${explicitServiceRows}`);
  }

  const contextText = normalizeHeader(`${input.sheetName ?? ''} ${input.fileName ?? ''}`);
  if (/\b(product|catalog|catalogue|sku|inventory|price\s*list|goods|hardware)\b/.test(contextText)) {
    productScore += 1;
  }
  if (/\b(service|services|rate\s*card|amc|maintenance|scope|consulting)\b/.test(contextText)) {
    serviceScore += 1;
  }

  if (explicitProductRows > 0 && explicitServiceRows > 0) {
    return { kind: 'mixed', confidence: 0.9, productScore, serviceScore, signals };
  }
  if (productScore >= 2 && serviceScore >= 2 && Math.abs(productScore - serviceScore) <= 1) {
    return { kind: 'mixed', confidence: 0.75, productScore, serviceScore, signals };
  }
  if (productScore >= 2 && productScore > serviceScore * 1.5) {
    return { kind: 'product', confidence: Math.min(0.98, 0.65 + (productScore - serviceScore) * 0.05), productScore, serviceScore, signals };
  }
  if (serviceScore >= 2 && serviceScore > productScore * 1.5) {
    return { kind: 'service', confidence: Math.min(0.98, 0.65 + (serviceScore - productScore) * 0.05), productScore, serviceScore, signals };
  }
  return { kind: null, confidence: 0, productScore, serviceScore, signals };
}
