import type { BusinessType } from "@/lib/api/client";
import type { KnowledgeCategorySlug } from "@/components/workspace/workspace-data";

/**
 * Canonical target fields for tabular knowledge, per category and (for the
 * catalog) per business type. Column mapping only offers fields that fit the
 * workspace: a service company maps rate cards to service fields, never to
 * SKU / stock fields, and the reverse. The keys are stable identifiers that a
 * server-side ingestion and retrieval pipeline can rely on.
 */
export interface TargetField {
  key: string;
  label: string;
  group: string;
  /** Lower-case header spellings that map to this field automatically. */
  synonyms: readonly string[];
  /**
   * Synonyms that are matched but never trusted on their own: e.g. a bare
   * "Rate" on a product price list may be MRP or dealer net, so the user
   * confirms it before it can drive quotes.
   */
  ambiguous?: readonly string[];
}

export type CatalogKind = "product" | "service";

const f = (
  key: string,
  label: string,
  group: string,
  synonyms: string[],
  ambiguous?: string[],
): TargetField => ({
  key,
  label,
  group,
  synonyms,
  ambiguous,
});

const PRODUCT_FIELDS: readonly TargetField[] = [
  f("product.sku", "SKU / Item code", "Identity", ["sku", "item code", "item_code", "part no", "part number", "part_no", "code", "product code", "product_code", "model"]),
  f("product.name", "Product name", "Identity", ["product name", "product_name", "item name", "item_name", "name", "product", "item", "description short", "title"]),
  f("product.variant", "Variant / Size / Grade", "Identity", ["variant", "size", "grade", "colour", "color", "material"]),
  f("product.category", "Product category", "Identity", ["category", "product category", "product type", "product_type", "item type", "sub category", "subcategory", "group", "family"]),
  f("product.unit", "Unit of measure", "Pricing", ["unit", "uom", "unit of measure", "pack", "pack size"]),
  f("price.dealer_net", "Net / dealer price (quote base)", "Pricing", ["unit price", "unit_price", "unit_price_inr", "net price", "net_price", "dealer price", "dealer_price", "dealer net", "price", "rate", "selling price", "sale price"], ["price", "rate"]),
  f("price.list_mrp", "List price / MRP", "Pricing", ["mrp", "mrp inr", "mrp rs", "maximum retail price", "list price", "list_price", "list rate", "retail price", "msrp"]),
  f("price.currency", "Currency", "Pricing", ["currency", "curr", "ccy"]),
  f("price.tier_discount_pct", "Tier / volume discount %", "Pricing", ["discount", "tier discount", "tier_discount_pct", "discount %", "discount_pct", "volume discount"]),
  f("order.moq", "Minimum order qty (MOQ)", "Ordering", ["moq", "min order", "minimum order", "min qty", "min_order_qty"]),
  f("order.lead_time_days", "Lead time (days)", "Ordering", ["lead time", "lead_time", "lead_time_days", "delivery days", "dispatch days"]),
  f("stock.available", "Available stock", "Inventory", ["stock", "stock_qty", "available", "available qty", "qty available", "in stock", "inventory"]),
  f("stock.on_hand", "On-hand stock", "Inventory", ["on hand", "on_hand", "onhand", "closing stock", "physical stock"]),
  f("tax.hsn", "HSN code", "Tax", ["hsn", "hsn code", "hsn_code"]),
  f("tax.gst_pct", "GST rate %", "Tax", ["gst", "gst %", "gst_pct", "gst rate", "tax", "tax %", "tax rate", "vat"]),
  f("details.specs", "Specifications / notes", "Details", ["specs", "specifications", "description", "details", "notes", "remarks", "features"]),
];

const SERVICE_FIELDS: readonly TargetField[] = [
  f("service.code", "Service code", "Identity", ["service code", "service_code", "code", "service id", "service_id", "id"]),
  f("service.name", "Service name", "Identity", ["service name", "service_name", "service", "name", "title", "offering"]),
  f("service.scope", "Scope / what's included", "Identity", ["scope", "scope of work", "inclusions", "included", "deliverables", "description"]),
  f("service.exclusions", "Exclusions", "Identity", ["exclusions", "excluded", "not included"]),
  f("service.billing_basis", "Billing basis (hourly, per visit, fixed)", "Pricing", ["billing basis", "billing_basis", "billing", "pricing model", "charge type", "basis", "per"]),
  f("service.rate", "Rate / fee", "Pricing", ["rate", "fee", "price", "charge", "amount", "hourly rate", "day rate", "visit rate", "cost"]),
  f("price.currency", "Currency", "Pricing", ["currency", "curr", "ccy"]),
  f("service.duration", "Typical duration", "Delivery", ["duration", "hours", "effort", "time", "duration_minutes", "duration hours"]),
  f("service.area", "Service area / locations", "Delivery", ["service area", "service_area", "area", "location", "locations", "region", "regions", "city", "cities"]),
  f("service.sla_hours", "Response SLA (hours)", "Delivery", ["sla", "response time", "response_sla_hours", "sla hours", "turnaround", "tat"]),
  f("service.capacity", "Capacity (slots / day)", "Delivery", ["capacity", "slots", "slots per day", "daily capacity"]),
  f("service.skill", "Required skill / team", "Delivery", ["skill", "required skill", "team", "technician", "resource"]),
  f("tax.sac", "SAC code", "Tax", ["sac", "sac code", "sac_code"]),
  f("tax.gst_pct", "GST rate %", "Tax", ["gst", "gst %", "gst_pct", "gst rate", "tax", "tax %", "tax rate", "vat"]),
  f("details.notes", "Notes / terms", "Details", ["notes", "remarks", "terms", "conditions"]),
];

const ITEM_TYPE_FIELD = f("catalog.item_type", "Item type (product or service)", "Identity", ["type", "item type", "item_type", "kind", "product/service"]);

/** Fields that mean the same thing for both kinds in a mixed catalog. */
const HYBRID_FIELDS: readonly TargetField[] = [
  ITEM_TYPE_FIELD,
  f("catalog.code", "SKU or service code", "Identity", ["code", "sku", "service code", "item code", "id"]),
  f("catalog.name", "Product or service name", "Identity", ["name", "product name", "service name", "item", "title"]),
  f("catalog.description", "Description / scope", "Identity", ["description", "scope", "specs", "details"]),
  f("catalog.unit_or_basis", "Unit or billing basis", "Pricing", ["unit", "uom", "billing basis", "unit_or_billing_basis", "basis"]),
  f("catalog.price_or_rate", "Price or rate", "Pricing", ["price", "rate", "price_or_rate", "unit price", "fee", "amount"]),
  f("price.currency", "Currency", "Pricing", ["currency", "curr", "ccy"]),
  f("catalog.stock_or_area", "Stock or service area", "Delivery", ["stock", "stock_or_service_area", "service area", "area", "qty"]),
  f("tax.hsn_sac", "HSN / SAC code", "Tax", ["hsn", "sac", "hsn/sac", "hsn_code", "sac_code"]),
  f("tax.gst_pct", "GST rate %", "Tax", ["gst", "gst %", "gst_pct", "gst rate", "tax", "vat"]),
  f("details.notes", "Notes / terms", "Details", ["notes", "remarks", "terms"]),
];

const CATEGORY_FIELDS: Partial<Record<KnowledgeCategorySlug, readonly TargetField[]>> = {
  "coupons-offers": [
    f("offer.code", "Coupon / offer code", "Offer", ["coupon_code", "coupon code", "code", "offer code", "promo code"]),
    f("offer.title", "Offer title", "Offer", ["offer_title", "offer title", "title", "name", "offer"]),
    f("offer.discount_type", "Discount type (% or flat)", "Offer", ["discount_type", "discount type", "type"]),
    f("offer.discount_value", "Discount value", "Offer", ["discount_value", "discount value", "discount", "value", "amount"]),
    f("offer.min_order", "Minimum order value", "Rules", ["min_order_inr", "min order", "minimum order", "min_order"]),
    f("offer.valid_until", "Valid until", "Rules", ["valid_until", "valid until", "expiry", "expires", "end date"]),
    f("offer.eligibility", "Eligibility", "Rules", ["eligibility", "eligible", "applies to", "conditions"]),
  ],
  "faqs-playbooks": [
    f("faq.question", "Question", "FAQ", ["question", "q", "query", "faq"]),
    f("faq.answer", "Approved answer", "FAQ", ["approved_answer", "answer", "a", "response", "reply"]),
    f("faq.audience", "Audience", "FAQ", ["audience", "for", "segment"]),
    f("faq.tag", "Topic / tag", "FAQ", ["category_tag", "tag", "topic", "category"]),
  ],
};

/** Fields offered for a table uploaded to a category without its own schema. */
const GENERIC_FIELDS: readonly TargetField[] = [
  f("record.id", "Record ID", "Record", ["record_id", "id", "code"]),
  f("record.title", "Title", "Record", ["title", "name", "subject"]),
  f("record.content", "Content", "Record", ["content", "text", "body", "details", "description"]),
];

/** Which catalog entries a workspace may hold. `null` (not chosen yet) allows both. */
export function allowedCatalogKinds(businessType: BusinessType | null): readonly CatalogKind[] {
  if (businessType === "product") return ["product"];
  if (businessType === "service") return ["service"];
  return ["product", "service"];
}

/** Single place that decides the mapping vocabulary for an upload. */
export function targetFieldsFor(
  categorySlug: KnowledgeCategorySlug,
  businessType: BusinessType | null,
): readonly TargetField[] {
  if (categorySlug === "products-services") {
    if (businessType === "product") return PRODUCT_FIELDS;
    if (businessType === "service") return SERVICE_FIELDS;
    return HYBRID_FIELDS;
  }
  return CATEGORY_FIELDS[categorySlug] ?? GENERIC_FIELDS;
}

const normalize = (header: string) =>
  header
    .replace(/^﻿/, "")
    .toLowerCase()
    .replace(/[()[\]{}]/g, " ")
    .replace(/[_\-./]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export interface FieldProposal {
  targetField: string | null;
  confident: boolean;
}

/**
 * Proposes a field for each header. Exact synonym matches win, then whole-word
 * containment; each field is used at most once so two columns never silently
 * land on the same field. Anything unsure is left for the user to confirm.
 */
export function proposeMappings(headers: readonly string[], fields: readonly TargetField[]): FieldProposal[] {
  const used = new Set<string>();
  const normalizedSynonyms = fields.map((field) => ({ field, syn: field.synonyms.map(normalize) }));
  const pick = (h: string, exact: boolean): FieldProposal | null => {
    for (const { field, syn } of normalizedSynonyms) {
      if (used.has(field.key)) continue;
      const hit = exact
        ? syn.includes(h)
        : syn.some((s) => s.length >= 3 && (` ${h} `.includes(` ${s} `) || ` ${s} `.includes(` ${h} `)));
      if (hit) {
        const unsure = field.ambiguous?.some((a) => normalize(a) === h) ?? false;
        return { targetField: field.key, confident: exact && !unsure };
      }
    }
    return null;
  };
  const out: FieldProposal[] = headers.map(() => ({ targetField: null, confident: false }));
  // Two passes so exact matches claim their fields before fuzzy ones.
  for (const exact of [true, false]) {
    headers.forEach((raw, i) => {
      if (out[i].targetField) return;
      const proposal = pick(normalize(raw), exact);
      if (proposal?.targetField) {
        used.add(proposal.targetField);
        out[i] = proposal;
      }
    });
  }
  return out;
}

/** Currency from a currency column or symbols in the sample values; INR otherwise. */
export function detectCurrency(headers: readonly string[], rows: readonly string[][]): "INR" | "USD" | "EUR" {
  const col = headers.findIndex((h) => ["currency", "curr", "ccy"].includes(normalize(h)));
  const votes = { INR: 0, USD: 0, EUR: 0 };
  for (const row of rows.slice(0, 50)) {
    const cells = col >= 0 ? [row[col] ?? ""] : row;
    for (const cell of cells) {
      const v = cell.toUpperCase();
      if (v.includes("USD") || v.includes("$")) votes.USD += 1;
      else if (v.includes("EUR") || v.includes("€")) votes.EUR += 1;
      else if (v.includes("INR") || v.includes("₹") || v.includes("RS.")) votes.INR += 1;
    }
  }
  const [best, count] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? (best as "INR" | "USD" | "EUR") : "INR";
}

/** For a mixed catalog row, which kind it is (from an item-type column), if known. */
export function rowCatalogKind(value: string | undefined): CatalogKind | null {
  const v = (value ?? "").trim().toLowerCase();
  if (/^(product|goods|item|sku)s?$/.test(v)) return "product";
  if (/^(service|services|labou?r|amc)$/.test(v)) return "service";
  return null;
}

export { ITEM_TYPE_FIELD };

const FRIENDLY_FIELD_LABELS: Readonly<Record<string, string>> = {
  "details.specs": "Specifications",
  "details.conditions": "Operating conditions",
  "details.notes": "Notes",
  "order.moq": "Minimum order quantity",
  "order.lead_time_days": "Lead time",
  "price.dealer_net": "Unit price",
  "price.list_mrp": "List price (MRP)",
  "price.tier_discount_pct": "Tier discount %",
  "price.valid_until": "Price valid until",
  "price.currency": "Currency",
  "stock.available": "Available stock",
  "stock.on_hand": "On-hand stock",
  "stock.reserved": "Reserved stock",
  "stock.location": "Stock location",
  "tax.hsn": "HSN code",
  "tax.sac": "SAC code",
  "tax.hsn_sac": "HSN / SAC code",
  "service.rate": "Service rate",
  "service.billing_basis": "Billing basis",
  "service.duration": "Duration",
  "service.area": "Service area",
  "service.capacity": "Service capacity",
  "service.sla_hours": "Response SLA",
  "service.scope": "Scope of work",
  "service.exclusions": "Exclusions",
  "catalog.price_or_rate": "Price / rate",
  "catalog.stock_or_area": "Stock / service area",
  "catalog.item_type": "Offering type",
};

/** Converts raw canonical or attribute keys into clean human-readable labels. */
export function humanizeFieldKey(
  fieldKey: string | null | undefined,
  fields?: readonly TargetField[],
): string {
  const raw = (fieldKey ?? "").trim();
  if (!raw) return "Detail";
  const matched = fields?.find((fld) => fld.key === raw)?.label;
  if (matched) return matched;
  const lower = raw.toLowerCase();
  if (FRIENDLY_FIELD_LABELS[lower]) return FRIENDLY_FIELD_LABELS[lower];
  for (const list of [PRODUCT_FIELDS, SERVICE_FIELDS, HYBRID_FIELDS, ...Object.values(CATEGORY_FIELDS), GENERIC_FIELDS]) {
    const found = list.find((fld) => fld.key === lower);
    if (found) return found.label;
  }
  const stripped = raw
    .replace(/^attr\./i, "")
    .replace(
      /^(company|clause|brand|faq|offer|service|product|details|playbook|order|stock|price|tax|catalog|record)\./i,
      "",
    );
  const words = stripped
    .replace(/[._]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  if (!words) return "Detail";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Columns an upload must have for its rows to be usable, as groups where any
 * one member is enough (e.g. a product needs a name OR a SKU).
 */
export function requiredFieldGroups(
  categorySlug: KnowledgeCategorySlug,
  businessType: BusinessType | null,
): ReadonlyArray<readonly string[]> {
  switch (categorySlug) {
    case "products-services":
      if (businessType === "product") return [["product.name", "product.sku"]];
      if (businessType === "service") return [["service.name", "service.code"]];
      return [["catalog.name", "catalog.code"]];
    case "coupons-offers":
      return [["offer.code", "offer.title"]];
    case "faqs-playbooks":
      return [["faq.question"], ["faq.answer"]];
    default:
      return [];
  }
}
