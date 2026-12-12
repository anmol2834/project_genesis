import type { BusinessType } from "@/lib/api/client";

/**
 * Single source of truth for how a workspace's business model changes the
 * product: which catalog it keeps (SKUs vs. service offerings), how the
 * knowledge pages are labelled, and what the dashboard asks for next.
 *
 * The value itself lives on the server (`workspaces.business_type`); this
 * module only describes it. Future ingestion and retrieval should key off the
 * same value, so the server stays the authority.
 */

export const BUSINESS_TYPES: readonly BusinessType[] = ["product", "service", "hybrid"] as const;

export interface BusinessTypeProfile {
  value: BusinessType;
  /** Short label for chips and selects. */
  label: string;
  /** Card title in onboarding. */
  title: string;
  /** One-line description in onboarding and settings. */
  description: string;
  /** Concrete examples help people pick correctly. */
  examples: string;
  /** Name of the main catalog category for this business. */
  catalogLabel: string;
  /** What one catalog entry is called. */
  itemNoun: string;
  itemNounPlural: string;
  /** Short hint under the catalog step of the setup checklist. */
  catalogHint: string;
  /** Description of the catalog category card. */
  catalogDescription: string;
  /** The columns that matter most when uploading a catalog file. */
  keyFields: string[];
  /** Which manual entry form(s) the catalog offers. */
  entryKinds: Array<"product" | "service">;
  /** Optional categories worth suggesting first, in order. */
  suggestedCategories: string[];
  /** Starter questions for the assistant that fit this kind of business. */
  starterPrompts: string[];
}

export const BUSINESS_TYPE_PROFILES: Record<BusinessType, BusinessTypeProfile> = {
  product: {
    value: "product",
    label: "Product-based",
    title: "Product-based company",
    description: "You sell physical or digital goods with SKUs, stock and price lists.",
    examples: "Manufacturers, distributors, wholesalers, retailers, SaaS licences",
    catalogLabel: "Product Catalog",
    itemNoun: "product",
    itemNounPlural: "products",
    catalogHint: "Upload price lists or add SKUs, variants & stock",
    catalogDescription: "SKUs, variants, unit prices, MOQ, stock and lead times.",
    keyFields: ["SKU", "Product name", "Unit price", "Currency", "Stock / MOQ"],
    entryKinds: ["product"],
    suggestedCategories: ["coupons-offers", "policies-sla", "faqs-playbooks", "brand-collateral"],
    starterPrompts: [
      "Find a SKU and its current price in my catalog",
      "Quote 50 units with tier discount and GST",
      "Which items are low on stock or slow-moving?",
    ],
  },
  service: {
    value: "service",
    label: "Service-based",
    title: "Service-based company",
    description: "You sell time, expertise or outcomes: projects, visits, retainers.",
    examples: "Agencies, consultancies, installers, maintenance, IT & professional services",
    catalogLabel: "Service Catalog",
    itemNoun: "service",
    itemNounPlural: "services",
    catalogHint: "Add service offerings with scope, rates & service area",
    catalogDescription: "Service offerings, scope, rate cards, billing basis and service areas.",
    keyFields: ["Service name", "Billing basis", "Rate", "Currency", "Service area"],
    entryKinds: ["service"],
    suggestedCategories: ["policies-sla", "faqs-playbooks", "brand-collateral", "coupons-offers"],
    starterPrompts: [
      "Draft a proposal for a 12-month maintenance contract",
      "Estimate a project quote from my rate card",
      "What does our SLA promise on response times?",
    ],
  },
  hybrid: {
    value: "hybrid",
    label: "Products & services",
    title: "Both products and services",
    description: "You sell goods and also deliver services such as installation or support.",
    examples: "Equipment suppliers with installation, hardware + support contracts",
    catalogLabel: "Products & Services",
    itemNoun: "item",
    itemNounPlural: "products & services",
    catalogHint: "Upload price lists, add SKUs or service offerings",
    catalogDescription: "SKUs and price lists alongside service offerings and rate cards.",
    keyFields: ["SKU or service", "Name", "Price / rate", "Currency", "Unit or billing basis"],
    entryKinds: ["product", "service"],
    suggestedCategories: ["policies-sla", "coupons-offers", "faqs-playbooks", "brand-collateral"],
    starterPrompts: [
      "Quote equipment plus installation for a new site",
      "Bundle products with an annual service plan",
      "Which warranty and service terms apply to this order?",
    ],
  },
};

/** Workspaces created before business types existed fall back to "hybrid" (shows everything). */
export function businessProfile(type: BusinessType | null | undefined): BusinessTypeProfile {
  return BUSINESS_TYPE_PROFILES[type ?? "hybrid"];
}

export function isBusinessType(value: unknown): value is BusinessType {
  return value === "product" || value === "service" || value === "hybrid";
}
