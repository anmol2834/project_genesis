"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Building2,
  Check,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  Lock,
  Maximize2,
  Palette,
  PenTool,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  removeWorkspaceBrandSignature,
  templateQueryKeys,
  uploadWorkspaceBrandLogo,
  uploadWorkspaceBrandSignature,
  useSaveCustomTemplate,
  type CompanyInfoFieldKey,
  type QuoteSectionType,
  type TemplateColorFamily,
  type TemplateDensity,
  type TemplateHeaderLayout,
  type TemplatePageFrame,
  type TemplateSectionConfig,
  type TemplateTableStyle,
  type WorkspaceCompanyInfoFields,
  type WorkspaceQuoteTemplateSchema,
  type WorkspaceTemplateState,
} from "@/lib/quotations/template-api";
import {
  LiveQuoteSheet,
  type LivePreviewSellerContext,
} from "@/lib/quotations/template-renderer";
import { describeApiError } from "@/lib/api/errors";
import styles from "./TemplateGallery.module.scss";

type CustomizerTab = "colors" | "layout" | "sections" | "brand" | "company";

const PROTECTED_CORE_TYPES = new Set<QuoteSectionType>([
  "meta_bar",
  "parties",
  "line_items",
  "totals",
  "signature",
]);

const EDITABLE_STANDARD_TYPES = new Set<QuoteSectionType>([
  "header",
  "notes_terms",
  "footer",
]);

const OPTIONAL_SECTION_TYPES = new Set<QuoteSectionType>([
  "greeting",
  "project_scope",
  "delivery_schedule",
  "warranty_sla",
  "bank_details",
  "custom_text",
]);

const OPTIONAL_SECTION_LABELS: Record<string, string> = {
  greeting: "Opening Message",
  project_scope: "Project Scope",
  delivery_schedule: "Delivery & Dispatch",
  warranty_sla: "Warranty & SLA",
  bank_details: "Bank & Remittance Details",
  custom_text: "Custom Info Section",
};

const PROTECTED_CORE_LABELS: Array<{ type: QuoteSectionType; label: string; note?: string }> = [
  { type: "meta_bar", label: "Reference & Date Bar" },
  { type: "parties", label: "Bill To / Ship To" },
  { type: "line_items", label: "Items & Pricing Table", note: "Discount appears only when requested in prompt" },
  { type: "totals", label: "Totals & Grand Total", note: "Discount row appears only when requested in prompt" },
  { type: "signature", label: "Authorized Signatory", note: "Shows uploaded E-Sign automatically" },
];

const ADDABLE_USER_SECTIONS: Array<{
  type: QuoteSectionType;
  label: string;
  defaultTitle: string;
  defaultContent: string;
}> = [
  {
    type: "project_scope",
    label: "Project Scope",
    defaultTitle: "Scope of Supply & Execution",
    defaultContent:
      "Complete supply, configuration, and quality verification per approved specifications.",
  },
  {
    type: "delivery_schedule",
    label: "Delivery Schedule",
    defaultTitle: "Delivery & Dispatch Timeline",
    defaultContent:
      "Standard dispatch within 7–10 business days upon receipt of confirmed purchase order.",
  },
  {
    type: "warranty_sla",
    label: "Warranty & SLA",
    defaultTitle: "Warranty & Service Commitment",
    defaultContent:
      "12-month standard manufacturer warranty covering workmanship and material defects.",
  },
  {
    type: "bank_details",
    label: "Bank Details",
    defaultTitle: "Bank & Remittance Details",
    defaultContent:
      "Beneficiary Name · Bank Name · Account No. · IFSC / SWIFT Code",
  },
  {
    type: "custom_text",
    label: "Custom Info Section",
    defaultTitle: "Additional Information",
    defaultContent:
      "Add certifications, support contact info, or special commercial notes here.",
  },
];

const QUICK_PALETTES: ReadonlyArray<{
  name: string;
  family: TemplateColorFamily;
  primary: string;
  accent: string;
  surface: string;
  border: string;
}> = [
  { name: "Obsidian", family: "slate", primary: "#0f172a", accent: "#334155", surface: "#f8fafc", border: "#e2e8f0" },
  { name: "Indigo", family: "indigo", primary: "#312e81", accent: "#4f46e5", surface: "#eef2ff", border: "#c7d2fe" },
  { name: "Emerald", family: "emerald", primary: "#064e3b", accent: "#059669", surface: "#ecfdf5", border: "#a7f3d0" },
  { name: "Oceanic", family: "teal", primary: "#164e63", accent: "#0891b2", surface: "#ecfeff", border: "#a5f3fc" },
  { name: "Amber", family: "amber", primary: "#78350f", accent: "#d97706", surface: "#fffbeb", border: "#fde68a" },
  { name: "Rose", family: "rose", primary: "#881337", accent: "#e11d48", surface: "#fff1f2", border: "#fecdd3" },
  { name: "Violet", family: "violet", primary: "#4c1d95", accent: "#7c3aed", surface: "#f5f3ff", border: "#ddd6fe" },
  { name: "Navy", family: "navy", primary: "#0c2340", accent: "#1d4ed8", surface: "#f0f5fa", border: "#cbd5e1" },
  { name: "Gold Luxe", family: "charcoal", primary: "#18181b", accent: "#ca8a04", surface: "#fafafa", border: "#e4e4e7" },
  { name: "Crimson", family: "crimson", primary: "#7f1d1d", accent: "#dc2626", surface: "#fef2f2", border: "#fecaca" },
];

const FONT_PAIRINGS = [
  { label: "Inter Clean", body: "'Inter', 'Segoe UI', system-ui, sans-serif", heading: "'Inter', 'Segoe UI', system-ui, sans-serif" },
  { label: "Plus Jakarta Modern", body: "'Plus Jakarta Sans', 'Segoe UI', sans-serif", heading: "'Plus Jakarta Sans', 'Segoe UI', sans-serif" },
  { label: "Editorial Serif + Sans", body: "'Inter', system-ui, sans-serif", heading: "'Georgia', 'Times New Roman', serif" },
  { label: "Technical Mono-Head", body: "'Inter', 'Segoe UI', sans-serif", heading: "'SF Mono', 'Segoe UI', ui-monospace, monospace" },
  { label: "Classic Georgia", body: "'Georgia', serif", heading: "'Georgia', serif" },
];

const HEADER_LAYOUTS: Array<{ value: TemplateHeaderLayout; label: string }> = [
  { value: "split", label: "Split Classic" },
  { value: "dark-hero", label: "Dark Hero" },
  { value: "gradient-banner", label: "Gradient Banner" },
  { value: "centered-editorial", label: "Centered" },
  { value: "left-rail-accent", label: "Left Accent" },
  { value: "top-ribbon", label: "Top Ribbon" },
  { value: "framed-card", label: "Framed Card" },
  { value: "monogram-luxe", label: "Monogram Luxe" },
  { value: "minimal-hairline", label: "Minimal Line" },
  { value: "asymmetric-block", label: "Asymmetric" },
];

const TABLE_STYLES: Array<{ value: TemplateTableStyle; label: string }> = [
  { value: "accent-header", label: "Accent Header" },
  { value: "dark-header", label: "Dark Header" },
  { value: "striped", label: "Striped Rows" },
  { value: "bordered-ledger", label: "Bordered Ledger" },
  { value: "minimal-hairline", label: "Minimal Hairline" },
  { value: "rounded-cards", label: "Soft Cards" },
];

const PAGE_FRAMES: Array<{ value: TemplatePageFrame; label: string }> = [
  { value: "none", label: "Clean Full-Bleed" },
  { value: "top-bar", label: "Top Accent Bar" },
  { value: "dual-bar", label: "Top & Bottom Bar" },
  { value: "subtle", label: "Subtle Frame" },
  { value: "border", label: "Classic Border" },
  { value: "corner-accent", label: "Executive Frame" },
];

const COMPANY_FIELDS_META: Array<{
  key: CompanyInfoFieldKey;
  label: string;
  placeholder: string;
}> = [
  { key: "legalName", label: "Company Legal Name", placeholder: "Acme Industries Pvt. Ltd." },
  { key: "taxId", label: "GSTIN / Tax ID", placeholder: "27AABCU9603R1ZM" },
  { key: "address", label: "Registered Address", placeholder: "Office / Building, Street, City, PIN" },
  { key: "phone", label: "Business Phone", placeholder: "+91 98765 43210" },
  { key: "email", label: "Billing / Sales Email", placeholder: "sales@company.com" },
  { key: "website", label: "Website", placeholder: "https://company.com" },
];

interface StoredLocalCustomizerDraft {
  schema: WorkspaceQuoteTemplateSchema;
  companyDraft: Partial<WorkspaceCompanyInfoFields>;
  serverVersion?: number;
  savedAt: number;
}

function readLocalDraft(
  storageKey: string,
  serverVersion?: number,
  serverUpdatedAt?: string
): StoredLocalCustomizerDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLocalCustomizerDraft;
    if (parsed?.schema && parsed.schema.theme && Array.isArray(parsed.schema.sections)) {
      // Never let an older local draft clobber a newer saved server version!
      if (
        typeof serverVersion === "number" &&
        typeof parsed.serverVersion === "number" &&
        serverVersion > parsed.serverVersion
      ) {
        return null;
      }
      const serverTs = serverUpdatedAt ? Date.parse(serverUpdatedAt) : NaN;
      if (Number.isFinite(serverTs) && typeof parsed.savedAt === "number" && parsed.savedAt <= serverTs) {
        return null;
      }
      return parsed;
    }
  } catch {
    // Ignore corrupted storage
  }
  return null;
}

function normalizeDraftSchema(base: WorkspaceQuoteTemplateSchema): WorkspaceQuoteTemplateSchema {
  const cloned = JSON.parse(JSON.stringify(base)) as WorkspaceQuoteTemplateSchema;
  // Convert legacy company_name watermark mode cleanly to logo
  if (cloned.watermark.mode === "company_name") {
    cloned.watermark.mode = "logo";
  }
  return cloned;
}

export interface TemplateCustomizerModalProps {
  workspaceId: string;
  companyName: string;
  initialSchema: WorkspaceQuoteTemplateSchema;
  templateState: WorkspaceTemplateState | undefined;
  onClose: () => void;
  onSaved: (syncedFields: CompanyInfoFieldKey[]) => void;
  onToast: (msg: string) => void;
  onAssetsUpdated: () => void;
}

/**
 * Focused Brand, Color Palette, Layout, Header/Tax/Terms, Optional Info Sections,
 * Logo/E-Sign & Company Info Customizer.
 * - Core commercial slots (Items, Totals, Parties, Meta Bar, Signatory) stay protected.
 * - Discount is strictly prompt-driven (never hardcoded on templates).
 * - Immediate 0ms visual feedback on logo/e-sign upload, watermark sizing, and every edit.
 */
export function TemplateCustomizerModal({
  workspaceId,
  companyName,
  initialSchema,
  templateState,
  onClose,
  onSaved,
  onToast,
  onAssetsUpdated,
}: TemplateCustomizerModalProps) {
  const queryClient = useQueryClient();
  const storageKey = `proxipilot:tpl-customize:${workspaceId}:${initialSchema.presetId || initialSchema.id}`;
  const [initialLocal] = React.useState<StoredLocalCustomizerDraft | null>(() =>
    readLocalDraft(storageKey, initialSchema.version, initialSchema.updatedAt)
  );

  const [draft, setDraft] = React.useState<WorkspaceQuoteTemplateSchema>(() =>
    normalizeDraftSchema(initialLocal ? initialLocal.schema : initialSchema)
  );
  const [activeTab, setActiveTab] = React.useState<CustomizerTab>("colors");
  const [expandedEditorKey, setExpandedEditorKey] = React.useState<string | null>("std-header");
  const [highlightedSectionId, setHighlightedSectionId] = React.useState<string | null>(null);
  const [mobilePane, setMobilePane] = React.useState<"tools" | "canvas">("tools");
  const [manualZoom, setManualZoom] = React.useState<number | null>(null);
  const [fitZoom, setFitZoom] = React.useState(0.9);
  const [artboardHeight, setArtboardHeight] = React.useState(1123);
  const [uploadingLogo, setUploadingLogo] = React.useState(false);
  const [uploadingSignature, setUploadingSignature] = React.useState(false);

  // Instant optimistic URIs so newly uploaded Logo & E-Sign render at 0ms immediately
  const [localLogoUri, setLocalLogoUri] = React.useState<string | null | undefined>(undefined);
  const [localSignatureUri, setLocalSignatureUri] = React.useState<string | null | undefined>(undefined);

  const effectiveLogoUri =
    localLogoUri !== undefined ? localLogoUri : (templateState?.logo.dataUri ?? null);
  const effectiveSignatureUri =
    localSignatureUri !== undefined ? localSignatureUri : (templateState?.signature?.dataUri ?? null);

  const legalNameLocked = Boolean(templateState?.companyInfo.legalName?.trim());

  const [companyDraft, setCompanyDraft] = React.useState<Partial<WorkspaceCompanyInfoFields>>(
    () => ({
      legalName: initialLocal?.companyDraft?.legalName ?? templateState?.companyInfo.legalName ?? "",
      taxId: initialLocal?.companyDraft?.taxId ?? templateState?.companyInfo.taxId ?? "",
      address: initialLocal?.companyDraft?.address ?? templateState?.companyInfo.address ?? "",
      phone: initialLocal?.companyDraft?.phone ?? templateState?.companyInfo.phone ?? "",
      email: initialLocal?.companyDraft?.email ?? templateState?.companyInfo.email ?? "",
      website: initialLocal?.companyDraft?.website ?? templateState?.companyInfo.website ?? "",
    })
  );

  const saveMutation = useSaveCustomTemplate(workspaceId);
  const logoInputRef = React.useRef<HTMLInputElement>(null);
  const signatureInputRef = React.useRef<HTMLInputElement>(null);
  const sectionSeqRef = React.useRef(1);
  const canvasViewportRef = React.useRef<HTMLDivElement>(null);
  const artboardRef = React.useRef<HTMLDivElement>(null);
  const isFirstMountRef = React.useRef(true);
  const autoSaveTimerRef = React.useRef<number | null>(null);
  const savedOrClosingRef = React.useRef(false);

  const isService = draft.category === "service";

  // Silent localStorage auto-draft (zero backend calls until Save Changes!)
  React.useEffect(() => {
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false;
      return;
    }
    if (savedOrClosingRef.current) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (savedOrClosingRef.current) return;
      try {
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({
            schema: draft,
            companyDraft,
            serverVersion: initialSchema.version ?? 1,
            savedAt: Date.now(),
          })
        );
      } catch {
        // ignore quota errors
      }
    }, 120);
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [companyDraft, draft, initialSchema.version, storageKey]);

  // Smoothly scroll right-side preview to the section being edited
  React.useEffect(() => {
    if (!highlightedSectionId) return;
    const viewport = canvasViewportRef.current;
    if (!viewport) return;
    const raf = window.requestAnimationFrame(() => {
      const target = viewport.querySelector<HTMLElement>(
        `[data-studio-section-id="${CSS.escape(highlightedSectionId)}"]`
      );
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [highlightedSectionId]);

  React.useEffect(() => {
    const el = canvasViewportRef.current;
    if (!el) return;
    const computeFit = () => {
      const pad = window.innerWidth <= 640 ? 20 : 48;
      const availW = Math.max(240, el.clientWidth - pad);
      setFitZoom(Math.min(1.0, Math.max(0.32, +(availW / 794).toFixed(3))));
    };
    computeFit();
    const ro = new ResizeObserver(computeFit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mobilePane]);

  React.useEffect(() => {
    const node = artboardRef.current;
    if (!node) return;
    const measure = () => {
      if (node.scrollHeight > 200) setArtboardHeight(node.scrollHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [draft, effectiveSignatureUri, effectiveLogoUri]);

  const effectiveZoom = manualZoom ?? fitZoom;

  const liveSellerContext = React.useMemo<LivePreviewSellerContext>(() => {
    const base = templateState?.companyInfo ?? {
      legalName: companyName,
      taxId: null,
      address: null,
      phone: null,
      email: null,
      website: null,
    };
    return {
      companyInfo: {
        legalName: legalNameLocked ? base.legalName : companyDraft.legalName?.trim() || base.legalName,
        taxId: companyDraft.taxId?.trim() || null,
        address: companyDraft.address?.trim() || null,
        phone: companyDraft.phone?.trim() || null,
        email: companyDraft.email?.trim() || null,
        website: companyDraft.website?.trim() || null,
      },
      logoDataUri: effectiveLogoUri,
      signatureDataUri: effectiveSignatureUri,
      fallbackCompanyName: companyName,
    };
  }, [companyDraft, companyName, effectiveLogoUri, effectiveSignatureUri, legalNameLocked, templateState]);

  // ALL optional sections present on this template (visible OR hidden) so nothing is ever missing!
  const allOptionalSections = React.useMemo(
    () => draft.sections.filter((s) => OPTIONAL_SECTION_TYPES.has(s.type)),
    [draft.sections]
  );

  const sectionIdByType = React.useCallback(
    (type: QuoteSectionType): string | null =>
      draft.sections.find((s) => s.type === type)?.id ?? null,
    [draft.sections]
  );

  const focusStandardEditor = (key: string, secType: QuoteSectionType) => {
    const next = expandedEditorKey === key ? null : key;
    setExpandedEditorKey(next);
    setHighlightedSectionId(next ? sectionIdByType(secType) : null);
  };

  const updateTheme = <K extends keyof WorkspaceQuoteTemplateSchema["theme"]>(
    key: K,
    val: WorkspaceQuoteTemplateSchema["theme"][K]
  ) => {
    setDraft((prev) => ({
      ...prev,
      theme: { ...prev.theme, [key]: val },
    }));
  };

  const updateTermsDefaults = (
    patch: NonNullable<WorkspaceQuoteTemplateSchema["termsDefaults"]>
  ) => {
    setDraft((prev) => ({
      ...prev,
      termsDefaults: {
        paymentTerms:
          prev.termsDefaults?.paymentTerms ??
          (isService
            ? "40% mobilization advance, 60% on milestone sign-off."
            : "50% advance with PO, 50% prior to dispatch."),
        deliveryTerms:
          prev.termsDefaults?.deliveryTerms ??
          (isService
            ? "Kickoff within 5 business days of sign-off."
            : "Dispatch within 7–10 business days across India."),
        warrantyTerms:
          prev.termsDefaults?.warrantyTerms ??
          (isService
            ? "90-day post-go-live defect remediation included."
            : "12-month standard manufacturer warranty."),
        notes: prev.termsDefaults?.notes ?? "",
        ...patch,
      },
    }));
  };

  const updateTaxDefaults = (
    patch: Partial<NonNullable<WorkspaceQuoteTemplateSchema["taxDefaults"]>>
  ) => {
    setDraft((prev) => ({
      ...prev,
      taxDefaults: {
        mode: prev.taxDefaults?.mode ?? "prompt_only",
        label: prev.taxDefaults?.label ?? "GST (18%)",
        ratePct: prev.taxDefaults?.ratePct ?? 18,
        inclusive: prev.taxDefaults?.inclusive ?? false,
        ...patch,
      },
    }));
  };

  const updateOptionalSection = (id: string, patch: Partial<TemplateSectionConfig>) => {
    setDraft((prev) => ({
      ...prev,
      sections: prev.sections.map((s) =>
        s.id === id && OPTIONAL_SECTION_TYPES.has(s.type) ? { ...s, ...patch } : s
      ),
    }));
  };

  const addUserInfoSection = (spec: (typeof ADDABLE_USER_SECTIONS)[number]) => {
    sectionSeqRef.current += 1;
    const newId = `sec-${spec.type}-${sectionSeqRef.current}`;
    const nextSec: TemplateSectionConfig = {
      id: newId,
      type: spec.type,
      visible: true,
      locked: false,
      title: spec.defaultTitle,
      customContent: spec.defaultContent,
    };
    setDraft((prev) => {
      const sigIdx = prev.sections.findIndex((s) => s.type === "signature" || s.type === "footer");
      const next = [...prev.sections];
      if (sigIdx >= 0) next.splice(sigIdx, 0, nextSec);
      else next.push(nextSec);
      return { ...prev, sections: next };
    });
    setExpandedEditorKey(newId);
    setHighlightedSectionId(newId);
  };

  const removeOptionalSection = (sec: TemplateSectionConfig) => {
    if (!OPTIONAL_SECTION_TYPES.has(sec.type)) return;
    setDraft((prev) => ({
      ...prev,
      sections: prev.sections.filter((s) => s.id !== sec.id),
    }));
    if (expandedEditorKey === sec.id) setExpandedEditorKey(null);
    if (highlightedSectionId === sec.id) setHighlightedSectionId(null);
  };

  const moveOptionalSection = (secId: string, delta: -1 | 1) => {
    setDraft((prev) => {
      const idx = prev.sections.findIndex((s) => s.id === secId);
      if (idx < 0 || !OPTIONAL_SECTION_TYPES.has(prev.sections[idx]!.type)) return prev;
      const target = idx + delta;
      if (target <= 0 || target >= prev.sections.length) return prev;
      const next = [...prev.sections];
      const [item] = next.splice(idx, 1);
      if (!item) return prev;
      next.splice(target, 0, item);
      return { ...prev, sections: next };
    });
  };

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingLogo(true);
    try {
      const uploaded = await uploadWorkspaceBrandLogo(workspaceId, file);
      if (uploaded.dataUri) {
        setLocalLogoUri(uploaded.dataUri);
        queryClient.setQueryData<WorkspaceTemplateState | undefined>(
          templateQueryKeys.state(workspaceId),
          (old) =>
            old
              ? {
                  ...old,
                  logo: {
                    present: true,
                    dataUri: uploaded.dataUri!,
                    widthPx: uploaded.widthPx,
                    heightPx: uploaded.heightPx,
                  },
                }
              : old
        );
      }
      onAssetsUpdated();
      setDraft((prev) => ({ ...prev, logo: { ...prev.logo, enabled: true } }));
      onToast("Company logo updated");
    } catch (err) {
      onToast(describeApiError(err, "Could not upload logo"));
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSignatureFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingSignature(true);
    try {
      const uploaded = await uploadWorkspaceBrandSignature(workspaceId, file);
      if (uploaded.dataUri) {
        setLocalSignatureUri(uploaded.dataUri);
        queryClient.setQueryData<WorkspaceTemplateState | undefined>(
          templateQueryKeys.state(workspaceId),
          (old) =>
            old
              ? {
                  ...old,
                  signature: {
                    present: true,
                    dataUri: uploaded.dataUri!,
                    widthPx: uploaded.widthPx,
                    heightPx: uploaded.heightPx,
                  },
                }
              : old
        );
      }
      onAssetsUpdated();
      // Scroll preview smoothly down to the Authorized Signatory section so user sees their e-sign immediately!
      const sigSecId = sectionIdByType("signature");
      if (sigSecId) setHighlightedSectionId(sigSecId);
      onToast("Authorized signature / e-sign uploaded");
    } catch (err) {
      onToast(describeApiError(err, "Could not upload signature"));
    } finally {
      setUploadingSignature(false);
    }
  };

  const handleRemoveSignature = async () => {
    setUploadingSignature(true);
    try {
      await removeWorkspaceBrandSignature(workspaceId);
      setLocalSignatureUri(null);
      queryClient.setQueryData<WorkspaceTemplateState | undefined>(
        templateQueryKeys.state(workspaceId),
        (old) =>
          old
            ? {
                ...old,
                signature: { present: false, dataUri: null, widthPx: null, heightPx: null },
              }
            : old
      );
      onAssetsUpdated();
      onToast("Authorized signature removed");
    } catch (err) {
      onToast(describeApiError(err, "Could not remove signature"));
    } finally {
      setUploadingSignature(false);
    }
  };

  const handleSave = async () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const companyUpdates: Partial<WorkspaceCompanyInfoFields> = {};
    for (const meta of COMPANY_FIELDS_META) {
      if (meta.key === "legalName" && legalNameLocked) continue;
      const val = companyDraft[meta.key]?.trim();
      if (val) companyUpdates[meta.key] = val;
    }
    try {
      const res = await saveMutation.mutateAsync({
        schema: draft,
        missingCompanyUpdates: Object.keys(companyUpdates).length > 0 ? companyUpdates : undefined,
      });
      savedOrClosingRef.current = true;
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
      onSaved(res.syncedCompanyFields);
    } catch (err) {
      onToast(describeApiError(err, "Could not save customization"));
    }
  };

  const handleReset = () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    setDraft(normalizeDraftSchema(initialSchema));
    setCompanyDraft({
      legalName: templateState?.companyInfo.legalName ?? "",
      taxId: templateState?.companyInfo.taxId ?? "",
      address: templateState?.companyInfo.address ?? "",
      phone: templateState?.companyInfo.phone ?? "",
      email: templateState?.companyInfo.email ?? "",
      website: templateState?.companyInfo.website ?? "",
    });
    setHighlightedSectionId(null);
    onToast("Reset to saved template settings");
  };

  const currentTax = draft.taxDefaults ?? {
    mode: "prompt_only" as const,
    label: "GST (18%)",
    ratePct: 18,
    inclusive: false,
  };

  const termsSec = draft.sections.find((s) => s.type === "notes_terms");
  const footerSec = draft.sections.find((s) => s.type === "footer");

  const content = (
    <div
      className={styles.studioBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label="Brand & Template Customization"
    >
      <div className={styles.studioModal}>
        {/* Clean Minimal Header */}
        <header className={styles.modalHeader}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: "rgba(99, 102, 241, 0.14)",
                color: "#4f46e5",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <SlidersHorizontal size={16} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "var(--text-primary)" }}>
                Brand &amp; Template Settings · {draft.name}
              </div>
              <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
                Customize palette, layout, header, tax, terms, logo, e-sign, company info &amp; extra sections
              </div>
            </div>
          </div>

          <div className={styles.mobileModeSwitch} role="tablist" aria-label="View mode">
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "tools"}
              onClick={() => setMobilePane("tools")}
              className={`${styles.mobileModeBtn} ${mobilePane === "tools" ? styles.mobileModeBtnActive : ""}`}
            >
              Settings
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "canvas"}
              onClick={() => setMobilePane("canvas")}
              className={`${styles.mobileModeBtn} ${mobilePane === "canvas" ? styles.mobileModeBtnActive : ""}`}
            >
              Live Preview
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" onClick={handleReset} className={styles.ghostBtn}>
              <RotateCcw size={14} />
              <span>Reset</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saveMutation.isPending}
              className={styles.primaryBtn}
            >
              <Save size={14} />
              <span>{saveMutation.isPending ? "Saving…" : "Save Changes"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className={styles.ghostBtn}
              aria-label="Close customizer"
              style={{ padding: 7 }}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Main 3-Pane Responsive Workspace */}
        <div className={styles.studioWorkspace}>
          <nav
            className={`${styles.studioIconRail} ${mobilePane === "canvas" ? styles.mobileHidden : ""}`}
            aria-label="Customization tabs"
          >
            {(
              [
                { id: "colors", icon: Palette, label: "Colors" },
                { id: "layout", icon: LayoutTemplate, label: "Layout" },
                { id: "sections", icon: Layers, label: "Sections" },
                { id: "brand", icon: ImageIcon, label: "Brand" },
                { id: "company", icon: Building2, label: "Company" },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`${styles.railBtn} ${activeTab === tab.id ? styles.railBtnActive : ""}`}
                >
                  <Icon size={18} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Left Inspector Panel */}
          <aside className={`${styles.studioPanel} ${mobilePane === "canvas" ? styles.mobileHidden : ""}`}>
            {activeTab === "colors" ? (
              <>
                <div>
                  <h3 className={styles.panelGroupTitle}>Quotation Color Palette</h3>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
                    {QUICK_PALETTES.map((pal) => (
                      <button
                        key={pal.name}
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            colorFamily: pal.family,
                            theme: {
                              ...prev.theme,
                              primaryColor: pal.primary,
                              accentColor: pal.accent,
                              surfaceBg: pal.surface,
                              borderColor: pal.border,
                            },
                          }))
                        }
                        className={styles.ghostBtn}
                        style={{ justifyContent: "flex-start", padding: "7px 9px" }}
                      >
                        <span
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: 999,
                            background: `linear-gradient(135deg, ${pal.primary}, ${pal.accent})`,
                            flexShrink: 0,
                          }}
                        />
                        <span>{pal.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Custom Colors</h3>
                  <div className={styles.fieldGrid}>
                    {(
                      [
                        { key: "primaryColor", label: "Primary" },
                        { key: "accentColor", label: "Accent" },
                        { key: "pageBg", label: "Page BG" },
                        { key: "surfaceBg", label: "Card Surface" },
                        { key: "textColor", label: "Body Text" },
                        { key: "borderColor", label: "Borders" },
                      ] as const
                    ).map((c) => (
                      <label key={c.key} className={styles.fieldLabel}>
                        {c.label}
                        <div className={styles.colorInputRow}>
                          <input
                            type="color"
                            value={draft.theme[c.key]}
                            onChange={(e) => updateTheme(c.key, e.target.value)}
                          />
                          <span>{draft.theme[c.key]}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "layout" ? (
              <>
                <div>
                  <h3 className={styles.panelGroupTitle}>Header Layout</h3>
                  <div className={styles.fieldGrid}>
                    {HEADER_LAYOUTS.map((hl) => (
                      <button
                        key={hl.value}
                        type="button"
                        onClick={() => updateTheme("headerLayout", hl.value)}
                        className={styles.ghostBtn}
                        style={{
                          justifyContent: "space-between",
                          borderColor: draft.theme.headerLayout === hl.value ? "#4f46e5" : undefined,
                          background: draft.theme.headerLayout === hl.value ? "rgba(99, 102, 241, 0.08)" : undefined,
                        }}
                      >
                        <span>{hl.label}</span>
                        {draft.theme.headerLayout === hl.value ? <Check size={12} color="#4f46e5" /> : null}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Table Style</h3>
                  <div className={styles.fieldGrid}>
                    {TABLE_STYLES.map((ts) => (
                      <button
                        key={ts.value}
                        type="button"
                        onClick={() => updateTheme("tableStyle", ts.value)}
                        className={styles.ghostBtn}
                        style={{
                          justifyContent: "space-between",
                          borderColor: draft.theme.tableStyle === ts.value ? "#4f46e5" : undefined,
                          background: draft.theme.tableStyle === ts.value ? "rgba(99, 102, 241, 0.08)" : undefined,
                        }}
                      >
                        <span>{ts.label}</span>
                        {draft.theme.tableStyle === ts.value ? <Check size={12} color="#4f46e5" /> : null}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Page Frame</h3>
                  <div className={styles.fieldGrid}>
                    {PAGE_FRAMES.map((pf) => (
                      <button
                        key={pf.value}
                        type="button"
                        onClick={() => updateTheme("pageFrame", pf.value)}
                        className={styles.ghostBtn}
                        style={{
                          justifyContent: "space-between",
                          borderColor: draft.theme.pageFrame === pf.value ? "#4f46e5" : undefined,
                        }}
                      >
                        <span>{pf.label}</span>
                        {draft.theme.pageFrame === pf.value ? <Check size={12} color="#4f46e5" /> : null}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Typography &amp; Density</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <label className={styles.fieldLabel}>
                      Font Pairing
                      <select
                        className={styles.textInput}
                        value={draft.theme.headingFontFamily}
                        onChange={(e) => {
                          const match = FONT_PAIRINGS.find((f) => f.heading === e.target.value);
                          if (match) {
                            setDraft((prev) => ({
                              ...prev,
                              theme: {
                                ...prev.theme,
                                fontFamily: match.body,
                                headingFontFamily: match.heading,
                              },
                            }));
                          }
                        }}
                      >
                        {FONT_PAIRINGS.map((fp) => (
                          <option key={fp.label} value={fp.heading}>
                            {fp.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className={styles.fieldGrid}>
                      <label className={styles.fieldLabel}>
                        Base Size ({draft.theme.baseFontSizePx}px)
                        <input
                          type="range"
                          min={9}
                          max={14}
                          step={0.5}
                          value={draft.theme.baseFontSizePx}
                          onChange={(e) => updateTheme("baseFontSizePx", Number(e.target.value))}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        Radius ({draft.theme.borderRadiusPx}px)
                        <input
                          type="range"
                          min={0}
                          max={18}
                          value={draft.theme.borderRadiusPx}
                          onChange={(e) => updateTheme("borderRadiusPx", Number(e.target.value))}
                        />
                      </label>
                    </div>

                    <label className={styles.fieldLabel}>
                      Spacing Density
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5 }}>
                        {(["compact", "comfortable", "spacious"] as TemplateDensity[]).map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => updateTheme("density", d)}
                            className={styles.ghostBtn}
                            style={{
                              justifyContent: "center",
                              textTransform: "capitalize",
                              borderColor: draft.theme.density === d ? "#4f46e5" : undefined,
                            }}
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    </label>
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "sections" ? (
              <>
                {/* Editable Quotation Sections: Header, Tax, Terms & Conditions, Footer */}
                <div>
                  <h3 className={styles.panelGroupTitle}>Editable Quotation Sections</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    {/* 1. Header Section */}
                    <div
                      className={`${styles.sectionRow} ${
                        expandedEditorKey === "std-header" ? styles.sectionRowActive : ""
                      }`}
                    >
                      <div
                        className={styles.sectionRowHead}
                        onClick={() => focusStandardEditor("std-header", "header")}
                      >
                        <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>Header Section</span>
                        <span className={styles.syncBadge}>Editable</span>
                      </div>
                      {expandedEditorKey === "std-header" ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
                          <label className={styles.fieldLabel}>
                            Document Title
                            <input
                              type="text"
                              className={styles.textInput}
                              value={draft.labels.documentTitle}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  labels: { ...prev.labels, documentTitle: e.target.value },
                                }))
                              }
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Header Tagline / Subtitle (optional)
                            <input
                              type="text"
                              className={styles.textInput}
                              value={draft.labels.headerSubtitle ?? ""}
                              placeholder="Commercial Supply & Fit-Out Order"
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  labels: { ...prev.labels, headerSubtitle: e.target.value },
                                }))
                              }
                            />
                          </label>
                        </div>
                      ) : null}
                    </div>

                    {/* 2. Tax Section (Discount is strictly prompt-only!) */}
                    <div
                      className={`${styles.sectionRow} ${
                        expandedEditorKey === "std-tax" ? styles.sectionRowActive : ""
                      }`}
                    >
                      <div
                        className={styles.sectionRowHead}
                        onClick={() => focusStandardEditor("std-tax", "totals")}
                      >
                        <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>Tax Section</span>
                        <span className={styles.syncBadge}>
                          {currentTax.mode === "fixed" && currentTax.ratePct
                            ? `${currentTax.ratePct}%`
                            : "Prompt-Driven"}
                        </span>
                      </div>
                      {expandedEditorKey === "std-tax" ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
                          <label className={styles.fieldLabel}>
                            Default Tax Behavior
                            <select
                              className={styles.textInput}
                              value={currentTax.mode}
                              onChange={(e) =>
                                updateTaxDefaults({
                                  mode: e.target.value as "prompt_only" | "fixed",
                                })
                              }
                            >
                              <option value="prompt_only">Only add tax when requested in prompt</option>
                              <option value="fixed">Apply default tax automatically</option>
                            </select>
                          </label>

                          {currentTax.mode === "fixed" ? (
                            <>
                              <div className={styles.fieldGrid}>
                                <label className={styles.fieldLabel}>
                                  Tax Label
                                  <input
                                    type="text"
                                    className={styles.textInput}
                                    value={currentTax.label}
                                    placeholder="GST (18%)"
                                    onChange={(e) => updateTaxDefaults({ label: e.target.value })}
                                  />
                                </label>
                                <label className={styles.fieldLabel}>
                                  Tax Rate (%)
                                  <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    step={0.5}
                                    className={styles.textInput}
                                    value={currentTax.ratePct ?? 18}
                                    onChange={(e) => {
                                      const nextRate = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                                      const prefix = (currentTax.label || "GST").replace(/\s*\([\d.]+%\)\s*$/i, "").trim() || "GST";
                                      updateTaxDefaults({
                                        ratePct: nextRate,
                                        label: `${prefix} (${nextRate}%)`,
                                      });
                                    }}
                                  />
                                </label>
                              </div>
                              <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: "0.74rem", fontWeight: 600 }}>
                                <input
                                  type="checkbox"
                                  checked={currentTax.inclusive}
                                  onChange={(e) =>
                                    updateTaxDefaults({ inclusive: e.target.checked })
                                  }
                                />
                                Prices are tax-inclusive
                              </label>
                            </>
                          ) : null}

                          <p style={{ margin: 0, fontSize: "0.69rem", color: "var(--text-tertiary, #64748b)" }}>
                            Discount is never fixed in the template — it is only added when explicitly requested in your chat prompt. Any tax prompt (&ldquo;add 18% GST&rdquo; / &ldquo;no tax&rdquo;) always overrides defaults.
                          </p>
                        </div>
                      ) : null}
                    </div>

                    {/* 3. Terms & Conditions */}
                    <div
                      className={`${styles.sectionRow} ${
                        expandedEditorKey === "std-terms" ? styles.sectionRowActive : ""
                      }`}
                    >
                      <div
                        className={styles.sectionRowHead}
                        onClick={() => focusStandardEditor("std-terms", "notes_terms")}
                      >
                        <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                          Terms &amp; Conditions
                        </span>
                        <span className={styles.syncBadge}>Editable</span>
                      </div>
                      {expandedEditorKey === "std-terms" ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
                          <label className={styles.fieldLabel}>
                            Section Heading
                            <input
                              type="text"
                              className={styles.textInput}
                              value={termsSec?.title || draft.labels.termsHeading}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraft((prev) => ({
                                  ...prev,
                                  labels: { ...prev.labels, termsHeading: val || "Terms & Conditions" },
                                  sections: prev.sections.map((s) =>
                                    s.type === "notes_terms" ? { ...s, title: val } : s
                                  ),
                                }));
                              }}
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Payment Terms
                            <input
                              type="text"
                              className={styles.textInput}
                              value={
                                draft.termsDefaults?.paymentTerms ??
                                (isService
                                  ? "40% mobilization advance, 60% on milestone sign-off."
                                  : "50% advance with PO, 50% prior to dispatch.")
                              }
                              onChange={(e) => updateTermsDefaults({ paymentTerms: e.target.value })}
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Delivery Terms
                            <input
                              type="text"
                              className={styles.textInput}
                              value={
                                draft.termsDefaults?.deliveryTerms ??
                                (isService
                                  ? "Kickoff within 5 business days of sign-off."
                                  : "Dispatch within 7–10 business days across India.")
                              }
                              onChange={(e) => updateTermsDefaults({ deliveryTerms: e.target.value })}
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Warranty / SLA Terms
                            <input
                              type="text"
                              className={styles.textInput}
                              value={
                                draft.termsDefaults?.warrantyTerms ??
                                (isService
                                  ? "90-day post-go-live defect remediation included."
                                  : "12-month standard manufacturer warranty.")
                              }
                              onChange={(e) => updateTermsDefaults({ warrantyTerms: e.target.value })}
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Additional Terms / Notes
                            <textarea
                              rows={2}
                              className={styles.textInput}
                              value={draft.termsDefaults?.notes ?? termsSec?.customContent ?? ""}
                              placeholder="Optional validity, cancellation, or jurisdiction notes..."
                              onChange={(e) => updateTermsDefaults({ notes: e.target.value })}
                            />
                          </label>
                        </div>
                      ) : null}
                    </div>

                    {/* 4. Footer Note */}
                    <div
                      className={`${styles.sectionRow} ${
                        expandedEditorKey === "std-footer" ? styles.sectionRowActive : ""
                      }`}
                    >
                      <div
                        className={styles.sectionRowHead}
                        onClick={() => focusStandardEditor("std-footer", "footer")}
                      >
                        <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>Footer Note</span>
                        <span className={styles.syncBadge}>Editable</span>
                      </div>
                      {expandedEditorKey === "std-footer" ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
                          <label className={styles.fieldLabel}>
                            Footer Text
                            <input
                              type="text"
                              className={styles.textInput}
                              value={footerSec?.customContent ?? draft.labels.footerNote}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraft((prev) => ({
                                  ...prev,
                                  labels: { ...prev.labels, footerNote: val },
                                  sections: prev.sections.map((s) =>
                                    s.type === "footer" ? { ...s, customContent: val } : s
                                  ),
                                }));
                              }}
                            />
                          </label>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* All Optional & Template Info Sections (Visible + Hidden!) */}
                <div>
                  <h3 className={styles.panelGroupTitle}>
                    Template &amp; Added Info Sections ({allOptionalSections.length})
                  </h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7, marginBottom: 10 }}>
                    {allOptionalSections.map((sec) => {
                      const isExpanded = expandedEditorKey === sec.id;
                      return (
                        <div
                          key={sec.id}
                          className={`${styles.sectionRow} ${isExpanded ? styles.sectionRowActive : ""}`}
                        >
                          <div
                            className={styles.sectionRowHead}
                            onClick={() => {
                              const next = isExpanded ? null : sec.id;
                              setExpandedEditorKey(next);
                              setHighlightedSectionId(next && sec.visible ? sec.id : null);
                            }}
                          >
                            <span
                              style={{
                                fontSize: "0.78rem",
                                fontWeight: 700,
                                opacity: sec.visible ? 1 : 0.5,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {sec.title?.trim() || OPTIONAL_SECTION_LABELS[sec.type] || "Info Section"}
                            </span>
                            <div
                              style={{ display: "flex", alignItems: "center", gap: 3 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  const nextVis = !sec.visible;
                                  updateOptionalSection(sec.id, { visible: nextVis });
                                  if (nextVis) setHighlightedSectionId(sec.id);
                                }}
                                className={styles.ghostBtn}
                                style={{ padding: "3px 5px" }}
                                title={sec.visible ? "Hide section" : "Show section"}
                                aria-label={sec.visible ? "Hide section" : "Show section"}
                              >
                                {sec.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                              </button>
                              <button
                                type="button"
                                onClick={() => moveOptionalSection(sec.id, -1)}
                                className={styles.ghostBtn}
                                style={{ padding: "3px 5px" }}
                                aria-label="Move up"
                              >
                                <ArrowUp size={11} />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveOptionalSection(sec.id, 1)}
                                className={styles.ghostBtn}
                                style={{ padding: "3px 5px" }}
                                aria-label="Move down"
                              >
                                <ArrowDown size={11} />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeOptionalSection(sec)}
                                className={styles.ghostBtn}
                                style={{ padding: "3px 5px", color: "#dc2626" }}
                                aria-label="Remove section"
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </div>

                          {isExpanded ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
                              {sec.type !== "greeting" ? (
                                <label className={styles.fieldLabel}>
                                  Section Title
                                  <input
                                    type="text"
                                    className={styles.textInput}
                                    value={sec.title ?? OPTIONAL_SECTION_LABELS[sec.type] ?? ""}
                                    onChange={(e) =>
                                      updateOptionalSection(sec.id, { title: e.target.value })
                                    }
                                  />
                                </label>
                              ) : null}
                              <label className={styles.fieldLabel}>
                                Content
                                <textarea
                                  rows={3}
                                  className={styles.textInput}
                                  value={sec.customContent ?? ""}
                                  placeholder="Enter section text..."
                                  onChange={(e) =>
                                    updateOptionalSection(sec.id, {
                                      customContent: e.target.value,
                                      visible: true,
                                    })
                                  }
                                />
                              </label>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {ADDABLE_USER_SECTIONS.map((spec) => (
                      <button
                        key={spec.type}
                        type="button"
                        onClick={() => addUserInfoSection(spec)}
                        className={styles.ghostBtn}
                        style={{ fontSize: "0.72rem", padding: "5px 9px" }}
                      >
                        <Plus size={12} />
                        <span>{spec.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Protected Commercial Core */}
                <div>
                  <h3 className={styles.panelGroupTitle}>Protected Commercial Core (AI-Bound)</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    {PROTECTED_CORE_LABELS.map((item) => (
                      <div
                        key={item.type}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          padding: "7px 10px",
                          borderRadius: 9,
                          background: "var(--surface-sheet-muted, #f8fafc)",
                          border: "1px solid var(--border-subtle, #e2e8f0)",
                          fontSize: "0.75rem",
                          color: "var(--text-secondary, #475569)",
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>{item.label}</div>
                          {item.note ? (
                            <div style={{ fontSize: "0.66rem", color: "var(--text-tertiary, #64748b)" }}>
                              {item.note}
                            </div>
                          ) : null}
                        </div>
                        <span className={styles.lockedBadge}>
                          <Lock size={10} /> Fixed
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "brand" ? (
              <>
                <div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      style={{ display: "none" }}
                      onChange={handleLogoFile}
                    />
                    <button
                      type="button"
                      onClick={() => logoInputRef.current?.click()}
                      disabled={uploadingLogo}
                      className={styles.ghostBtn}
                      style={{ justifyContent: "center" }}
                    >
                      <Upload size={14} />
                      <span>
                        {uploadingLogo
                          ? "Uploading…"
                          : effectiveLogoUri
                            ? "Replace Logo"
                            : "Upload Logo"}
                      </span>
                    </button>

                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.78rem", fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={draft.logo.enabled}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            logo: { ...prev.logo, enabled: e.target.checked },
                          }))
                        }
                      />
                      Show logo in header
                    </label>

                    {effectiveLogoUri ? (
                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.78rem", fontWeight: 600 }}>
                        <input
                          type="checkbox"
                          checked={draft.logo.showCompanyName !== false}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              logo: { ...prev.logo, showCompanyName: e.target.checked },
                            }))
                          }
                        />
                        Show company name text beside logo
                      </label>
                    ) : null}

                    <label className={styles.fieldLabel}>
                      Logo Position
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5 }}>
                        {(["left", "center", "right"] as const).map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({ ...prev, logo: { ...prev.logo, alignment: pos } }))
                            }
                            className={styles.ghostBtn}
                            style={{
                              justifyContent: "center",
                              textTransform: "capitalize",
                              borderColor: draft.logo.alignment === pos ? "#4f46e5" : undefined,
                            }}
                          >
                            {pos}
                          </button>
                        ))}
                      </div>
                    </label>

                    <label className={styles.fieldLabel}>
                      Logo Box Size ({draft.logo.sizePx} × {draft.logo.sizePx}px)
                      <input
                        type="range"
                        min={28}
                        max={96}
                        value={draft.logo.sizePx}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            logo: { ...prev.logo, sizePx: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Authorized Signature / E-Sign</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <input
                      ref={signatureInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      style={{ display: "none" }}
                      onChange={handleSignatureFile}
                    />
                    {effectiveSignatureUri ? (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          border: "1px solid var(--border-subtle, #e2e8f0)",
                          background: "#ffffff",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={effectiveSignatureUri}
                          alt="Uploaded Authorized Signature"
                          style={{ maxHeight: 44, maxWidth: 170, objectFit: "contain" }}
                        />
                        <button
                          type="button"
                          onClick={handleRemoveSignature}
                          disabled={uploadingSignature}
                          className={styles.ghostBtn}
                          style={{ padding: "5px 8px", color: "#dc2626" }}
                          title="Remove signature"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => signatureInputRef.current?.click()}
                      disabled={uploadingSignature}
                      className={styles.ghostBtn}
                      style={{ justifyContent: "center" }}
                    >
                      <PenTool size={14} />
                      <span>
                        {uploadingSignature
                          ? "Uploading…"
                          : effectiveSignatureUri
                            ? "Replace Authorized E-Sign"
                            : "Upload Authorized Signature / E-Sign"}
                      </span>
                    </button>
                    <p style={{ margin: 0, fontSize: "0.7rem", color: "var(--text-tertiary, #64748b)" }}>
                      Transparent PNG recommended. Appears immediately above Authorized Signatory in live preview and every generated quotation PDF.
                    </p>
                  </div>
                </div>

                <div>
                  <h3 className={styles.panelGroupTitle}>Background Watermark</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.78rem", fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={draft.watermark.enabled}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            watermark: {
                              ...prev.watermark,
                              enabled: e.target.checked,
                              mode: prev.watermark.mode === "company_name" ? "logo" : prev.watermark.mode,
                            },
                          }))
                        }
                      />
                      Enable background watermark
                    </label>

                    {draft.watermark.enabled ? (
                      <>
                        <label className={styles.fieldLabel}>
                          Watermark Type
                          <select
                            className={styles.textInput}
                            value={draft.watermark.mode === "custom_text" ? "custom_text" : "logo"}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                watermark: {
                                  ...prev.watermark,
                                  mode: e.target.value as "logo" | "custom_text",
                                },
                              }))
                            }
                          >
                            <option value="logo">Company Logo</option>
                            <option value="custom_text">Custom Text</option>
                          </select>
                        </label>

                        {draft.watermark.mode === "custom_text" ? (
                          <label className={styles.fieldLabel}>
                            Watermark Text
                            <input
                              type="text"
                              className={styles.textInput}
                              value={draft.watermark.text}
                              placeholder="CONFIDENTIAL / OFFICIAL"
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  watermark: { ...prev.watermark, text: e.target.value },
                                }))
                              }
                            />
                          </label>
                        ) : !effectiveLogoUri ? (
                          <p style={{ margin: 0, fontSize: "0.7rem", color: "#b45309" }}>
                            Upload a logo above to display your logo watermark.
                          </p>
                        ) : null}

                        <label className={styles.fieldLabel}>
                          Opacity ({Math.round(draft.watermark.opacity * 100)}%)
                          <input
                            type="range"
                            min={0.02}
                            max={0.22}
                            step={0.01}
                            value={draft.watermark.opacity}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                watermark: { ...prev.watermark, opacity: Number(e.target.value) },
                              }))
                            }
                          />
                        </label>

                        <div className={styles.fieldGrid}>
                          <label className={styles.fieldLabel}>
                            Angle ({draft.watermark.angle}°)
                            <input
                              type="range"
                              min={-55}
                              max={55}
                              value={draft.watermark.angle}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  watermark: { ...prev.watermark, angle: Number(e.target.value) },
                                }))
                              }
                            />
                          </label>
                          <label className={styles.fieldLabel}>
                            Size (
                            {draft.watermark.mode === "logo"
                              ? `${Math.round(draft.watermark.fontSizePx * 4.5)}px`
                              : `${draft.watermark.fontSizePx}px`}
                            )
                            <input
                              type="range"
                              min={24}
                              max={110}
                              value={draft.watermark.fontSizePx}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  watermark: { ...prev.watermark, fontSizePx: Number(e.target.value) },
                                }))
                              }
                            />
                          </label>
                        </div>
                      </>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "company" ? (
              <div>
                <h3 className={styles.panelGroupTitle}>Company Information</h3>
                <p style={{ margin: "0 0 10px", fontSize: "0.72rem", color: "var(--text-tertiary, #64748b)" }}>
                  Update your GSTIN, registered address, business phone, billing email, or website. Saving updates your workspace Company Info simultaneously.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {COMPANY_FIELDS_META.map((meta) => {
                    const isLocked = meta.key === "legalName" && legalNameLocked;
                    const value = isLocked
                      ? (templateState?.companyInfo.legalName ?? "")
                      : (companyDraft[meta.key] ?? "");
                    return (
                      <label key={meta.key} className={styles.fieldLabel}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                          <span>{meta.label}</span>
                          {isLocked ? (
                            <span className={styles.lockedBadge}>
                              <Lock size={10} /> Registered
                            </span>
                          ) : (
                            <span className={styles.syncBadge}>Syncs to Company Info</span>
                          )}
                        </div>
                        <input
                          type="text"
                          className={styles.textInput}
                          disabled={isLocked}
                          value={value}
                          placeholder={meta.placeholder}
                          onChange={(e) =>
                            setCompanyDraft((prev) => ({
                              ...prev,
                              [meta.key]: e.target.value,
                            }))
                          }
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </aside>

          {/* Right Live Instant Single-Scrollbar Preview */}
          <section className={`${styles.studioCanvasPane} ${mobilePane === "tools" ? styles.mobileHidden : ""}`}>
            <div className={styles.canvasToolbar}>
              <span>Live Instant A4 Preview · Discount appears only when requested in chat</span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setManualZoom(Math.max(0.35, +(effectiveZoom - 0.1).toFixed(2)))}
                  className={styles.ghostBtn}
                  style={{ padding: "4px 7px" }}
                  aria-label="Zoom out"
                >
                  <ZoomOut size={13} />
                </button>
                <span style={{ minWidth: 42, textAlign: "center", fontWeight: 700 }}>
                  {Math.round(effectiveZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setManualZoom(Math.min(1.4, +(effectiveZoom + 0.1).toFixed(2)))}
                  className={styles.ghostBtn}
                  style={{ padding: "4px 7px" }}
                  aria-label="Zoom in"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setManualZoom(null)}
                  className={styles.ghostBtn}
                  style={{ padding: "4px 8px", fontSize: "0.7rem" }}
                  title="Auto-fit to screen width"
                >
                  <Maximize2 size={12} />
                  <span>Fit</span>
                </button>
              </div>
            </div>

            <div ref={canvasViewportRef} className={styles.canvasViewport}>
              <div
                className={styles.artboardWrap}
                style={{
                  width: Math.round(794 * effectiveZoom),
                  height: Math.round(artboardHeight * effectiveZoom),
                }}
              >
                <div
                  ref={artboardRef}
                  className={styles.artboardSurface}
                  style={{ transform: `scale(${effectiveZoom})` }}
                >
                  <LiveQuoteSheet
                    schema={draft}
                    seller={liveSellerContext}
                    activeSectionId={highlightedSectionId}
                    onSelectSection={(secId) => {
                      const sec = draft.sections.find((s) => s.id === secId);
                      if (!sec) return;
                      if (sec.type === "header") {
                        setActiveTab("sections");
                        setExpandedEditorKey("std-header");
                        setHighlightedSectionId(sec.id);
                      } else if (sec.type === "totals") {
                        setActiveTab("sections");
                        setExpandedEditorKey("std-tax");
                        setHighlightedSectionId(sec.id);
                      } else if (sec.type === "notes_terms") {
                        setActiveTab("sections");
                        setExpandedEditorKey("std-terms");
                        setHighlightedSectionId(sec.id);
                      } else if (sec.type === "footer") {
                        setActiveTab("sections");
                        setExpandedEditorKey("std-footer");
                        setHighlightedSectionId(sec.id);
                      } else if (OPTIONAL_SECTION_TYPES.has(sec.type)) {
                        setActiveTab("sections");
                        setExpandedEditorKey(sec.id);
                        setHighlightedSectionId(sec.id);
                      } else if (PROTECTED_CORE_TYPES.has(sec.type) || EDITABLE_STANDARD_TYPES.has(sec.type)) {
                        setHighlightedSectionId(sec.id);
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") return content;
  return createPortal(content, document.body);
}
