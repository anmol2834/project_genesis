"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { apiRequest } from "@/lib/api/client";

export type QuoteTemplateCategory = "product" | "service";

export type TemplateHeaderLayout =
  | "split"
  | "dark-hero"
  | "gradient-banner"
  | "centered-editorial"
  | "left-rail-accent"
  | "top-ribbon"
  | "framed-card"
  | "monogram-luxe"
  | "minimal-hairline"
  | "asymmetric-block";

export type TemplateTableStyle =
  | "accent-header"
  | "striped"
  | "bordered-ledger"
  | "minimal-hairline"
  | "rounded-cards"
  | "dark-header";

export type TemplatePageFrame =
  | "none"
  | "subtle"
  | "border"
  | "top-bar"
  | "dual-bar"
  | "corner-accent";

export type TemplateDensity = "compact" | "comfortable" | "spacious";

export type TemplateStyleTag =
  | "Minimal"
  | "Executive"
  | "Modern"
  | "Luxury"
  | "Bold"
  | "Editorial"
  | "Technical"
  | "Dark Hero"
  | "Compact"
  | "Vibrant";

export type TemplateColorFamily =
  | "slate"
  | "indigo"
  | "emerald"
  | "teal"
  | "amber"
  | "rose"
  | "violet"
  | "navy"
  | "charcoal"
  | "crimson";

export type QuoteSectionType =
  | "header"
  | "meta_bar"
  | "parties"
  | "greeting"
  | "project_scope"
  | "line_items"
  | "totals"
  | "delivery_schedule"
  | "warranty_sla"
  | "notes_terms"
  | "bank_details"
  | "signature"
  | "footer"
  | "custom_text";

export interface TemplateSectionConfig {
  id: string;
  type: QuoteSectionType;
  visible: boolean;
  locked?: boolean;
  title?: string;
  customContent?: string;
  bgColor?: string | null;
  textColor?: string | null;
  accentColor?: string | null;
  fontSizePx?: number | null;
  paddingPx?: number | null;
  alignment?: "left" | "center" | "right";
}

export interface WorkspaceQuoteTemplateSchema {
  id: string;
  name: string;
  category: QuoteTemplateCategory;
  presetId: string;
  styleTag: TemplateStyleTag;
  colorFamily: TemplateColorFamily;
  version: number;
  updatedAt?: string;
  theme: {
    primaryColor: string;
    accentColor: string;
    pageBg: string;
    surfaceBg: string;
    textColor: string;
    mutedColor: string;
    borderColor: string;
    headerTextColor: string;
    fontFamily: string;
    headingFontFamily: string;
    baseFontSizePx: number;
    borderRadiusPx: number;
    density: TemplateDensity;
    headerLayout: TemplateHeaderLayout;
    tableStyle: TemplateTableStyle;
    pageFrame: TemplatePageFrame;
  };
  logo: {
    enabled: boolean;
    alignment: "left" | "center" | "right";
    sizePx: number;
    showCompanyName?: boolean;
  };
  watermark: {
    enabled: boolean;
    mode: "company_name" | "custom_text" | "logo";
    text: string;
    opacity: number;
    angle: number;
    fontSizePx: number;
  };
  termsDefaults?: {
    paymentTerms?: string;
    deliveryTerms?: string;
    warrantyTerms?: string;
    notes?: string;
  };
  taxDefaults?: {
    mode: "prompt_only" | "fixed";
    label: string;
    ratePct: number | null;
    inclusive: boolean;
  };
  labels: {
    documentTitle: string;
    headerSubtitle?: string;
    dateLabel: string;
    refLabel: string;
    billToLabel: string;
    shipToLabel: string;
    itemsHeading: string;
    subtotalLabel: string;
    taxLabel: string;
    grandTotalLabel: string;
    termsHeading: string;
    signatureLabel: string;
    footerNote: string;
  };
  sections: TemplateSectionConfig[];
}

export interface CatalogTemplateSummary {
  id: string;
  name: string;
  category: QuoteTemplateCategory;
  styleTag: TemplateStyleTag;
  colorFamily: TemplateColorFamily;
  headerLayout: TemplateHeaderLayout;
  tableStyle: TemplateTableStyle;
  pageFrame: TemplatePageFrame;
  density: TemplateDensity;
  primaryColor: string;
  accentColor: string;
  pageBg: string;
  surfaceBg: string;
  headerTextColor: string;
  fontFamily: string;
  headingFontFamily: string;
  documentTitle: string;
  watermarkDefault: boolean;
  schema: WorkspaceQuoteTemplateSchema;
}

export interface WorkspaceCompanyInfoFields {
  legalName: string | null;
  taxId: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
}

export type CompanyInfoFieldKey = keyof WorkspaceCompanyInfoFields;

export interface WorkspaceTemplateState {
  hasSelectedTemplate: boolean;
  businessType?: "product" | "service" | "both" | null;
  allowedCategories?: QuoteTemplateCategory[];
  activeTemplate: WorkspaceQuoteTemplateSchema | null;
  companyInfo: WorkspaceCompanyInfoFields;
  lockedCompanyFields: CompanyInfoFieldKey[];
  logo: {
    present: boolean;
    dataUri: string | null;
    widthPx: number | null;
    heightPx: number | null;
  };
  signature?: {
    present: boolean;
    dataUri: string | null;
    widthPx: number | null;
    heightPx: number | null;
  };
}

export interface CatalogPageResponse {
  items: CatalogTemplateSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset: number | null;
  counts: { product: number; service: number; all: number };
  filters: {
    styles: TemplateStyleTag[];
    colors: TemplateColorFamily[];
  };
}

export interface TemplateCatalogFilters {
  category: QuoteTemplateCategory;
  style?: string;
  color?: string;
  q?: string;
  limit?: number;
}

export const templateQueryKeys = {
  state: (workspaceId: string) => ["workspace-template-state", workspaceId] as const,
  catalog: (workspaceId: string, filters: TemplateCatalogFilters) =>
    ["template-catalog", workspaceId, filters.category, filters.style ?? "", filters.color ?? "", filters.q ?? ""] as const,
};

export function fetchTemplateCatalogPage(
  workspaceId: string,
  params: TemplateCatalogFilters & { offset?: number }
): Promise<CatalogPageResponse> {
  const qs = new URLSearchParams();
  qs.set("category", params.category);
  if (params.style && params.style !== "all") qs.set("style", params.style);
  if (params.color && params.color !== "all") qs.set("color", params.color);
  if (params.q?.trim()) qs.set("q", params.q.trim());
  qs.set("offset", String(params.offset ?? 0));
  qs.set("limit", String(params.limit ?? 20));
  return apiRequest<CatalogPageResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/template-catalog?${qs.toString()}`
  );
}

export function fetchTemplateCatalogPreset(
  workspaceId: string,
  presetId: string
): Promise<CatalogTemplateSummary> {
  return apiRequest<CatalogTemplateSummary>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/template-catalog/${encodeURIComponent(presetId)}`
  );
}

export function fetchWorkspaceTemplateState(
  workspaceId: string
): Promise<WorkspaceTemplateState> {
  return apiRequest<WorkspaceTemplateState>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/workspace-template`
  );
}

export function selectWorkspaceTemplatePreset(
  workspaceId: string,
  presetId: string
): Promise<WorkspaceTemplateState> {
  return apiRequest<WorkspaceTemplateState>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/workspace-template/select`,
    {
      method: "POST",
      body: JSON.stringify({ presetId }),
    }
  );
}

export function saveWorkspaceCustomTemplate(
  workspaceId: string,
  payload: {
    schema: WorkspaceQuoteTemplateSchema;
    missingCompanyUpdates?: Partial<WorkspaceCompanyInfoFields>;
  }
): Promise<WorkspaceTemplateState & { syncedCompanyFields: CompanyInfoFieldKey[] }> {
  return apiRequest<WorkspaceTemplateState & { syncedCompanyFields: CompanyInfoFieldKey[] }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/workspace-template`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
}

export function renderWorkspaceTemplateDemo(
  workspaceId: string,
  payload: {
    presetId?: string;
    customSchema?: WorkspaceQuoteTemplateSchema;
    companyPreviewOverrides?: Partial<WorkspaceCompanyInfoFields>;
  }
): Promise<{
  templateId: string;
  templateName: string;
  html: string;
  schema: WorkspaceQuoteTemplateSchema;
}> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/workspace-template/preview`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function uploadWorkspaceBrandLogo(
  workspaceId: string,
  file: File
): Promise<{ id: string; widthPx: number; heightPx: number; dataUri?: string }> {
  const fullDataUri = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
  const commaIdx = fullDataUri.indexOf(",");
  const dataBase64 = commaIdx >= 0 ? fullDataUri.slice(commaIdx + 1) : fullDataUri;
  const res = await apiRequest<{ id: string; widthPx: number; heightPx: number; dataUri?: string }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/logo`,
    {
      method: "POST",
      body: JSON.stringify({ dataBase64 }),
    }
  );
  return { ...res, dataUri: res.dataUri || fullDataUri };
}

export async function uploadWorkspaceBrandSignature(
  workspaceId: string,
  file: File
): Promise<{ id: string; widthPx: number; heightPx: number; dataUri?: string }> {
  const fullDataUri = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read signature image file."));
    reader.readAsDataURL(file);
  });
  const commaIdx = fullDataUri.indexOf(",");
  const dataBase64 = commaIdx >= 0 ? fullDataUri.slice(commaIdx + 1) : fullDataUri;
  const res = await apiRequest<{ id: string; widthPx: number; heightPx: number; dataUri?: string }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/signature`,
    {
      method: "POST",
      body: JSON.stringify({ dataBase64 }),
    }
  );
  return { ...res, dataUri: res.dataUri || fullDataUri };
}

export function removeWorkspaceBrandSignature(
  workspaceId: string
): Promise<{ removed: boolean }> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/signature`,
    { method: "DELETE" }
  );
}

export function useWorkspaceTemplateState(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: templateQueryKeys.state(workspaceId),
    queryFn: () => fetchWorkspaceTemplateState(workspaceId),
    enabled: Boolean(workspaceId) && enabled,
    staleTime: 30_000,
    retry: 2,
  });
}

export function useInfiniteTemplateCatalog(
  workspaceId: string,
  filters: TemplateCatalogFilters,
  enabled = true
) {
  return useInfiniteQuery({
    queryKey: templateQueryKeys.catalog(workspaceId, filters),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      fetchTemplateCatalogPage(workspaceId, {
        ...filters,
        offset: pageParam,
        limit: filters.limit ?? 20,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextOffset != null ? lastPage.nextOffset : undefined,
    enabled: Boolean(workspaceId) && enabled,
    staleTime: 5 * 60_000,
  });
}

export function useSelectTemplatePreset(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (presetId: string) => selectWorkspaceTemplatePreset(workspaceId, presetId),
    onSuccess: (nextState) => {
      qc.setQueryData(templateQueryKeys.state(workspaceId), nextState);
    },
  });
}

export function useSaveCustomTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      schema: WorkspaceQuoteTemplateSchema;
      missingCompanyUpdates?: Partial<WorkspaceCompanyInfoFields>;
    }) => saveWorkspaceCustomTemplate(workspaceId, payload),
    onSuccess: (res) => {
      qc.setQueryData(templateQueryKeys.state(workspaceId), {
        hasSelectedTemplate: res.hasSelectedTemplate,
        businessType: res.businessType,
        allowedCategories: res.allowedCategories,
        activeTemplate: res.activeTemplate,
        companyInfo: res.companyInfo,
        lockedCompanyFields: res.lockedCompanyFields,
        logo: res.logo,
        signature: res.signature,
      } satisfies WorkspaceTemplateState);
      void qc.invalidateQueries({ queryKey: ["commercial"] });
      void qc.invalidateQueries({ queryKey: ["quote-review"] });
      if (res.syncedCompanyFields.length > 0) {
        void qc.invalidateQueries({ queryKey: ["knowledge"] });
      }
    },
  });
}
