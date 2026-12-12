import type { BusinessType } from "@/lib/api/client";
import {
  inferKnowledgeCategory,
  KNOWLEDGE_CATEGORIES,
  looksLikeTaxFile,
  type KnowledgeCategoryMeta,
  type KnowledgeCategorySlug,
} from "@/components/workspace/workspace-data";

/** Lower-case extension including the dot, or "" when there is none. */
export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot).toLowerCase() : "";
}

export function categoryMeta(slug: KnowledgeCategorySlug): KnowledgeCategoryMeta {
  const meta = KNOWLEDGE_CATEGORIES.find((c) => c.slug === slug);
  if (!meta) throw new Error(`Unknown knowledge category ${slug}`);
  return meta;
}

/** Categories that accept file uploads (Company Info is a form, not a file). */
export function uploadableCategories(): KnowledgeCategoryMeta[] {
  return KNOWLEDGE_CATEGORIES.filter((c) => !c.manualOnly && c.acceptedExtensions.length > 0);
}

export function acceptsFile(slug: KnowledgeCategorySlug, fileName: string): boolean {
  return categoryMeta(slug).acceptedExtensions.includes(fileExtension(fileName));
}

/** Every extension some uploadable category accepts, for the file picker. */
export const SMART_UPLOAD_ACCEPT = Array.from(
  new Set(uploadableCategories().flatMap((c) => c.acceptedExtensions)),
).join(",");

const SERVICE_CATALOG_RE = /(rate[\s_-]?card|service|scope|amc|retainer|visit|maintenance|installation|labou?r|man[\s_-]?hour)/;
const PRODUCT_CATALOG_RE = /(price[\s_-]?list|catalog|catalogue|sku|inventory|stock|item|product|bom|spec)/;
const TABULAR = new Set([".csv", ".xlsx", ".xls"]);

export interface FileRoute {
  /** null when the user has to pick a category before the file can be added. */
  categorySlug: KnowledgeCategorySlug | null;
  /** Plain-language reason shown next to the suggestion. */
  reason: string;
  /** false when nothing in the name hinted at a category. */
  confident: boolean;
}

/** Shown when a file looks like tax data: those rules live in the Tax & GST menu. */
export const TAX_FILE_HINT = "Tax, GST & HSN rules go in the Tax & GST menu, not the knowledge base";

/**
 * Suggests where a file belongs from its name, format and the workspace's
 * business type. It only suggests a category that accepts the file; when
 * nothing fits clearly it returns null so the user picks one. The user can
 * override any suggestion before anything is added.
 */
export function routeFile(fileName: string, businessType: BusinessType | null): FileRoute {
  const lower = fileName.toLowerCase();
  const ext = fileExtension(fileName);

  // Spreadsheets that look like a catalog go to the business's catalog.
  if (TABULAR.has(ext)) {
    if (businessType !== "product" && SERVICE_CATALOG_RE.test(lower)) {
      return { categorySlug: "products-services", reason: "Looks like a service rate card", confident: true };
    }
    if (businessType !== "service" && PRODUCT_CATALOG_RE.test(lower)) {
      return { categorySlug: "products-services", reason: "Looks like a product price list", confident: true };
    }
  }

  let slug = inferKnowledgeCategory(fileName);
  // Company Info is entered with a form; a company profile document is brand material.
  if (slug === "company-info") slug = "brand-collateral";
  if (slug && acceptsFile(slug, fileName)) {
    return { categorySlug: slug, reason: `Name matches ${categoryMeta(slug).shortLabel}`, confident: true };
  }
  if (looksLikeTaxFile(fileName)) {
    return { categorySlug: null, reason: TAX_FILE_HINT, confident: false };
  }
  return {
    categorySlug: null,
    reason: slug ? `${categoryMeta(slug).shortLabel} doesn't take ${ext || "this format"}: choose a category` : "Choose a category",
    confident: false,
  };
}

/** Catalog template matching how the company sells, ready to fill in a spreadsheet. */
export function catalogTemplate(businessType: BusinessType | null): { fileName: string; csv: string } {
  switch (businessType) {
    case "product":
      return {
        fileName: "proxipilot-product-catalog-template.csv",
        csv: [
          "sku,product_name,variant,unit,unit_price,currency,moq,stock_qty,lead_time_days,hsn_code,notes",
          "VLV-50-SS,Ball valve 50mm,Stainless steel,piece,2450.00,INR,10,320,7,8481,",
          "VLV-80-CI,Gate valve 80mm,Cast iron,piece,3890.00,INR,5,84,14,8481,Price valid till 31-Mar",
        ].join("\r\n"),
      };
    case "service":
      return {
        fileName: "proxipilot-service-rate-card-template.csv",
        csv: [
          "service_code,service_name,scope,billing_basis,rate,currency,service_area,response_sla_hours,exclusions",
          "SRV-AMC-01,Preventive maintenance visit,Inspection + cleaning + report,per_visit,3500.00,INR,Pune;Mumbai,48,Spares extra",
          "SRV-INS-02,Installation & commissioning,Site install up to 2 days,fixed_milestone,42000.00,INR,Maharashtra,72,Civil work",
        ].join("\r\n"),
      };
    default:
      return {
        fileName: "proxipilot-products-and-services-template.csv",
        csv: [
          "type,code,name,description,unit_or_billing_basis,price_or_rate,currency,stock_or_service_area,notes",
          "product,VLV-50-SS,Ball valve 50mm,Stainless steel,piece,2450.00,INR,320,",
          "service,SRV-INS-02,Installation & commissioning,Site install up to 2 days,fixed_milestone,42000.00,INR,Maharashtra,Civil work extra",
        ].join("\r\n"),
      };
  }
}

/** Starts a browser download of a text file (no network involved). */
export function downloadTextFile(fileName: string, text: string, type = "text/csv;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
