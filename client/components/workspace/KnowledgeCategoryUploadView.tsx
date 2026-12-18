"use client";

import * as React from "react";
import { describeApiError } from "@/lib/api/errors";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Compass,
  Download,
  FileText,
  Globe,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Menu,
  Package,
  PanelLeft,
  Phone,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  Wrench,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { VisibilityScope } from "@/lib/knowledge/contracts";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { useKnowledgeMutations, useUploadLimits } from "@/lib/knowledge/hooks";
import {
  COMPANY_INDUSTRIES,
  KNOWLEDGE_CATEGORIES,
  type KnowledgeCategoryMeta,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useBusinessType } from "./WorkspaceAccessContext";
import { catalogTemplate, downloadTextFile } from "@/lib/knowledge/smart-routing";
import { CategoryIconBadge } from "./KnowledgeIllustrations";
import { KnowledgeIngestionProgress } from "./KnowledgeIngestionProgress";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import {
  BusinessHoursPicker,
  DEFAULT_BUSINESS_HOURS,
  formatBusinessHoursSummary,
  getOpenDayCount,
  type BusinessHoursConfig,
} from "./BusinessHoursPicker";
import styles from "./KnowledgeCenter.module.scss";

export function KnowledgeCategoryUploadView() {
  const params = useParams<{ category?: string }>();
  const router = useRouter();
  const categoryParam =
    typeof params?.category === "string" ? params.category : "";

  const categoryMeta: KnowledgeCategoryMeta | undefined = React.useMemo(
    () => KNOWLEDGE_CATEGORIES.find((c) => c.slug === categoryParam),
    [categoryParam]
  );

  const {
    rawSlug,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();
  const { permissions } = useKnowledgeContext();
  const { profile, businessType } = useBusinessType();
  const isCatalog = categoryMeta?.slug === "products-services";
  const catalogTabs = profile.entryKinds;
  const categoryLabel = isCatalog ? profile.catalogLabel : categoryMeta?.label ?? "";
  const {
    stageFile,
    submitServiceOrProduct,
    submitCategoryManualRecord,
  } = useKnowledgeMutations();
  const uploadLimits = useUploadLimits({ enabled: permissions.canManage });

  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  // Service companies usually start with one offering; product (and mixed)
  // catalogs are usually an existing price-list spreadsheet.
  const defaultTab: "upload" | "service" | "product" | "manual" =
    categoryMeta?.manualOnly
      ? "manual"
      : isCatalog && businessType === "service"
        ? "service"
        : "upload";
  const [selectedTab, setSelectedTab] = React.useState<
    "upload" | "service" | "product" | "manual" | null
  >(null);
  const selectedAllowed =
    selectedTab === null ||
    (isCatalog
      ? selectedTab === "upload" || catalogTabs.includes(selectedTab as "service" | "product")
      : selectedTab === "upload" || selectedTab === "manual");
  const activeTab = categoryMeta?.manualOnly
    ? "manual"
    : (selectedAllowed ? selectedTab : null) ?? defaultTab;
  const [dropActive, setDropActive] = React.useState(false);
  const setActiveTab = (t: "upload" | "service" | "product" | "manual") =>
    setSelectedTab(t);

  // File Staging (strictly waits for Continue click before staging/parsing)
  const [stagedFile, setStagedFile] = React.useState<File | null>(null);
  const [fileTagInput, setFileTagInput] = React.useState("");
  const [fileVisibility, setFileVisibility] =
    React.useState<VisibilityScope>("buyer_facing");
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [activeIngestion, setActiveIngestion] = React.useState<{
    fileName: string;
    fileSizeBytes: number;
    uploadPct: number;
    uploadedBytes: number;
    importId: string | null;
    sourceId: string | null;
    directComplete: boolean;
    uploadError: string | null;
  } | null>(null);
  const uploadInFlightRef = React.useRef(false);

  // Company Info Manual Form
  const [legalName, setLegalName] = React.useState(companyName);
  const [industryType, setIndustryType] = React.useState("");
  const [websiteUrl, setWebsiteUrl] = React.useState("");
  const [taxId, setTaxId] = React.useState("");
  const [registeredAddress, setRegisteredAddress] = React.useState("");
  const [salesEmail, setSalesEmail] = React.useState("");
  const [primaryPhone, setPrimaryPhone] = React.useState("");
  const [serviceRegions, setServiceRegions] = React.useState("");
  const [businessHours, setBusinessHours] = React.useState<BusinessHoursConfig>(
    DEFAULT_BUSINESS_HOURS
  );
  const [hoursConfigured, setHoursConfigured] = React.useState(false);
  const [companyBio, setCompanyBio] = React.useState("");
  const [companyVisibility, setCompanyVisibility] =
    React.useState<VisibilityScope>("public");
  const [companyErrors, setCompanyErrors] = React.useState<
    Record<string, string>
  >({});

  // Service Offering Form
  const [srvCode, setSrvCode] = React.useState("SRV-01");
  const [srvName, setSrvName] = React.useState("");
  const [srvScope, setSrvScope] = React.useState("");
  const [srvExclusions, setSrvExclusions] = React.useState("");
  const [srvBasis, setSrvBasis] = React.useState<
    "hourly" | "per_visit" | "fixed_milestone"
  >("per_visit");
  const [srvRateMode, setSrvRateMode] = React.useState<
    "numeric" | "zero" | "unknown"
  >("numeric");
  const [srvRateAmount, setSrvRateAmount] = React.useState("");
  const [srvDurationHours, setSrvDurationHours] = React.useState("4");
  const [srvSkill, setSrvSkill] = React.useState("");
  const [srvArea, setSrvArea] = React.useState("");
  const [srvSlots, setSrvSlots] = React.useState("1");
  const [srvVisibility, setSrvVisibility] =
    React.useState<VisibilityScope>("buyer_facing");

  // Single Product Form (Preserves ₹0.00 vs Blank)
  const [prodSku, setProdSku] = React.useState("");
  const [prodName, setProdName] = React.useState("");
  const [prodVariant, setProdVariant] = React.useState("Standard");
  const [prodUnit, setProdUnit] = React.useState("unit");
  const [prodPriceMode, setProdPriceMode] = React.useState<
    "numeric" | "zero" | "unknown"
  >("numeric");
  const [prodPriceRaw, setProdPriceRaw] = React.useState("");
  const [prodStockMode, setProdStockMode] = React.useState<
    "numeric" | "zero" | "unknown"
  >("unknown");
  const [prodStockRaw, setProdStockRaw] = React.useState("");
  const [prodSpecs, setProdSpecs] = React.useState("");
  const [prodVisibility, setProdVisibility] =
    React.useState<VisibilityScope>("buyer_facing");

  // Generic Manual Category Fields
  const [recordTitle, setRecordTitle] = React.useState("");
  const [recordSummary, setRecordSummary] = React.useState("");
  const [recordVisibility, setRecordVisibility] =
    React.useState<VisibilityScope>("buyer_facing");
  const [effectiveFrom, setEffectiveFrom] = React.useState("");
  const [effectiveTo, setEffectiveTo] = React.useState("");

  const [couponCode, setCouponCode] = React.useState("");
  const [couponDiscount, setCouponDiscount] = React.useState("");
  const [couponStackable, setCouponStackable] = React.useState("");

  const [faqQuestion, setFaqQuestion] = React.useState("");
  const [faqAnswer, setFaqAnswer] = React.useState("");
  const [faqAliases, setFaqAliases] = React.useState("");
  const [faqPolicyRef, setFaqPolicyRef] = React.useState("");

  const [templateBody, setTemplateBody] = React.useState("");

  const detectedPlaceholders = React.useMemo(() => {
    const matches = templateBody.match(/\{\{[a-zA-Z0-9_]+\}\}/g) ?? [];
    return Array.from(new Set(matches));
  }, [templateBody]);

  if (!categoryMeta) {
    return (
      <div className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <div className="mx-auto max-w-lg p-8 text-center">
            <h1 className="text-lg font-semibold">Category Not Found</h1>
            <Link
              href={baseKnowledgePath}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Knowledge Hub
            </Link>
          </div>
        </div>
      </div>
    );
  }

  /** Runs a save handler and reports failures instead of leaving an unhandled rejection. */
  const safely =
    <E,>(handler: (event: E) => Promise<void>) =>
    (event: E) => {
      handler(event).catch((error: unknown) => {
        showToast(
          describeApiError(error, "We couldn't save that. Please try again.")
        );
      });
    };

  const handleSelectFile = (files: FileList | null) => {
    setFileError(null);
    const chosen = files?.[0];
    if (!chosen) return;
    const ext = chosen.name.includes(".")
      ? chosen.name.slice(chosen.name.lastIndexOf(".")).toLowerCase()
      : "";
    if (!categoryMeta.acceptedExtensions.includes(ext)) {
      setFileError(
        `Unsupported format "${ext || "unknown"}" for ${categoryMeta.label}. Accepted: ${categoryMeta.acceptedFormats}.`
      );
      return;
    }
    // Checked against the server's effective limit before any byte is sent.
    const maxBytes = uploadLimits.data?.maxBytes;
    if (maxBytes && chosen.size > maxBytes) {
      setFileError(
        `${chosen.name} is ${(chosen.size / 1048576).toFixed(1)} MB; the limit is ${(maxBytes / 1048576).toFixed(0)} MB per file.`
      );
      return;
    }
    setStagedFile(chosen);
  };

  const handleContinueStagedFile = async () => {
    if (!stagedFile || stageFile.isPending || uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    const ext = stagedFile.name.includes(".")
      ? stagedFile.name.slice(stagedFile.name.lastIndexOf(".")).toLowerCase()
      : "";
    const tags = fileTagInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    setActiveIngestion({
      fileName: stagedFile.name,
      fileSizeBytes: stagedFile.size,
      uploadPct: 2,
      uploadedBytes: 0,
      importId: null,
      sourceId: null,
      directComplete: false,
      uploadError: null,
    });

    try {
      const res = await stageFile.mutateAsync({
        categorySlug: categoryMeta.slug,
        fileName: stagedFile.name,
        fileSizeBytes: stagedFile.size,
        extension: ext,
        tags,
        visibility: fileVisibility,
        file: stagedFile,
        onUploadProgress: ({ pct, loadedBytes }) => {
          setActiveIngestion((prev) =>
            prev
              ? { ...prev, uploadPct: pct, uploadedBytes: loadedBytes }
              : prev,
          );
        },
      });

      setActiveIngestion((prev) =>
        prev
          ? {
              ...prev,
              uploadPct: 100,
              uploadedBytes: stagedFile.size,
              importId: res.importRun?.importId ?? res.importId ?? null,
              sourceId: res.source.sourceId,
              directComplete: !res.importRun && !res.importId,
            }
          : prev,
      );
    } catch (error) {
      const message = describeApiError(error, "Upload failed. Please try again.");
      setActiveIngestion((prev) =>
        prev ? { ...prev, uploadError: message } : prev,
      );
      showToast(message);
    } finally {
      uploadInFlightRef.current = false;
    }
  };

  const handleSaveCompanyInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!legalName.trim()) errs.legalName = "Legal company name is required.";
    if (!industryType) errs.industryType = "Select your industry.";
    if (!registeredAddress.trim())
      errs.registeredAddress = "Registered office address is required.";
    if (!salesEmail.trim() || !salesEmail.includes("@"))
      errs.salesEmail = "Valid sales email is required.";
    if (!primaryPhone.trim()) errs.primaryPhone = "Primary phone is required.";
    if (!serviceRegions.trim())
      errs.serviceRegions = "Service regions are required.";
    if (getOpenDayCount(businessHours) === 0 || !hoursConfigured)
      errs.businessHours = "Set your open business hours.";
    if (!companyBio.trim())
      errs.companyBio = "Brief company overview is required.";
    setCompanyErrors(errs);
    if (Object.keys(errs).length > 0) return;

    await submitCategoryManualRecord.mutateAsync({
      categorySlug: "company-info",
      title: `${legalName.trim()} · Company Profile`,
      summary: `${industryType} · ${serviceRegions}`,
      visibility: companyVisibility,
      fields: {
        legalName: legalName.trim(),
        industryType,
        websiteUrl: websiteUrl.trim(),
        ...(taxId.trim() ? { taxId: taxId.trim() } : {}),
        registeredAddress: registeredAddress.trim(),
        salesEmail: salesEmail.trim(),
        primaryPhone: primaryPhone.trim(),
        serviceRegions: serviceRegions.trim(),
        businessHours: formatBusinessHoursSummary(businessHours),
        bio: companyBio.trim(),
      },
    });
    showToast("Company Info saved");
    router.push(`${baseKnowledgePath}/company-info`);
  };

  const handleSaveServiceOffering = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!srvName.trim() || !srvScope.trim() || !srvArea.trim()) {
      showToast("Enter Service Name, Scope, and Service Area");
      return;
    }
    const rateAmount =
      srvRateMode === "zero"
        ? 0
        : srvRateMode === "unknown"
          ? null
          : Math.max(0, Number(srvRateAmount) || 0);

    await submitServiceOrProduct.mutateAsync({
      kind: "service",
      serviceCode: srvCode.trim() || "SRV-01",
      serviceName: srvName.trim(),
      scopeSummary: srvScope.trim(),
      exclusions: srvExclusions.trim(),
      billingBasis: srvBasis,
      durationMinutes: Math.max(
        30,
        Math.round((Number(srvDurationHours) || 1) * 60)
      ),
      serviceAreas: srvArea.trim(),
      requiredSkill: srvSkill.trim() || "Field Specialist",
      rateAmount,
      rateExplicitZero: srvRateMode === "zero",
      currency: "INR",
      dailyCapacitySlots: Number(srvSlots) || null,
      visibility: srvVisibility,
    });
    showToast("Service Offering saved");
    router.push(`${baseKnowledgePath}/products-services`);
  };

  const handleSaveProductVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prodSku.trim() || !prodName.trim()) {
      showToast("Enter SKU and Product Name");
      return;
    }
    const priceAmount =
      prodPriceMode === "zero"
        ? 0
        : prodPriceMode === "unknown"
          ? null
          : Math.max(0, Number(prodPriceRaw) || 0);
    const onHandQty =
      prodStockMode === "zero"
        ? 0
        : prodStockMode === "unknown"
          ? null
          : Math.max(0, Number(prodStockRaw) || 0);

    await submitServiceOrProduct.mutateAsync({
      kind: "product",
      sku: prodSku.trim(),
      productName: prodName.trim(),
      variant: prodVariant.trim() || "Standard",
      unit: prodUnit.trim() || "unit",
      specsAndConditions: prodSpecs.trim() || "Standard specification",
      priceAmount,
      currency: "INR",
      onHandQty,
      visibility: prodVisibility,
    });
    showToast(`Added ${prodSku.trim()}`);
    router.push(`${baseKnowledgePath}/products-services`);
  };

  const handleSaveGenericManualRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    const fields: Record<string, string> = {};
    if (effectiveFrom) fields.effectiveFrom = effectiveFrom;
    if (effectiveTo) fields.effectiveTo = effectiveTo;

    if (categoryMeta.slug === "coupons-offers") {
      if (couponCode) fields.couponCode = couponCode;
      if (couponDiscount) fields.discount = couponDiscount;
      if (couponStackable) fields.stackability = couponStackable;
    } else if (categoryMeta.slug === "faqs-playbooks") {
      fields.question = faqQuestion;
      fields.answer = faqAnswer;
      if (faqAliases) fields.aliases = faqAliases;
      if (faqPolicyRef) fields.linkedPolicy = faqPolicyRef;
    } else if (categoryMeta.slug === "brand-collateral") {
      if (detectedPlaceholders.length > 0) {
        fields.placeholders = detectedPlaceholders.join(", ");
      }
      if (templateBody) fields.templateBody = templateBody;
    }

    await submitCategoryManualRecord.mutateAsync({
      categorySlug: categoryMeta.slug,
      title: recordTitle.trim() || `${categoryMeta.shortLabel} Entry`,
      summary:
        recordSummary.trim() ||
        Object.values(fields).filter(Boolean).slice(0, 2).join(" · ") ||
        "Saved manual entry",
      visibility: recordVisibility,
      fields,
    });
    showToast(`Saved ${categoryMeta.shortLabel} entry`);
    router.push(`${baseKnowledgePath}/${categoryMeta.slug}`);
  };

  const companyRequiredChecks = [
    Boolean(legalName.trim()),
    Boolean(industryType.trim()),
    Boolean(salesEmail.trim()),
    Boolean(primaryPhone.trim()),
    Boolean(registeredAddress.trim()),
    Boolean(serviceRegions.trim()),
    Boolean(hoursConfigured),
    Boolean(companyBio.trim()),
  ];
  const companyCompletedCount = companyRequiredChecks.filter(Boolean).length;
  const companyAllReady =
    companyCompletedCount === companyRequiredChecks.length;
  const companyProgressPct = Math.round(
    (companyCompletedCount / companyRequiredChecks.length) * 100
  );

  if (!permissions.canManage) {
    return (
      <div className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <WorkspaceRestrictedCard
            title="Knowledge upload is locked"
            description="Uploading files and editing company knowledge entries is restricted to Owners and Admins."
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.knowledgeStage}>
      <div className={styles.knowledgeFrame}>
        <header className={styles.utilityTopBar}>
          <div className={styles.utilityLeftCluster}>
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Open workspace navigation"
                className={styles.desktopReopenBtn}
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className={styles.drawerTriggerMobile}
            >
              <Menu className="h-4 w-4" />
            </button>
            <Link
              href={`${baseKnowledgePath}/${categoryMeta.slug}`}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)]"
              aria-label={`Back to ${categoryLabel}`}
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="flex min-w-0 items-center gap-2.5">
              <CategoryIconBadge slug={categoryMeta.slug} />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100">
                  Add to {categoryLabel}
                </h1>
                <p className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                  {categoryMeta.manualOnly
                    ? "Manual entry required"
                    : `Supported formats: ${categoryMeta.acceptedFormats}`}
                </p>
              </div>
            </div>
          </div>
          <div className={styles.utilityRightCluster}>
            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className={styles.inspectorTriggerMobile}
              aria-label="Open workspace panel"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className={styles.knowledgeScroller}>
          <div className="flex w-full min-w-0 flex-col gap-3.5">
          {/* Segmented Entry Tabs */}
          {!categoryMeta.manualOnly && (
            <div
              role="tablist"
              aria-label="Entry mode"
              className="inline-flex flex-wrap gap-1.5 self-start rounded-2xl border border-slate-200/90 bg-white/90 p-1.5 shadow-2xs dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]"
            >
              {categoryMeta.slug === "products-services" ? (
                <>
                  {catalogTabs.includes("service") && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "service"}
                    onClick={() => setActiveTab("service")}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      activeTab === "service"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    Add Service
                  </button>
                  )}
                  {catalogTabs.includes("product") && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "product"}
                    onClick={() => setActiveTab("product")}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      activeTab === "product"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Package className="h-3.5 w-3.5" />
                    Add Product
                  </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "upload"}
                    onClick={() => setActiveTab("upload")}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      activeTab === "upload"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload File
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "upload"}
                    onClick={() => setActiveTab("upload")}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      activeTab === "upload"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload File
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "manual"}
                    onClick={() => setActiveTab("manual")}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      activeTab === "manual"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Manual Entry
                  </button>
                </>
              )}
            </div>
          )}

          {/* UPLOAD FILE PANEL */}
          {activeTab === "upload" && !categoryMeta.manualOnly && activeIngestion && (
            <KnowledgeIngestionProgress
              fileName={activeIngestion.fileName}
              fileSizeBytes={activeIngestion.fileSizeBytes}
              categorySlug={categoryMeta.slug}
              categoryLabel={categoryLabel}
              uploadPct={activeIngestion.uploadPct}
              uploadedBytes={activeIngestion.uploadedBytes}
              importId={activeIngestion.importId}
              sourceId={activeIngestion.sourceId}
              directComplete={activeIngestion.directComplete}
              uploadError={activeIngestion.uploadError}
              autoRedirect
              baseKnowledgePath={baseKnowledgePath}
              manualResolveHref={
                activeIngestion.importId
                  ? `${baseKnowledgePath}/imports/${encodeURIComponent(activeIngestion.importId)}`
                  : undefined
              }
              onRetryUpload={() => void handleContinueStagedFile()}
              onReset={() => {
                setActiveIngestion(null);
                setStagedFile(null);
              }}
            />
          )}

          {activeTab === "upload" && !categoryMeta.manualOnly && !activeIngestion && (
            <section className="space-y-4 rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Tags (comma-separated, optional)
                  </span>
                  <input
                    type="text"
                    value={fileTagInput}
                    onChange={(e) => setFileTagInput(e.target.value)}
                    placeholder="e.g. Q4, Price List, Domestic"
                    className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Visibility Scope
                  </span>
                  <Select
                    value={fileVisibility}
                    onValueChange={(v) => setFileVisibility(v as VisibilityScope)}
                  >
                    <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="buyer_facing">Buyer Facing</SelectItem>
                      <SelectItem value="public">Public Catalog</SelectItem>
                      <SelectItem value="internal_only">Internal Only</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
              </div>

              {isCatalog && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-200/80 bg-violet-50/60 px-3 py-2 text-[11px] text-violet-900 dark:border-violet-900 dark:bg-violet-950/30 dark:text-violet-200">
                  <span>
                    Best results: include {profile.keyFields.join(", ")}.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const t = catalogTemplate(businessType);
                      downloadTextFile(t.fileName, t.csv);
                    }}
                    className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                  >
                    <Download className="h-3 w-3" />
                    Download template
                  </button>
                </div>
              )}

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropActive(true);
                }}
                onDragLeave={() => setDropActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDropActive(false);
                  handleSelectFile(e.dataTransfer.files);
                }}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-10 text-center transition-colors hover:border-slate-500 dark:bg-[var(--surface-sheet-muted)] ${
                  dropActive
                    ? "border-violet-400 bg-violet-50/70 dark:border-violet-500"
                    : "border-slate-300 bg-slate-50/70 dark:border-slate-700"
                }`}
              >
                <UploadCloud className="mb-2.5 h-8 w-8 text-slate-400" />
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {stagedFile
                    ? `Selected: ${stagedFile.name} (${Math.max(
                        1,
                        Math.round(stagedFile.size / 1024)
                      )} KB)`
                    : `Drop your ${isCatalog ? profile.catalogLabel.toLowerCase() : categoryMeta.shortLabel} file here or click to browse`}
                </span>
                <span className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Accepted: {categoryMeta.acceptedFormats} · Click Continue when ready
                </span>
                <input
                  type="file"
                  accept={categoryMeta.acceptInputAttr}
                  onChange={(e) => handleSelectFile(e.target.files)}
                  className="sr-only"
                />
              </label>

              {fileError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{fileError}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                {stagedFile ? (
                  <button
                    type="button"
                    onClick={() => setStagedFile(null)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400">
                    No file selected
                  </span>
                )}

                <button
                  type="button"
                  disabled={!stagedFile || stageFile.isPending}
                  onClick={() => void handleContinueStagedFile()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
                >
                  <span>Continue</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </section>
          )}

          {/* DEDICATED SERVICE OFFERING FORM */}
          {activeTab === "service" &&
            categoryMeta.slug === "products-services" && (
              <form
                onSubmit={safely(handleSaveServiceOffering)}
                className="space-y-4 rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
              >
                <div className="border-b border-slate-100 pb-3 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Service Offering Details
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Define scope of work, exclusions, hourly or per-visit rate, duration, and service territory.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Service Code *</span>
                    <input
                      type="text"
                      required
                      value={srvCode}
                      onChange={(e) => setSrvCode(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-medium">Service Name *</span>
                    <input
                      type="text"
                      required
                      value={srvName}
                      onChange={(e) => setSrvName(e.target.value)}
                      placeholder="e.g. Onsite Preventive Inspection & Calibration"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Included Scope *</span>
                    <textarea
                      required
                      rows={3}
                      value={srvScope}
                      onChange={(e) => setSrvScope(e.target.value)}
                      placeholder="Deliverables, checks, and sign-off included in this service…"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Exclusions (Optional)</span>
                    <textarea
                      rows={3}
                      value={srvExclusions}
                      onChange={(e) => setSrvExclusions(e.target.value)}
                      placeholder="Out-of-scope parts, travel beyond zone, etc."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Rate Basis *</span>
                    <Select
                      value={srvBasis}
                      onValueChange={(v) =>
                        setSrvBasis(
                          v as "hourly" | "per_visit" | "fixed_milestone"
                        )
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="hourly">Hourly</SelectItem>
                        <SelectItem value="per_visit">Per Visit</SelectItem>
                        <SelectItem value="fixed_milestone">
                          Fixed Package
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Pricing Mode</span>
                    <Select
                      value={srvRateMode}
                      onValueChange={(v) =>
                        setSrvRateMode(v as "numeric" | "zero" | "unknown")
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="numeric">Quoted Rate (₹)</SelectItem>
                        <SelectItem value="zero">Included (₹0.00)</SelectItem>
                        <SelectItem value="unknown">
                          Quote After Survey
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Amount (INR)</span>
                    <input
                      type="number"
                      min="0"
                      disabled={srvRateMode !== "numeric"}
                      value={srvRateMode === "zero" ? "0" : srvRateAmount}
                      onChange={(e) => setSrvRateAmount(e.target.value)}
                      placeholder="0.00"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs disabled:opacity-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Duration (Hours) *</span>
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      required
                      value={srvDurationHours}
                      onChange={(e) => setSrvDurationHours(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Service Area / Cities *</span>
                    <input
                      type="text"
                      required
                      value={srvArea}
                      onChange={(e) => setSrvArea(e.target.value)}
                      placeholder="e.g. Pune, Mumbai, Chakan"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Required Skill</span>
                    <input
                      type="text"
                      value={srvSkill}
                      onChange={(e) => setSrvSkill(e.target.value)}
                      placeholder="e.g. Certified Technician"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Slots/Day &amp; Visibility</span>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="1"
                        value={srvSlots}
                        onChange={(e) => setSrvSlots(e.target.value)}
                        className="min-h-[40px] w-16 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                      <Select
                        value={srvVisibility}
                        onValueChange={(v) =>
                          setSrvVisibility(v as VisibilityScope)
                        }
                      >
                        <SelectTrigger className="min-h-[40px] flex-1 rounded-xl text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="buyer_facing">Buyer Facing</SelectItem>
                          <SelectItem value="public">Public</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </label>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={
                      !permissions.canEditDrafts ||
                      submitServiceOrProduct.isPending
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-45 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Save Service Offering
                  </button>
                </div>
              </form>
            )}

          {/* SINGLE PRODUCT VARIANT FORM */}
          {activeTab === "product" &&
            categoryMeta.slug === "products-services" && (
              <form
                onSubmit={safely(handleSaveProductVariant)}
                className="space-y-4 rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
              >
                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">SKU *</span>
                    <input
                      type="text"
                      required
                      value={prodSku}
                      onChange={(e) => setProdSku(e.target.value)}
                      placeholder="SKU-101"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-medium">Product Name *</span>
                    <input
                      type="text"
                      required
                      value={prodName}
                      onChange={(e) => setProdName(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Variant &amp; Unit</span>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={prodVariant}
                        onChange={(e) => setProdVariant(e.target.value)}
                        className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                      <input
                        type="text"
                        value={prodUnit}
                        onChange={(e) => setProdUnit(e.target.value)}
                        className="min-h-[40px] w-16 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </div>
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Price State</span>
                    <Select
                      value={prodPriceMode}
                      onValueChange={(v) =>
                        setProdPriceMode(v as "numeric" | "zero" | "unknown")
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="numeric">Quoted Price</SelectItem>
                        <SelectItem value="zero">Included (₹0.00)</SelectItem>
                        <SelectItem value="unknown">Not Priced (Blank)</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Rate (INR)</span>
                    <input
                      type="number"
                      min="0"
                      disabled={prodPriceMode !== "numeric"}
                      value={prodPriceMode === "zero" ? "0" : prodPriceRaw}
                      onChange={(e) => setProdPriceRaw(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs disabled:opacity-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Stock State</span>
                    <Select
                      value={prodStockMode}
                      onValueChange={(v) =>
                        setProdStockMode(v as "numeric" | "zero" | "unknown")
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="numeric">In Stock</SelectItem>
                        <SelectItem value="zero">Out of Stock (0)</SelectItem>
                        <SelectItem value="unknown">Stock Unknown</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Quantity</span>
                    <input
                      type="number"
                      min="0"
                      disabled={prodStockMode !== "numeric"}
                      value={prodStockMode === "zero" ? "0" : prodStockRaw}
                      onChange={(e) => setProdStockRaw(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs disabled:opacity-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Specifications</span>
                    <input
                      type="text"
                      value={prodSpecs}
                      onChange={(e) => setProdSpecs(e.target.value)}
                      placeholder="Size, material, pressure rating, lead time…"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Visibility</span>
                    <Select
                      value={prodVisibility}
                      onValueChange={(v) =>
                        setProdVisibility(v as VisibilityScope)
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="buyer_facing">Buyer Facing</SelectItem>
                        <SelectItem value="public">Public Catalog</SelectItem>
                        <SelectItem value="internal_only">Internal Only</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={
                      !permissions.canEditDrafts ||
                      submitServiceOrProduct.isPending
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-45 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Save Product
                  </button>
                </div>
              </form>
            )}

          {/* COMPANY INFO MANUAL ENTRY (Strictly Manual Only) */}
          {activeTab === "manual" && categoryMeta.slug === "company-info" && (
            <form
              id="company-info-form"
              onSubmit={safely(handleSaveCompanyInfo)}
              className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
            >
              {/* Top Form Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 bg-gradient-to-r from-indigo-500/[0.06] via-card to-card px-4 py-3 dark:from-indigo-500/[0.12] dark:via-card dark:to-card">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-400">
                    <Building2 className="h-4.5 w-4.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold tracking-tight text-foreground">
                        Company Profile &amp; Operating Hours
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          companyAllReady
                            ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            : "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
                        }`}
                      >
                        {companyAllReady && (
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                        )}
                        {companyCompletedCount}/{companyRequiredChecks.length} Ready
                      </span>
                    </div>
                    <p className="text-[11px] leading-snug text-muted-foreground">
                      Used by ProxiPilot to personalize quotes, replies &amp; buyer Q&amp;A.
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Select
                    value={companyVisibility}
                    onValueChange={(v) =>
                      setCompanyVisibility(v as VisibilityScope)
                    }
                  >
                    <SelectTrigger className="data-[size=default]:h-8.5 w-[150px] rounded-lg border-border bg-card text-xs font-medium shadow-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="public">Public Profile</SelectItem>
                      <SelectItem value="internal_only">Internal Only</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

                  {/* Modular Bento Body */}
                  <div className="space-y-3.5 p-3.5 sm:p-4">
                    {/* Section 1: Brand Identity & Industry */}
                    <section className="rounded-xl border border-border/80 bg-slate-50/75 p-3 sm:p-3.5 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                          <span>Identity &amp; Sector</span>
                        </div>
                        <span className="hidden text-[11px] text-muted-foreground sm:inline">
                          Core business details
                        </span>
                      </div>

                      <div className="grid gap-3 md:grid-cols-12">
                        <label className="block space-y-1.5 text-xs md:col-span-5">
                          <span className="flex items-center justify-between font-medium text-foreground">
                            <span>
                              Legal Company Name <span className="text-rose-500">*</span>
                            </span>
                          </span>
                          <div
                            className={`flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
                              companyErrors.legalName
                                ? "border-rose-400 dark:border-rose-500/70"
                                : "border-border"
                            }`}
                          >
                            <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="text"
                              value={legalName}
                              onChange={(e) => {
                                setLegalName(e.target.value);
                                if (companyErrors.legalName) {
                                  setCompanyErrors((p) => ({
                                    ...p,
                                    legalName: "",
                                  }));
                                }
                              }}
                              placeholder="Acme Precision Pvt. Ltd."
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                            {legalName.trim() && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </div>
                          {companyErrors.legalName && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.legalName}
                            </span>
                          )}
                        </label>

                        <div className="space-y-1.5 text-xs md:col-span-4">
                          <span className="block font-medium text-foreground">
                            Industry / Sector <span className="text-rose-500">*</span>
                          </span>
                          <Select
                            value={industryType}
                            onValueChange={(value) => {
                              setIndustryType(value);
                              if (companyErrors.industryType) {
                                setCompanyErrors((p) => ({
                                  ...p,
                                  industryType: "",
                                }));
                              }
                            }}
                          >
                            <SelectTrigger
                              aria-label="Industry / Sector"
                              className={`!h-10 w-full min-w-0 overflow-hidden rounded-[10px] bg-card text-xs font-medium shadow-xs [&>[data-slot=select-value]]:block [&>[data-slot=select-value]]:min-w-0 [&>[data-slot=select-value]]:truncate ${
                                companyErrors.industryType
                                  ? "border-rose-400 dark:border-rose-500/70"
                                  : "border-border"
                              }`}
                            >
                              <SelectValue placeholder="Select industry..." />
                            </SelectTrigger>
                            <SelectContent>
                              {COMPANY_INDUSTRIES.map((ind) => (
                                <SelectItem key={ind} value={ind}>
                                  {ind}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {companyErrors.industryType && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.industryType}
                            </span>
                          )}
                        </div>

                        <label className="block space-y-1.5 text-xs md:col-span-3">
                          <span className="flex items-center justify-between gap-1 font-medium text-foreground">
                            <span>Website</span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              Optional
                            </span>
                          </span>
                          <div className="flex h-10 items-center gap-2 rounded-[10px] border border-border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15">
                            <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="url"
                              value={websiteUrl}
                              onChange={(e) => setWebsiteUrl(e.target.value)}
                              placeholder="https://company.com"
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                          </div>
                        </label>

                        <label className="block space-y-1.5 text-xs md:col-span-4">
                          <span className="flex items-center justify-between gap-1 font-medium text-foreground">
                            <span>Tax ID / GSTIN</span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              Optional
                            </span>
                          </span>
                          <div className="flex h-10 items-center gap-2 rounded-[10px] border border-border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="text"
                              value={taxId}
                              onChange={(e) => setTaxId(e.target.value)}
                              placeholder="e.g. 27AAECA4291K1Z8 / VAT / EIN"
                              maxLength={48}
                              className="w-full min-w-0 border-0 bg-transparent font-mono text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-sans placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                          </div>
                        </label>
                      </div>
                    </section>

                    {/* Section 2: Sales Contact, Territory & Schedule */}
                    <section className="rounded-xl border border-border/80 bg-slate-50/75 p-3 sm:p-3.5 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                          <span>Contact, Regions &amp; Operating Hours</span>
                        </div>
                        <span className="hidden text-[11px] text-muted-foreground sm:inline">
                          Quotes &amp; response availability
                        </span>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1.5 text-xs">
                          <span className="block font-medium text-foreground">
                            Official Sales Email <span className="text-rose-500">*</span>
                          </span>
                          <div
                            className={`flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
                              companyErrors.salesEmail
                                ? "border-rose-400 dark:border-rose-500/70"
                                : "border-border"
                            }`}
                          >
                            <Mail className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="email"
                              value={salesEmail}
                              onChange={(e) => {
                                setSalesEmail(e.target.value);
                                if (companyErrors.salesEmail) {
                                  setCompanyErrors((p) => ({
                                    ...p,
                                    salesEmail: "",
                                  }));
                                }
                              }}
                              placeholder="sales@company.com"
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                            {salesEmail.trim() && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </div>
                          {companyErrors.salesEmail && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.salesEmail}
                            </span>
                          )}
                        </label>

                        <label className="block space-y-1.5 text-xs">
                          <span className="block font-medium text-foreground">
                            Primary Phone / WhatsApp <span className="text-rose-500">*</span>
                          </span>
                          <div
                            className={`flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
                              companyErrors.primaryPhone
                                ? "border-rose-400 dark:border-rose-500/70"
                                : "border-border"
                            }`}
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="tel"
                              value={primaryPhone}
                              onChange={(e) => {
                                setPrimaryPhone(e.target.value);
                                if (companyErrors.primaryPhone) {
                                  setCompanyErrors((p) => ({
                                    ...p,
                                    primaryPhone: "",
                                  }));
                                }
                              }}
                              placeholder="+91 98200 12345"
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                            {primaryPhone.trim() && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </div>
                          {companyErrors.primaryPhone && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.primaryPhone}
                            </span>
                          )}
                        </label>

                        <label className="block space-y-1.5 text-xs">
                          <span className="block font-medium text-foreground">
                            Registered Office Address <span className="text-rose-500">*</span>
                          </span>
                          <div
                            className={`flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
                              companyErrors.registeredAddress
                                ? "border-rose-400 dark:border-rose-500/70"
                                : "border-border"
                            }`}
                          >
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="text"
                              value={registeredAddress}
                              onChange={(e) => {
                                setRegisteredAddress(e.target.value);
                                if (companyErrors.registeredAddress) {
                                  setCompanyErrors((p) => ({
                                    ...p,
                                    registeredAddress: "",
                                  }));
                                }
                              }}
                              placeholder="Street, Industrial Area, City, State"
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                            {registeredAddress.trim() && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </div>
                          {companyErrors.registeredAddress && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.registeredAddress}
                            </span>
                          )}
                        </label>

                        <label className="block space-y-1.5 text-xs">
                          <span className="block font-medium text-foreground">
                            Service Regions <span className="text-rose-500">*</span>
                          </span>
                          <div
                            className={`flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
                              companyErrors.serviceRegions
                                ? "border-rose-400 dark:border-rose-500/70"
                                : "border-border"
                            }`}
                          >
                            <Compass className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <input
                              type="text"
                              value={serviceRegions}
                              onChange={(e) => {
                                setServiceRegions(e.target.value);
                                if (companyErrors.serviceRegions) {
                                  setCompanyErrors((p) => ({
                                    ...p,
                                    serviceRegions: "",
                                  }));
                                }
                              }}
                              placeholder="Cities, states or countries served"
                              className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
                            />
                            {serviceRegions.trim() && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </div>
                          {companyErrors.serviceRegions && (
                            <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                              {companyErrors.serviceRegions}
                            </span>
                          )}
                        </label>
                      </div>

                      <div className="mt-3 space-y-1.5 text-xs">
                        <span className="block font-medium text-foreground">
                          Business Hours <span className="text-rose-500">*</span>
                        </span>
                        <BusinessHoursPicker
                          value={businessHours}
                          configured={hoursConfigured}
                          hasError={Boolean(companyErrors.businessHours)}
                          onChange={(cfg) => {
                            setBusinessHours(cfg);
                            setHoursConfigured(true);
                            if (companyErrors.businessHours) {
                              setCompanyErrors((p) => ({
                                ...p,
                                businessHours: "",
                              }));
                            }
                          }}
                          onConfirm={() => {
                            setHoursConfigured(true);
                            if (companyErrors.businessHours) {
                              setCompanyErrors((p) => ({
                                ...p,
                                businessHours: "",
                              }));
                            }
                          }}
                        />
                        {companyErrors.businessHours && (
                          <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                            {companyErrors.businessHours}
                          </span>
                        )}
                      </div>
                    </section>

                    {/* Section 3: Capabilities & AI Narrative */}
                    <section className="rounded-xl border border-border/80 bg-slate-50/75 p-3 sm:p-3.5 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                          <span>
                            Company Overview <span className="text-rose-500">*</span>
                          </span>
                        </div>
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {companyBio.trim().length} chars
                        </span>
                      </div>

                      <label className="block space-y-1.5 text-xs">
                        <textarea
                          rows={3}
                          value={companyBio}
                          onChange={(e) => {
                            setCompanyBio(e.target.value);
                            if (companyErrors.companyBio) {
                              setCompanyErrors((p) => ({
                                ...p,
                                companyBio: "",
                              }));
                            }
                          }}
                          placeholder="Describe your company capabilities, quality certifications, typical lead times & key offerings so AI can craft accurate responses..."
                          className={`w-full rounded-[10px] border bg-card px-3 py-2.5 text-xs leading-relaxed text-foreground outline-none transition-all placeholder:text-muted-foreground/70 focus:border-indigo-500 focus:ring-[3px] focus:ring-indigo-500/15 focus:outline-none focus-visible:outline-none ${
                            companyErrors.companyBio
                              ? "border-rose-400 dark:border-rose-500/70"
                              : "border-border"
                          }`}
                        />
                        {companyErrors.companyBio && (
                          <span className="block text-[11px] text-rose-600 dark:text-rose-400">
                            {companyErrors.companyBio}
                          </span>
                        )}
                      </label>
                    </section>
                  </div>
                </form>
              )}

          {/* OTHER 6 CATEGORIES MANUAL FORMS */}
          {activeTab === "manual" &&
            categoryMeta.slug !== "company-info" &&
            categoryMeta.slug !== "products-services" && (
              <form
                onSubmit={safely(handleSaveGenericManualRecord)}
                className="space-y-4 rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Title *</span>
                    <input
                      type="text"
                      required
                      value={recordTitle}
                      onChange={(e) => setRecordTitle(e.target.value)}
                      placeholder={`Enter ${categoryMeta.shortLabel} title…`}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Visibility</span>
                    <Select
                      value={recordVisibility}
                      onValueChange={(v) =>
                        setRecordVisibility(v as VisibilityScope)
                      }
                    >
                      <SelectTrigger className="min-h-[40px] rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="buyer_facing">Buyer Facing</SelectItem>
                        <SelectItem value="public">Public Catalog</SelectItem>
                        <SelectItem value="internal_only">Internal Only</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </div>

                {categoryMeta.slug === "coupons-offers" && (
                  <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs sm:grid-cols-3 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                    <label className="space-y-1">
                      <span className="font-medium">Promo Code</span>
                      <input
                        type="text"
                        value={couponCode}
                        onChange={(e) => setCouponCode(e.target.value)}
                        className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium">Discount Rule</span>
                      <input
                        type="text"
                        value={couponDiscount}
                        onChange={(e) => setCouponDiscount(e.target.value)}
                        className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium">Stackability</span>
                      <input
                        type="text"
                        value={couponStackable}
                        onChange={(e) => setCouponStackable(e.target.value)}
                        className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                  </div>
                )}

                {categoryMeta.slug === "faqs-playbooks" && (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                    <label className="block space-y-1">
                      <span className="font-medium">Customer Question *</span>
                      <input
                        type="text"
                        required
                        value={faqQuestion}
                        onChange={(e) => setFaqQuestion(e.target.value)}
                        className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium">Approved Answer *</span>
                      <textarea
                        rows={2}
                        required
                        value={faqAnswer}
                        onChange={(e) => setFaqAnswer(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="font-medium">Synonyms / Keywords</span>
                        <input
                          type="text"
                          value={faqAliases}
                          onChange={(e) => setFaqAliases(e.target.value)}
                          className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium">Policy Reference</span>
                        <input
                          type="text"
                          value={faqPolicyRef}
                          onChange={(e) => setFaqPolicyRef(e.target.value)}
                          className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {categoryMeta.slug === "brand-collateral" && (
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
                    <label className="block space-y-1">
                      <span className="font-medium">
                        Template Copy (Use {"{{placeholder}}"} variables)
                      </span>
                      <textarea
                        rows={3}
                        value={templateBody}
                        onChange={(e) => setTemplateBody(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                      />
                    </label>
                    {detectedPlaceholders.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-slate-500">
                          Variables:
                        </span>
                        {detectedPlaceholders.map((p) => (
                          <span
                            key={p}
                            className="rounded-md bg-slate-200 px-2 py-0.5 font-mono text-[11px] dark:bg-slate-800"
                          >
                            {p}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Effective From (Optional)</span>
                    <input
                      type="date"
                      value={effectiveFrom}
                      onChange={(e) => setEffectiveFrom(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Effective To (Optional)</span>
                    <input
                      type="date"
                      value={effectiveTo}
                      onChange={(e) => setEffectiveTo(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium">Details &amp; Conditions *</span>
                  <textarea
                    rows={3}
                    required
                    value={recordSummary}
                    onChange={(e) => setRecordSummary(e.target.value)}
                    placeholder="Key terms, eligibility rules, or summary…"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                  />
                </label>

                <div className="flex items-center justify-between pt-1">
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                    {recordVisibility === "internal_only" ? (
                      <>
                        <Lock className="h-3.5 w-3.5 text-rose-500" />
                        Internal only
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                        Ready for workspace lookup
                      </>
                    )}
                  </span>

                  <button
                    type="submit"
                    disabled={
                      !permissions.canEditDrafts ||
                      submitCategoryManualRecord.isPending
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-45 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Save Entry
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>

        {activeTab === "manual" && categoryMeta.slug === "company-info" && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border/85 bg-card/95 px-4 py-3 backdrop-blur-sm dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-border">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    companyAllReady ? "bg-emerald-500" : "bg-indigo-600"
                  }`}
                  style={{ width: `${companyProgressPct}%` }}
                />
              </div>
              <span className="text-[11px] font-medium text-muted-foreground">
                {companyAllReady
                  ? "All mandatory fields ready for AI"
                  : `${companyRequiredChecks.length - companyCompletedCount} mandatory field${
                      companyRequiredChecks.length - companyCompletedCount === 1
                        ? ""
                        : "s"
                    } remaining`}
              </span>
            </div>

            <button
              type="submit"
              form="company-info-form"
              disabled={
                !permissions.canEditDrafts ||
                submitCategoryManualRecord.isPending
              }
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-45 dark:bg-indigo-500 dark:hover:bg-indigo-600"
            >
              {submitCategoryManualRecord.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              {submitCategoryManualRecord.isPending
                ? "Saving Company Info..."
                : "Save Company Info"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
