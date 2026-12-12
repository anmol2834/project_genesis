/**
 * Canonical knowledge fields, per category and (for the catalogue) per business
 * type. Keys match the client vocabulary (client/lib/knowledge/field-schema.ts)
 * so a mapping chosen in the UI is the mapping the server validates. The server
 * adds what only it enforces: value types, critical flags and required groups.
 */
import type { BusinessType } from '../../../infrastructure/database/schema/core.schema.js';
import type { KnowledgeCategorySlug } from './categories.js';
import { devanagariToLatin } from './transliterate.js';

export const FIELD_SCHEMA_VERSION = 4;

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
  f('product.sku', 'SKU / Item code', 'Identity', 'identifier', ['sku', 'sku code', 'item code', 'item_code', 'part no', 'part number', 'part_no', 'code', 'product code', 'product_code', 'model', 'model no', 'model number', 'model code', 'item no', 'article code', 'material code', 'catalog no', 'catalogue no', 'kod']),
  f('product.name', 'Product name', 'Identity', 'text', ['product name', 'product_name', 'item name', 'item_name', 'name', 'product', 'item', 'title', 'description of goods', 'naam', 'saman', 'saman ka naam', 'maal ka naam', 'vastu', 'utpad', 'product ka naam']),
  f('product.family', 'Product family / series', 'Identity', 'text', ['family', 'series', 'product family', 'product line', 'range']),
  f('product.variant', 'Variant / Size / Grade', 'Identity', 'text', ['variant', 'size', 'grade', 'colour', 'color', 'material', 'variant name', 'rang', 'naap', 'saiz', 'shade', 'finish']),
  f('product.category', 'Product category', 'Identity', 'text', ['category', 'product category', 'product type', 'product_type', 'item type', 'sub category', 'subcategory', 'segment', 'department', 'group', 'shreni', 'varg']),
  f('product.aliases', 'Aliases / other names', 'Identity', 'list', ['aliases', 'alias', 'also known as', 'aka', 'other names', 'keywords']),
  f('product.unit', 'Unit of measure', 'Pricing', 'text', ['unit', 'uom', 'unit of measure', 'ikai', 'unit type']),
  f('product.pack_size', 'Pack size', 'Pricing', 'quantity', ['pack', 'pack size', 'pack_size', 'pack qty', 'carton qty']),
  f('price.dealer_net', 'Net / dealer price (quote base)', 'Pricing', 'money', ['unit price', 'unit_price', 'unit_price_inr', 'net price', 'net_price', 'dealer price', 'dealer_price', 'dealer net', 'price', 'rate', 'selling price', 'sale price', 'daam', 'dam', 'keemat', 'kimat', 'mulya'], { ambiguous: ['price', 'rate', 'daam', 'dam', 'keemat', 'kimat', 'mulya'], critical: true }),
  f('price.list_mrp', 'List price / MRP', 'Pricing', 'money', ['mrp', 'mrp inr', 'mrp rs', 'maximum retail price', 'list price', 'list_price', 'list rate', 'retail price', 'msrp'], { critical: true }),
  CURRENCY,
  f('price.tier_discount_pct', 'Tier / volume discount %', 'Pricing', 'percent', ['tier discount', 'tier_discount_pct', 'discount %', 'discount_pct', 'volume discount'], { critical: true }),
  f('price.valid_until', 'Price valid until', 'Pricing', 'date', ['valid until', 'valid_until', 'price validity', 'valid till']),
  f('order.moq', 'Minimum order qty (MOQ)', 'Ordering', 'quantity', ['moq', 'min order', 'minimum order', 'min qty', 'min_order_qty']),
  f('order.lead_time_days', 'Lead time (days)', 'Ordering', 'integer', ['lead time', 'lead_time', 'lead_time_days', 'delivery days', 'dispatch days', 'lead days', 'delivery time']),
  f('stock.available', 'Sellable / available stock', 'Inventory', 'quantity', ['available', 'available qty', 'qty available', 'sellable', 'free stock'], { critical: true }),
  f('stock.on_hand', 'On-hand (physical) stock', 'Inventory', 'quantity', ['on hand', 'on_hand', 'onhand', 'closing stock', 'closing qty', 'physical stock', 'stock', 'stock_qty', 'in stock', 'inventory', 'maal stock', 'stock maal', 'bacha maal', 'qty in hand', 'quantity in hand', 'balance qty'], { ambiguous: ['stock', 'stock_qty', 'closing qty', 'closing stock', 'inventory'], critical: true }),
  f('stock.reserved', 'Reserved stock', 'Inventory', 'quantity', ['reserved', 'reserved qty', 'allocated', 'committed'], { critical: true }),
  f('stock.location', 'Stock location / warehouse', 'Inventory', 'text', ['warehouse', 'location', 'godown', 'store']),
  f('tax.hsn', 'HSN code (classification id)', 'Tax', 'identifier', ['hsn', 'hsn code', 'hsn_code', 'hsn/sac', 'hsn sac']),
  f('details.specs', 'Specifications / notes', 'Details', 'longtext', ['specs', 'specifications', 'description', 'details', 'notes', 'remarks', 'features', 'vivran', 'vivaran', 'jankari', 'specification']),
  f('details.conditions', 'Operating conditions', 'Details', 'longtext', ['conditions', 'operating conditions', 'test conditions', 'load condition']),
];

const SERVICE_FIELDS: readonly TargetField[] = [
  f('service.code', 'Service code', 'Identity', 'identifier', ['service code', 'service_code', 'code', 'service id', 'service_id', 'id']),
  f('service.name', 'Service name', 'Identity', 'text', ['service name', 'service_name', 'service', 'name', 'title', 'offering']),
  f('service.aliases', 'Aliases / other names', 'Identity', 'list', ['aliases', 'alias', 'also known as', 'keywords']),
  f('service.scope', "Scope / what's included", 'Identity', 'longtext', ['scope', 'scope of work', 'inclusions', 'included', 'deliverables', 'description']),
  f('service.exclusions', 'Exclusions', 'Identity', 'longtext', ['exclusions', 'excluded', 'not included']),
  f('service.billing_basis', 'Billing basis (hourly, per visit, project)', 'Pricing', 'basis', ['billing basis', 'billing_basis', 'billing', 'pricing model', 'charge type', 'basis', 'per'], { critical: true }),
  f('service.rate', 'Rate / fee', 'Pricing', 'money', ['rate', 'fee', 'price', 'charge', 'amount', 'hourly rate', 'day rate', 'visit rate', 'cost', 'daam', 'keemat', 'kimat', 'shulk'], { ambiguous: ['rate', 'price', 'amount', 'cost', 'charge', 'daam', 'keemat', 'kimat', 'shulk'], critical: true }),
  CURRENCY,
  f('service.duration', 'Duration', 'Delivery', 'duration', ['duration', 'hours', 'effort', 'time', 'duration_minutes', 'duration hours'], { critical: true }),
  f('service.area', 'Service area / locations', 'Delivery', 'list', ['service area', 'service_area', 'area', 'location', 'locations', 'region', 'regions', 'city', 'cities']),
  f('service.sla_hours', 'Response SLA (hours)', 'Delivery', 'integer', ['sla', 'response time', 'response_sla_hours', 'sla hours', 'turnaround', 'tat']),
  f('service.capacity', 'Capacity (slots / day)', 'Delivery', 'quantity', ['capacity', 'slots', 'slots per day', 'daily capacity'], { critical: true }),
  f('service.skill', 'Required skill / team', 'Delivery', 'text', ['skill', 'required skill', 'team', 'technician', 'resource']),
  f('tax.sac', 'SAC code (classification id)', 'Tax', 'identifier', ['sac', 'sac code', 'sac_code']),
  f('details.notes', 'Notes / terms', 'Details', 'longtext', ['notes', 'remarks', 'terms', 'conditions']),
];

export const ITEM_TYPE_FIELD = f('catalog.item_type', 'Item type (product or service)', 'Identity', 'item_type', ['type', 'item type', 'item_type', 'kind', 'product/service']);

const HYBRID_FIELDS: readonly TargetField[] = [
  ITEM_TYPE_FIELD,
  f('catalog.code', 'SKU or service code', 'Identity', 'identifier', ['code', 'sku', 'service code', 'item code', 'id']),
  f('catalog.name', 'Product or service name', 'Identity', 'text', ['name', 'product name', 'service name', 'item', 'title']),
  f('catalog.description', 'Description / scope', 'Identity', 'longtext', ['description', 'scope', 'specs', 'details']),
  f('catalog.unit_or_basis', 'Unit or billing basis', 'Pricing', 'text', ['unit', 'uom', 'billing basis', 'unit_or_billing_basis', 'basis'], { critical: true }),
  f('catalog.price_or_rate', 'Price or rate', 'Pricing', 'money', ['price', 'rate', 'price_or_rate', 'unit price', 'fee', 'amount'], { critical: true }),
  CURRENCY,
  f('catalog.stock_or_area', 'Stock or service area', 'Delivery', 'text', ['stock', 'stock_or_service_area', 'service area', 'area', 'qty']),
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
): ReadonlyArray<readonly string[]> {
  switch (categorySlug) {
    case 'products-services':
      if (businessType === 'product') return [['product.sku', 'product.name']];
      if (businessType === 'service') return [['service.code', 'service.name']];
      return [['catalog.code', 'catalog.name'], ['catalog.item_type']];
    case 'coupons-offers':
      return [['offer.code', 'offer.title']];
    case 'faqs-playbooks':
      return [['faq.question'], ['faq.answer']];
    default:
      return [['record.title', 'record.content']];
  }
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
  const v = (value ?? '').trim().toLowerCase();
  if (/^(product|goods|item|sku|part)s?$/.test(v)) return 'product';
  if (/^(service|services|labou?r|amc|work)$/.test(v)) return 'service';
  return null;
}
