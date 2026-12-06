"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BadgePercent,
  Building2,
  Download,
  FileSignature,
  FileSpreadsheet,
  Globe,
  Keyboard,
  MapPin,
  PanelLeft,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import {
  COMPANY_INDUSTRIES,
  KNOWLEDGE_CATEGORIES,
  type KnowledgeCategoryMeta,
  type KnowledgeDocItem,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import {
  CategoryIconBadge,
  EmptyCategoryIllustration,
} from "./KnowledgeIllustrations";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BusinessHoursPicker,
  DEFAULT_BUSINESS_HOURS,
  formatBusinessHoursSummary,
  formatDetailedScheduleLines,
  getOpenDayCount,
  type BusinessHoursConfig,
} from "./BusinessHoursPicker";
import styles from "./KnowledgeCenter.module.scss";

interface ManualProductRow {
  id: string;
  sku: string;
  name: string;
  hsn: string;
  unitPriceInr: string;
  discountPct: string;
  stockQty: string;
  specs: string;
}

interface ManualTaxRow {
  id: string;
  hsnCode: string;
  description: string;
  gstPct: string;
  lutEligible: "Yes (0% Export)" | "No";
  notes: string;
}

interface ManualFaqRow {
  id: string;
  question: string;
  answer: string;
  tag: string;
}

function getFileExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf(".");
  return dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : "";
}

function inferDocType(fileName: string): KnowledgeDocItem["docType"] {
  const ext = getFileExtension(fileName);
  if (ext === ".xlsx" || ext === ".xls") return "XLSX";
  if (ext === ".csv") return "CSV";
  if (ext === ".docx" || ext === ".doc") return "DOCX";
  if (ext === ".json") return "JSON";
  if (ext === ".pdf") return "PDF";
  return "SNIPPET";
}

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
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    setKnowledgeDocs,
    markCategoryUploaded,
    showToast,
  } = useWorkspaceShell();

  const [uploadTab, setUploadTab] = React.useState<"file" | "manual">("file");
  const [customTagsInput, setCustomTagsInput] = React.useState("");
  const [isDragging, setIsDragging] = React.useState(false);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = React.useState<File[]>([]);

  // Manual Entry: Products & Services Table Rows
  const [productBatchTitle, setProductBatchTitle] = React.useState(
    "Manual Product & Pricing Sheet"
  );
  const [productRows, setProductRows] = React.useState<ManualProductRow[]>([
    {
      id: "pr-1",
      sku: "",
      name: "",
      hsn: "",
      unitPriceInr: "",
      discountPct: "0",
      stockQty: "",
      specs: "",
    },
  ]);

  // Manual Entry: Tax & HSN Table Rows
  const [taxBatchTitle, setTaxBatchTitle] = React.useState(
    "HSN & GST Slab Rate Table"
  );
  const [taxRows, setTaxRows] = React.useState<ManualTaxRow[]>([
    {
      id: "tx-1",
      hsnCode: "",
      description: "",
      gstPct: "18",
      lutEligible: "Yes (0% Export)",
      notes: "",
    },
  ]);

  // Manual Entry: Coupon & Offer Form
  const [couponCode, setCouponCode] = React.useState("");
  const [couponTitle, setCouponTitle] = React.useState("");
  const [discountType, setDiscountType] = React.useState<
    "percent" | "flat_inr" | "free_shipping"
  >("percent");
  const [discountValue, setDiscountValue] = React.useState("10");
  const [minOrderInr, setMinOrderInr] = React.useState("25000");
  const [validUntil, setValidUntil] = React.useState("2026-12-31");
  const [couponEligibility, setCouponEligibility] = React.useState(
    "All verified B2B workspace quotes"
  );

  // Manual Entry: Company Info Form (Focused B2B Entity Profile for AI)
  const [legalName, setLegalName] = React.useState(companyName);
  const [industryType, setIndustryType] = React.useState("");
  const [websiteUrl, setWebsiteUrl] = React.useState("");
  const [registeredAddress, setRegisteredAddress] = React.useState("");
  const [salesEmail, setSalesEmail] = React.useState("");
  const [supportEmail, setSupportEmail] = React.useState("");
  const [primaryPhone, setPrimaryPhone] = React.useState("");
  const [serviceRegions, setServiceRegions] = React.useState("");
  const [businessHours, setBusinessHours] = React.useState<BusinessHoursConfig>(
    DEFAULT_BUSINESS_HOURS
  );
  const [hoursConfigured, setHoursConfigured] = React.useState(false);
  const [socialPortalUrl, setSocialPortalUrl] = React.useState("");
  const [companyBio, setCompanyBio] = React.useState("");
  const [companyErrors, setCompanyErrors] = React.useState<
    Record<string, string>
  >({});

  // Manual Entry: FAQs & Playbooks Pairs
  const [faqTitle, setFaqTitle] = React.useState("Sales & Tech FAQ Sheet");
  const [faqRows, setFaqRows] = React.useState<ManualFaqRow[]>([
    { id: "fq-1", question: "", answer: "", tag: "General" },
  ]);

  // Manual Entry: Generic Policy / Brand / Custom Snippet Form
  const [snippetTitle, setSnippetTitle] = React.useState("");
  const [snippetSourceUrl, setSnippetSourceUrl] = React.useState("");
  const [snippetBody, setSnippetBody] = React.useState("");

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  if (!categoryMeta) {
    return (
      <main className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <header className={styles.utilityTopBar}>
            <Link href={baseKnowledgePath} className={styles.backRouteLink}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back to Knowledge</span>
            </Link>
          </header>
          <div className={styles.knowledgeScroller}>
            <div className={styles.emptyStateBox}>
              <EmptyCategoryIllustration />
              <div style={{ fontSize: "0.95rem", fontWeight: 700 }}>
                Upload category not found
              </div>
              <Link href={baseKnowledgePath} className={styles.primaryLinkBtn}>
                Return to Knowledge Hub
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const categoryDetailPath = `${baseKnowledgePath}/${categoryMeta.slug}`;

  const handleStageFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setFileError(null);

    const fileArray = Array.from(files);
    const invalidFiles = fileArray.filter((f) => {
      const ext = getFileExtension(f.name);
      return !categoryMeta.acceptedExtensions.includes(ext);
    });

    if (invalidFiles.length > 0) {
      const badNames = invalidFiles.map((f) => f.name).join(", ");
      const msg = categoryMeta.isTabular
        ? `Rejected "${badNames}". ${categoryMeta.label} stores tabular data — only ${categoryMeta.acceptedExtensions.join(", ")} spreadsheet/CSV files are accepted, or switch to Manual Entry.`
        : `Unsupported format for "${badNames}". Accepted formats: ${categoryMeta.acceptedFormats}.`;
      setFileError(msg);
      showToast(
        categoryMeta.isTabular
          ? "Only .xlsx, .xls, or .csv files allowed for this tabular category"
          : "Unsupported file extension for this category"
      );
      return;
    }

    setStagedFiles((prev) => {
      const seen = new Set(
        prev.map((f) => `${f.name}-${f.size}-${f.lastModified}`)
      );
      const uniqueNew = fileArray.filter(
        (f) => !seen.has(`${f.name}-${f.size}-${f.lastModified}`)
      );
      return [...prev, ...uniqueNew];
    });
    showToast(
      `Selected ${fileArray.length} file${fileArray.length === 1 ? "" : "s"} — click Continue to upload`
    );
  };

  const handleRemoveStagedFile = (targetKey: string) => {
    setStagedFiles((prev) =>
      prev.filter(
        (f) => `${f.name}-${f.size}-${f.lastModified}` !== targetKey
      )
    );
  };

  const handleContinueFileUpload = () => {
    if (stagedFiles.length === 0) {
      showToast("Select at least one file before continuing");
      return;
    }

    const parsedTags = customTagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const newDocs: KnowledgeDocItem[] = stagedFiles.map((file, idx) => {
      const sizeKb = Math.max(12, Math.round(file.size / 1024));
      return {
        id: `upload-${Date.now()}-${idx}`,
        fileName: file.name,
        docType: inferDocType(file.name),
        category: categoryMeta.label,
        categorySlug: categoryMeta.slug,
        pagesOrRows: categoryMeta.isTabular
          ? `${sizeKb.toLocaleString("en-IN")} KB · Tabular Indexed`
          : `${sizeKb.toLocaleString("en-IN")} KB · Indexed`,
        updatedAt: "Just now",
        status: "Verified",
        summary: `Uploaded directly into ${categoryMeta.label} for ${companyName}.`,
        chunksCount: Math.max(18, Math.round(sizeKb / 2)),
        priorityPinned: true,
        tags:
          parsedTags.length > 0
            ? parsedTags
            : [
                categoryMeta.shortLabel,
                inferDocType(file.name),
                ...(categoryMeta.isTabular ? ["Tabular"] : []),
              ],
        previewRows: [
          `Category: ${categoryMeta.label}`,
          `Ready for grounded AI retrieval in ${companyName}`,
        ],
      };
    });

    setKnowledgeDocs((prev) => [...newDocs, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    setStagedFiles([]);
    showToast(
      `Uploaded ${newDocs.length} file${newDocs.length === 1 ? "" : "s"} to ${categoryMeta.label}`
    );
    router.push(categoryDetailPath);
  };

  const handleDownloadTemplate = () => {
    const csvBody = [
      categoryMeta.sampleCsvHeader,
      ...categoryMeta.sampleCsvRows,
    ].join("\n");
    const blob = new Blob([csvBody], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${categoryMeta.slug}-sample-template.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${categoryMeta.slug}-sample-template.csv`);
  };

  const handleSaveManualProducts = (event: React.FormEvent) => {
    event.preventDefault();
    const validRows = productRows.filter(
      (r) => r.sku.trim() || r.name.trim()
    );
    if (validRows.length === 0) {
      showToast("Add at least one SKU or Product / Service name");
      return;
    }

    const titleSlug = (productBatchTitle.trim() || "Manual_Product_Catalog").replace(
      /[^a-zA-Z0-9]+/g,
      "_"
    );
    const newDoc: KnowledgeDocItem = {
      id: `manual-prod-${Date.now()}`,
      fileName: `${titleSlug}.csv`,
      docType: "CSV",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${validRows.length} manual table ${validRows.length === 1 ? "row" : "rows"}`,
      updatedAt: "Just now",
      status: "Verified",
      summary: `${validRows.map((r) => `${r.sku || "SKU"} (${r.name || "Item"} · ₹${r.unitPriceInr || "0"})`).slice(0, 3).join("; ")}`,
      chunksCount: validRows.length * 4,
      priorityPinned: true,
      tags: ["Manual Table", "Tabular", categoryMeta.shortLabel],
      previewRows: validRows.map(
        (r) =>
          `${r.sku || "SKU"} · ${r.name || "Item"} · HSN ${r.hsn || "N/A"} · ₹${r.unitPriceInr || "0"} (${r.discountPct || "0"}% disc) · Stock ${r.stockQty || "N/A"}`
      ),
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Saved ${validRows.length} product rows to ${categoryMeta.label}`);
    router.push(categoryDetailPath);
  };

  const handleSaveManualTaxRows = (event: React.FormEvent) => {
    event.preventDefault();
    const validRows = taxRows.filter(
      (r) => r.hsnCode.trim() || r.description.trim()
    );
    if (validRows.length === 0) {
      showToast("Enter at least one HSN/SAC code or description");
      return;
    }

    const titleSlug = (taxBatchTitle.trim() || "Manual_HSN_GST_Table").replace(
      /[^a-zA-Z0-9]+/g,
      "_"
    );
    const newDoc: KnowledgeDocItem = {
      id: `manual-tax-${Date.now()}`,
      fileName: `${titleSlug}.csv`,
      docType: "CSV",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${validRows.length} HSN slab ${validRows.length === 1 ? "row" : "rows"}`,
      updatedAt: "Just now",
      status: "Verified",
      summary: validRows
        .map((r) => `HSN ${r.hsnCode || "N/A"} (${r.gstPct}% GST)`)
        .slice(0, 3)
        .join(", "),
      chunksCount: validRows.length * 4,
      priorityPinned: true,
      tags: ["Manual Table", "Tabular", "GST / HSN"],
      previewRows: validRows.map(
        (r) =>
          `HSN ${r.hsnCode || "N/A"} · ${r.description || "Item"} · ${r.gstPct}% GST · LUT: ${r.lutEligible}${r.notes ? ` · ${r.notes}` : ""}`
      ),
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Saved ${validRows.length} tax rows to ${categoryMeta.label}`);
    router.push(categoryDetailPath);
  };

  const handlePublishCoupon = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanCode = couponCode.trim().toUpperCase();
    const cleanTitle = couponTitle.trim() || `${cleanCode} B2B Promo Scheme`;
    if (!cleanCode) {
      showToast("Enter a coupon code (e.g. MONSOON15)");
      return;
    }

    const benefitLabel =
      discountType === "percent"
        ? `${discountValue || "10"}% Off`
        : discountType === "flat_inr"
          ? `Flat ₹${Number(discountValue || 1000).toLocaleString("en-IN")} Off`
          : "Free Priority Freight";

    const newDoc: KnowledgeDocItem = {
      id: `coupon-${Date.now()}`,
      fileName: `${cleanCode}_${cleanTitle.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`,
      docType: "CSV",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${benefitLabel} · Min ₹${Number(minOrderInr || 0).toLocaleString("en-IN")}`,
      updatedAt: "Just now",
      status: "Verified",
      summary: `${cleanTitle} (${benefitLabel}) · Valid until ${validUntil}. ${couponEligibility}`,
      chunksCount: 12,
      priorityPinned: true,
      tags: ["Manual Entry", "Tabular", cleanCode, benefitLabel],
      previewRows: [
        `Code: ${cleanCode} · Benefit: ${benefitLabel} · Min Order: ₹${Number(minOrderInr || 0).toLocaleString("en-IN")}`,
        `Eligibility: ${couponEligibility} · Expires: ${validUntil}`,
      ],
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Published offer ${cleanCode} to ${categoryMeta.label}`);
    router.push(categoryDetailPath);
  };

  const mandatoryCompletedCount = [
    legalName.trim().length > 0,
    websiteUrl.trim().length > 0,
    industryType.trim().length > 0,
    registeredAddress.trim().length > 0,
    salesEmail.trim().length > 0,
    primaryPhone.trim().length > 0,
    serviceRegions.trim().length > 0,
    hoursConfigured && getOpenDayCount(businessHours) > 0,
    companyBio.trim().length >= 20,
  ].filter(Boolean).length;

  const clearCompanyError = (key: string) => {
    setCompanyErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handlePublishCompanyInfo = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    const cleanLegal = legalName.trim();
    const rawWebsite = websiteUrl.trim();
    const normalizedWebsite =
      rawWebsite && !/^https?:\/\//i.test(rawWebsite)
        ? `https://${rawWebsite}`
        : rawWebsite;
    const rawSocial = socialPortalUrl.trim();
    const normalizedSocial =
      rawSocial && !/^https?:\/\//i.test(rawSocial)
        ? `https://${rawSocial}`
        : rawSocial;

    if (!cleanLegal) {
      nextErrors.legalName = "Legal company name is required.";
    }
    if (!rawWebsite || !/\.[a-z]{2,}/i.test(rawWebsite)) {
      nextErrors.websiteUrl = "Enter your company website (e.g. https://company.com).";
    }
    if (!industryType.trim()) {
      nextErrors.industryType = "Select your primary industry / sector.";
    }
    if (!registeredAddress.trim()) {
      nextErrors.registeredAddress = "Registered office address is required.";
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(salesEmail.trim())) {
      nextErrors.salesEmail = "Enter a valid official sales / RFQ email.";
    }
    if (primaryPhone.trim().replace(/\D/g, "").length < 7) {
      nextErrors.primaryPhone = "Enter a valid business phone number.";
    }
    if (!serviceRegions.trim()) {
      nextErrors.serviceRegions = "Enter cities, states, or countries you serve.";
    }
    if (!hoursConfigured || getOpenDayCount(businessHours) === 0) {
      nextErrors.businessHours =
        "Click to configure your working days and hours.";
    }
    if (companyBio.trim().length < 20) {
      nextErrors.companyBio =
        "Write at least 20 characters describing your company, products & customers.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setCompanyErrors(nextErrors);
      showToast(
        `Complete ${Object.keys(nextErrors).length} required Company Info field${
          Object.keys(nextErrors).length === 1 ? "" : "s"
        } so AI understands your business`
      );
      return;
    }

    setCompanyErrors({});
    const hoursSummary = formatBusinessHoursSummary(businessHours);
    const detailedHours = formatDetailedScheduleLines(businessHours);

    const previewRows: string[] = [
      `Entity: ${cleanLegal} · ${industryType}`,
      `Website: ${normalizedWebsite}`,
      `Registered Office: ${registeredAddress.trim()}`,
      `Service Regions: ${serviceRegions.trim()}`,
      `Contacts: Sales ${salesEmail.trim()}${
        supportEmail.trim() ? ` · Support ${supportEmail.trim()}` : ""
      } · Phone ${primaryPhone.trim()}`,
      `Business Hours: ${hoursSummary}`,
      ...detailedHours,
      ...(normalizedSocial ? [`Portal / Social: ${normalizedSocial}`] : []),
      `Overview: ${companyBio.trim()}`,
    ];

    let websiteHost = rawWebsite;
    try {
      websiteHost = new URL(normalizedWebsite).hostname.replace(/^www\./, "");
    } catch {
      websiteHost = rawWebsite;
    }

    const totalFieldsSaved = previewRows.length;
    const newDoc: KnowledgeDocItem = {
      id: `company-${Date.now()}`,
      fileName: `${cleanLegal.replace(/[^a-zA-Z0-9]+/g, "_")}_Profile.json`,
      docType: "JSON",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${websiteHost} · Verified`,
      updatedAt: "Just now",
      status: "Verified",
      summary: `${cleanLegal} (${industryType}) · ${websiteHost} · ${hoursSummary} · ${registeredAddress.trim()}`,
      chunksCount: Math.max(12, totalFieldsSaved * 2),
      priorityPinned: true,
      tags: ["Manual Entry", "Company Profile", websiteHost, industryType],
      previewRows,
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Saved complete Company Info for ${cleanLegal}`);
    router.push(categoryDetailPath);
  };

  const handleSaveManualFaqs = (event: React.FormEvent) => {
    event.preventDefault();
    const valid = faqRows.filter((r) => r.question.trim() && r.answer.trim());
    if (valid.length === 0) {
      showToast("Enter at least one Question & Approved Answer");
      return;
    }
    const slugTitle = (faqTitle.trim() || "Manual_FAQ_Playbook").replace(
      /[^a-zA-Z0-9]+/g,
      "_"
    );
    const newDoc: KnowledgeDocItem = {
      id: `faq-${Date.now()}`,
      fileName: `${slugTitle}.md`,
      docType: "SNIPPET",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${valid.length} Q&A ${valid.length === 1 ? "pair" : "pairs"} · Manual`,
      updatedAt: "Just now",
      status: "Verified",
      summary: valid.map((v) => `Q: ${v.question}`).slice(0, 2).join(" · "),
      chunksCount: valid.length * 4,
      priorityPinned: true,
      tags: ["Manual Entry", "Q&A"],
      previewRows: valid.map(
        (v) => `[${v.tag || "FAQ"}] Q: ${v.question} — A: ${v.answer}`
      ),
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Saved ${valid.length} Q&A pairs to ${categoryMeta.label}`);
    router.push(categoryDetailPath);
  };

  const handlePublishSnippet = (event: React.FormEvent) => {
    event.preventDefault();
    const title = snippetTitle.trim();
    const body = snippetBody.trim();
    if (!title || !body) {
      showToast("Enter both a title and details");
      return;
    }

    const newDoc: KnowledgeDocItem = {
      id: `snippet-${Date.now()}`,
      fileName: `${title.replace(/[^a-zA-Z0-9]+/g, "_")}.md`,
      docType: "SNIPPET",
      category: categoryMeta.label,
      categorySlug: categoryMeta.slug,
      pagesOrRows: `${Math.max(1, body.split(/\s+/).length)} words · Manual entry`,
      updatedAt: "Just now",
      status: "Verified",
      summary: body.length > 140 ? `${body.slice(0, 140)}…` : body,
      chunksCount: Math.max(6, Math.ceil(body.length / 180)),
      priorityPinned: true,
      tags: [
        "Manual Entry",
        categoryMeta.shortLabel,
        snippetSourceUrl.trim() ? "Web Synced" : "Direct Entry",
      ],
      previewRows: [
        snippetSourceUrl.trim()
          ? `Source URL: ${snippetSourceUrl.trim()}`
          : `Uploaded manually to ${categoryMeta.label}`,
        body,
      ],
    };

    setKnowledgeDocs((prev) => [newDoc, ...prev]);
    markCategoryUploaded(categoryMeta.slug);
    showToast(`Published "${title}" to ${categoryMeta.label}`);
    router.push(categoryDetailPath);
  };

  return (
    <main className={styles.knowledgeStage}>
      <div className={styles.knowledgeFrame}>
        {/* Focused Upload Header */}
        <header className={styles.utilityTopBar}>
          <div className={styles.utilityLeftCluster}>
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className={styles.drawerTriggerMobile}
              aria-label="Open workspace navigation"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>

            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                className={styles.desktopReopenBtn}
                aria-label="Open sidebar drawer"
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>
            ) : null}

            <Link href={categoryDetailPath} className={styles.backRouteLink}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back to {categoryMeta.shortLabel}</span>
            </Link>

            <span className={styles.breadcrumbPill}>
              <span
                className={styles.liveDot}
                style={{ background: categoryMeta.accentColor }}
                aria-hidden="true"
              />
              <span>
                {categoryMeta.manualOnly
                  ? `Setup · ${categoryMeta.label}`
                  : `Upload · ${categoryMeta.label}`}
              </span>
            </span>
          </div>

          <div className={styles.utilityRightCluster}>
            {!categoryMeta.manualOnly ? (
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className={styles.secondaryNavBtn}
              >
                <Download size={14} aria-hidden="true" />
                <span className="hidden sm:inline">Sample CSV</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className={styles.inspectorTriggerMobile}
              aria-label="Open workspace inspector controls"
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scrollable Category-Only Dual Upload (File Upload OR Manual Entry) */}
        <div className={styles.knowledgeScroller}>
          <section className={styles.categoryHeroStrip}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <span
                className={styles.categoryIconWrap}
                style={{
                  width: "42px",
                  height: "42px",
                  borderRadius: "12px",
                  background: `${categoryMeta.accentColor}22`,
                  color: categoryMeta.accentColor,
                }}
              >
                <CategoryIconBadge slug={categoryMeta.slug} size={22} />
              </span>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <h1
                    className={styles.sectionHeading}
                    style={{ fontSize: "1.12rem" }}
                  >
                    {categoryMeta.manualOnly
                      ? `Complete ${categoryMeta.label}`
                      : `Upload ${categoryMeta.label}`}
                  </h1>
                  {categoryMeta.isTabular ? (
                    <span className={styles.tabularBadge}>
                      <FileSpreadsheet size={12} aria-hidden="true" />
                      <span>Tabular Format Required (.xlsx, .xls, .csv)</span>
                    </span>
                  ) : null}
                </div>
                <p
                  className={styles.sectionSubtext}
                  style={{ margin: "2px 0 0", display: "block" }}
                >
                  {categoryMeta.manualOnly
                    ? "Enter your company profile details manually below so AI understands your business accurately."
                    : categoryMeta.isTabular
                      ? `Upload a structured table file (${categoryMeta.acceptedExtensions.join(", ")}) or enter table rows manually below.`
                      : `Accepted files: ${categoryMeta.acceptedFormats} — or enter details manually below.`}
                </p>
              </div>
            </div>
          </section>

          <section className={styles.uploadStudioCard}>
            {/* Dual Ingestion Method Switcher (Manual Only for Company Info) */}
            {!categoryMeta.manualOnly ? (
              <div
                className={styles.studioTabBar}
                role="tablist"
                aria-label="Upload mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={uploadTab === "file"}
                  onClick={() => {
                    setUploadTab("file");
                    setFileError(null);
                  }}
                  className={`${styles.studioTabBtn} ${
                    uploadTab === "file" ? styles.studioTabBtnActive : ""
                  }`}
                >
                  <UploadCloud size={14} aria-hidden="true" />
                  <span>
                    {categoryMeta.isTabular
                      ? "Upload Table File (.xlsx / .csv)"
                      : "Upload File"}
                  </span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={uploadTab === "manual"}
                  onClick={() => {
                    setUploadTab("manual");
                    setFileError(null);
                  }}
                  className={`${styles.studioTabBtn} ${
                    uploadTab === "manual" ? styles.studioTabBtnActive : ""
                  }`}
                >
                  <Keyboard size={14} aria-hidden="true" />
                  <span>
                    {categoryMeta.isTabular ? "Manual Table Entry" : "Manual Entry"}
                  </span>
                </button>
              </div>
            ) : null}

            {!categoryMeta.manualOnly && uploadTab === "file" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {fileError ? (
                  <div role="alert" className={styles.uploadErrorBanner}>
                    <AlertCircle size={16} style={{ flexShrink: 0, marginTop: "1px" }} aria-hidden="true" />
                    <span>{fileError}</span>
                  </div>
                ) : null}

                <label className={styles.fieldLabel}>
                  <span>Tags for this upload (comma-separated, optional)</span>
                  <input
                    type="text"
                    value={customTagsInput}
                    onChange={(e) => setCustomTagsInput(e.target.value)}
                    placeholder={`e.g. FY26, ${categoryMeta.shortLabel}`}
                    className={styles.studioInput}
                  />
                </label>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept={categoryMeta.acceptInputAttr}
                  multiple
                  hidden
                  onChange={(e) => {
                    handleStageFiles(e.target.files);
                    e.target.value = "";
                  }}
                />

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    handleStageFiles(e.dataTransfer.files);
                  }}
                  className={`${styles.dropzoneBox} ${
                    isDragging ? styles.dropzoneBoxDragging : ""
                  }`}
                >
                  {categoryMeta.isTabular ? (
                    <FileSpreadsheet size={28} color="#10b981" aria-hidden="true" />
                  ) : (
                    <UploadCloud size={28} color="#6366f1" aria-hidden="true" />
                  )}
                  <div
                    style={{
                      fontSize: "0.88rem",
                      fontWeight: 700,
                      color: "var(--text-primary)",
                    }}
                  >
                    {categoryMeta.isTabular
                      ? `Drop ${categoryMeta.label} spreadsheets (.xlsx, .xls, .csv) or click to browse`
                      : `Drop ${categoryMeta.label} files here or click to browse`}
                  </div>
                  <div
                    style={{
                      fontSize: "0.75rem",
                      color: "var(--text-tertiary)",
                    }}
                  >
                    Accepted: {categoryMeta.acceptedFormats} · Review files below before clicking Continue
                  </div>
                </div>

                {stagedFiles.length > 0 ? (
                  <div className={styles.stagedFilesList}>
                    {stagedFiles.map((file) => {
                      const fileKey = `${file.name}-${file.size}-${file.lastModified}`;
                      const sizeKb = Math.max(1, Math.round(file.size / 1024));
                      return (
                        <div key={fileKey} className={styles.stagedFileRow}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "10px",
                              minWidth: 0,
                            }}
                          >
                            <span className={styles.docTypeBadge}>
                              {inferDocType(file.name)}
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: "0.8rem",
                                  fontWeight: 600,
                                  color: "var(--text-primary)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {file.name}
                              </div>
                              <div
                                style={{
                                  fontSize: "0.71rem",
                                  color: "var(--text-muted)",
                                }}
                              >
                                {sizeKb.toLocaleString("en-IN")} KB · Ready to upload
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRemoveStagedFile(fileKey)}
                            className={styles.miniBtn}
                            aria-label={`Remove ${file.name}`}
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <div className={styles.uploadActionFooter}>
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                    {stagedFiles.length === 0
                      ? "Select at least one file above to enable Continue."
                      : `${stagedFiles.length} file${
                          stagedFiles.length === 1 ? "" : "s"
                        } selected · Ready to index into ${categoryMeta.label}`}
                  </span>

                  <button
                    type="button"
                    disabled={stagedFiles.length === 0}
                    onClick={handleContinueFileUpload}
                    className={styles.primaryActionBtn}
                  >
                    <span>
                      {stagedFiles.length > 0
                        ? `Continue (${stagedFiles.length})`
                        : "Continue"}
                    </span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : categoryMeta.slug === "products-services" ? (
              <form
                onSubmit={handleSaveManualProducts}
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <label className={styles.fieldLabel}>
                  <span>Table / Price Book Name</span>
                  <input
                    type="text"
                    value={productBatchTitle}
                    onChange={(e) => setProductBatchTitle(e.target.value)}
                    placeholder="e.g. Q4 Industrial Catalog"
                    className={styles.studioInput}
                  />
                </label>

                {productRows.map((row, idx) => (
                  <div key={row.id} className={styles.manualTableCard}>
                    <div className={styles.manualRowHeader}>
                      <span style={{ fontSize: "0.75rem", fontWeight: 700 }}>
                        Product / Service Row #{idx + 1}
                      </span>
                      {productRows.length > 1 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setProductRows((prev) =>
                              prev.filter((r) => r.id !== row.id)
                            )
                          }
                          className={styles.miniBtn}
                          aria-label={`Remove row ${idx + 1}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <div className={styles.manualRowGrid}>
                      <label className={styles.fieldLabel}>
                        <span>SKU / Code</span>
                        <input
                          type="text"
                          value={row.sku}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, sku: e.target.value } : r
                              )
                            )
                          }
                          placeholder="ACT-48V-IND"
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>Product / Service Name</span>
                        <input
                          type="text"
                          value={row.name}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, name: e.target.value } : r
                              )
                            )
                          }
                          placeholder="Industrial Actuator 48V"
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>HSN / SAC Code</span>
                        <input
                          type="text"
                          value={row.hsn}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, hsn: e.target.value } : r
                              )
                            )
                          }
                          placeholder="8501.31"
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>Unit Price (₹)</span>
                        <input
                          type="number"
                          min="0"
                          value={row.unitPriceInr}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, unitPriceInr: e.target.value }
                                  : r
                              )
                            )
                          }
                          placeholder="8400"
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>Tier Discount (%)</span>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={row.discountPct}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, discountPct: e.target.value }
                                  : r
                              )
                            )
                          }
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>Stock Qty / Capacity</span>
                        <input
                          type="text"
                          value={row.stockQty}
                          onChange={(e) =>
                            setProductRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, stockQty: e.target.value }
                                  : r
                              )
                            )
                          }
                          placeholder="240 units"
                          className={styles.studioInput}
                        />
                      </label>
                    </div>
                  </div>
                ))}

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setProductRows((prev) => [
                        ...prev,
                        {
                          id: `pr-${Date.now()}`,
                          sku: "",
                          name: "",
                          hsn: "",
                          unitPriceInr: "",
                          discountPct: "0",
                          stockQty: "",
                          specs: "",
                        },
                      ])
                    }
                    className={styles.secondaryNavBtn}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Add Another Row</span>
                  </button>

                  <button type="submit" className={styles.primaryActionBtn}>
                    <FileSpreadsheet size={15} aria-hidden="true" />
                    <span>Save Product Table</span>
                  </button>
                </div>
              </form>
            ) : categoryMeta.slug === "coupons-offers" ? (
              <form
                onSubmit={handlePublishCoupon}
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <div className={styles.studioFormGrid}>
                  <label className={styles.fieldLabel}>
                    <span>Coupon / Promo Code</span>
                    <input
                      type="text"
                      value={couponCode}
                      onChange={(e) =>
                        setCouponCode(e.target.value.toUpperCase())
                      }
                      placeholder="e.g. MONSOON15"
                      className={styles.studioInput}
                    />
                  </label>

                  <label className={styles.fieldLabel}>
                    <span>Offer Title</span>
                    <input
                      type="text"
                      value={couponTitle}
                      onChange={(e) => setCouponTitle(e.target.value)}
                      placeholder="e.g. Monsoon Bulk Volume Rebate"
                      className={styles.studioInput}
                    />
                  </label>

                  <div className={styles.fieldLabel}>
                    <span>Discount Type</span>
                    <Select
                      value={discountType}
                      onValueChange={(next) =>
                        setDiscountType(
                          next as "percent" | "flat_inr" | "free_shipping"
                        )
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select discount type..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="percent">Percentage Off (%)</SelectItem>
                        <SelectItem value="flat_inr">
                          Flat Rupee Discount (₹)
                        </SelectItem>
                        <SelectItem value="free_shipping">
                          Free Freight / Delivery
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <label className={styles.fieldLabel}>
                    <span>Discount Value</span>
                    <input
                      type="number"
                      min="0"
                      disabled={discountType === "free_shipping"}
                      value={discountValue}
                      onChange={(e) => setDiscountValue(e.target.value)}
                      className={styles.studioInput}
                    />
                  </label>

                  <label className={styles.fieldLabel}>
                    <span>Minimum Order (₹)</span>
                    <input
                      type="number"
                      min="0"
                      value={minOrderInr}
                      onChange={(e) => setMinOrderInr(e.target.value)}
                      className={styles.studioInput}
                    />
                  </label>

                  <label className={styles.fieldLabel}>
                    <span>Valid Until</span>
                    <input
                      type="date"
                      value={validUntil}
                      onChange={(e) => setValidUntil(e.target.value)}
                      className={styles.studioInput}
                    />
                  </label>
                </div>

                <label className={styles.fieldLabel}>
                  <span>Eligibility &amp; Terms</span>
                  <input
                    type="text"
                    value={couponEligibility}
                    onChange={(e) => setCouponEligibility(e.target.value)}
                    className={styles.studioInput}
                  />
                </label>

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="submit" className={styles.primaryActionBtn}>
                    <BadgePercent size={15} aria-hidden="true" />
                    <span>Publish Offer to {categoryMeta.label}</span>
                  </button>
                </div>
              </form>
            ) : categoryMeta.slug === "tax-billing" ? (
              <form
                onSubmit={handleSaveManualTaxRows}
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <label className={styles.fieldLabel}>
                  <span>Tax Matrix Name</span>
                  <input
                    type="text"
                    value={taxBatchTitle}
                    onChange={(e) => setTaxBatchTitle(e.target.value)}
                    className={styles.studioInput}
                  />
                </label>

                {taxRows.map((row, idx) => (
                  <div key={row.id} className={styles.manualTableCard}>
                    <div className={styles.manualRowHeader}>
                      <span style={{ fontSize: "0.75rem", fontWeight: 700 }}>
                        HSN / GST Row #{idx + 1}
                      </span>
                      {taxRows.length > 1 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setTaxRows((prev) =>
                              prev.filter((r) => r.id !== row.id)
                            )
                          }
                          className={styles.miniBtn}
                          aria-label={`Remove tax row ${idx + 1}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <div className={styles.manualRowGrid}>
                      <label className={styles.fieldLabel}>
                        <span>HSN / SAC Code</span>
                        <input
                          type="text"
                          value={row.hsnCode}
                          onChange={(e) =>
                            setTaxRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, hsnCode: e.target.value }
                                  : r
                              )
                            )
                          }
                          placeholder="8501.31"
                          className={styles.studioInput}
                        />
                      </label>
                      <label className={styles.fieldLabel}>
                        <span>Category / Description</span>
                        <input
                          type="text"
                          value={row.description}
                          onChange={(e) =>
                            setTaxRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, description: e.target.value }
                                  : r
                              )
                            )
                          }
                          placeholder="Electric Actuators"
                          className={styles.studioInput}
                        />
                      </label>
                      <div className={styles.fieldLabel}>
                        <span>GST Slab (%)</span>
                        <Select
                          value={row.gstPct}
                          onValueChange={(nextGst) =>
                            setTaxRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, gstPct: nextGst } : r
                              )
                            )
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select GST slab..." />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="18">18% GST</SelectItem>
                            <SelectItem value="12">12% GST</SelectItem>
                            <SelectItem value="5">5% GST</SelectItem>
                            <SelectItem value="0">0% Exempt / LUT</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                ))}

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setTaxRows((prev) => [
                        ...prev,
                        {
                          id: `tx-${Date.now()}`,
                          hsnCode: "",
                          description: "",
                          gstPct: "18",
                          lutEligible: "Yes (0% Export)",
                          notes: "",
                        },
                      ])
                    }
                    className={styles.secondaryNavBtn}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Add HSN Row</span>
                  </button>

                  <button type="submit" className={styles.primaryActionBtn}>
                    <FileSpreadsheet size={15} aria-hidden="true" />
                    <span>Save Tax Matrix</span>
                  </button>
                </div>
              </form>
            ) : categoryMeta.slug === "company-info" ? (
              <form
                onSubmit={handlePublishCompanyInfo}
                noValidate
                style={{ display: "flex", flexDirection: "column", gap: "14px" }}
              >
                {/* Section 1: Identity & Digital Presence */}
                <section className={styles.companySectionCard}>
                  <div className={styles.companySectionHeader}>
                    <span className={styles.companySectionTitle}>
                      <Globe size={15} color="#3b82f6" aria-hidden="true" />
                      <span>1. Company Identity &amp; Website</span>
                    </span>
                    <span className={styles.companySectionHint}>
                      Required fields marked * ground every AI reply &amp; quote
                    </span>
                  </div>

                  <div className={styles.studioFormGrid}>
                    <label className={styles.fieldLabel}>
                      <span>Legal Company Name *</span>
                      <input
                        type="text"
                        required
                        aria-invalid={
                          companyErrors.legalName ? "true" : undefined
                        }
                        value={legalName}
                        onChange={(e) => {
                          setLegalName(e.target.value);
                          clearCompanyError("legalName");
                        }}
                        placeholder={`${companyName} Pvt. Ltd.`}
                        className={`${styles.studioInput} ${
                          companyErrors.legalName
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.legalName ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.legalName}
                        </span>
                      ) : null}
                    </label>

                    <label className={styles.fieldLabel}>
                      <span>Company Website URL *</span>
                      <input
                        type="url"
                        required
                        aria-invalid={
                          companyErrors.websiteUrl ? "true" : undefined
                        }
                        value={websiteUrl}
                        onChange={(e) => {
                          setWebsiteUrl(e.target.value);
                          clearCompanyError("websiteUrl");
                        }}
                        placeholder="https://www.company.com"
                        className={`${styles.studioInput} ${
                          companyErrors.websiteUrl
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.websiteUrl ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.websiteUrl}
                        </span>
                      ) : null}
                    </label>

                    <div className={styles.fieldLabel}>
                      <span>Industry / Sector *</span>
                      <Select
                        value={industryType}
                        onValueChange={(nextIndustry) => {
                          setIndustryType(nextIndustry);
                          clearCompanyError("industryType");
                        }}
                      >
                        <SelectTrigger
                          aria-invalid={
                            companyErrors.industryType ? "true" : undefined
                          }
                        >
                          <SelectValue placeholder="Select your industry..." />
                        </SelectTrigger>
                        <SelectContent>
                          {COMPANY_INDUSTRIES.map((industry) => (
                            <SelectItem key={industry} value={industry}>
                              {industry}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {companyErrors.industryType ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.industryType}
                        </span>
                      ) : null}
                    </div>

                    <label className={styles.fieldLabel}>
                      <span>LinkedIn / Product Portal Link</span>
                      <input
                        type="url"
                        value={socialPortalUrl}
                        onChange={(e) => setSocialPortalUrl(e.target.value)}
                        placeholder="https://linkedin.com/company/your-company"
                        className={styles.studioInput}
                      />
                    </label>
                  </div>
                </section>

                {/* Section 2: Office, Contact Directory & Business Hours */}
                <section className={styles.companySectionCard}>
                  <div className={styles.companySectionHeader}>
                    <span className={styles.companySectionTitle}>
                      <MapPin size={15} color="#8b5cf6" aria-hidden="true" />
                      <span>2. Office, Contacts &amp; Business Hours</span>
                    </span>
                    <span className={styles.companySectionHint}>
                      Primary office, buyer desk &amp; weekly working schedule
                    </span>
                  </div>

                  <div className={styles.studioFormGrid}>
                    <label
                      className={`${styles.fieldLabel} ${styles.fieldSpanFull}`}
                    >
                      <span>Registered Office / Primary Business Address *</span>
                      <input
                        type="text"
                        required
                        aria-invalid={
                          companyErrors.registeredAddress ? "true" : undefined
                        }
                        value={registeredAddress}
                        onChange={(e) => {
                          setRegisteredAddress(e.target.value);
                          clearCompanyError("registeredAddress");
                        }}
                        placeholder="e.g. Plot 42, MIDC Phase II, Chinchwad, Pune, Maharashtra 411019"
                        className={`${styles.studioInput} ${
                          companyErrors.registeredAddress
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.registeredAddress ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.registeredAddress}
                        </span>
                      ) : null}
                    </label>

                    <label className={styles.fieldLabel}>
                      <span>Official Sales / RFQ Email *</span>
                      <input
                        type="email"
                        required
                        aria-invalid={
                          companyErrors.salesEmail ? "true" : undefined
                        }
                        value={salesEmail}
                        onChange={(e) => {
                          setSalesEmail(e.target.value);
                          clearCompanyError("salesEmail");
                        }}
                        placeholder="sales@company.com"
                        className={`${styles.studioInput} ${
                          companyErrors.salesEmail
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.salesEmail ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.salesEmail}
                        </span>
                      ) : null}
                    </label>

                    <label className={styles.fieldLabel}>
                      <span>Primary Phone / WhatsApp Business *</span>
                      <input
                        type="text"
                        required
                        aria-invalid={
                          companyErrors.primaryPhone ? "true" : undefined
                        }
                        value={primaryPhone}
                        onChange={(e) => {
                          setPrimaryPhone(e.target.value);
                          clearCompanyError("primaryPhone");
                        }}
                        placeholder="+91 98200 00000"
                        className={`${styles.studioInput} ${
                          companyErrors.primaryPhone
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.primaryPhone ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.primaryPhone}
                        </span>
                      ) : null}
                    </label>

                    <label className={styles.fieldLabel}>
                      <span>Support / Customer Care Email</span>
                      <input
                        type="email"
                        value={supportEmail}
                        onChange={(e) => setSupportEmail(e.target.value)}
                        placeholder="support@company.com"
                        className={styles.studioInput}
                      />
                    </label>

                    <label className={styles.fieldLabel}>
                      <span>Service Regions / Markets Served *</span>
                      <input
                        type="text"
                        required
                        aria-invalid={
                          companyErrors.serviceRegions ? "true" : undefined
                        }
                        value={serviceRegions}
                        onChange={(e) => {
                          setServiceRegions(e.target.value);
                          clearCompanyError("serviceRegions");
                        }}
                        placeholder="e.g. Pan-India, UAE & Southeast Asia"
                        className={`${styles.studioInput} ${
                          companyErrors.serviceRegions
                            ? styles.studioInputInvalid
                            : ""
                        }`}
                      />
                      {companyErrors.serviceRegions ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.serviceRegions}
                        </span>
                      ) : null}
                    </label>

                    <div
                      className={`${styles.fieldLabel} ${styles.fieldSpanFull}`}
                    >
                      <span>Business Hours *</span>
                      <BusinessHoursPicker
                        value={businessHours}
                        configured={hoursConfigured}
                        hasError={Boolean(companyErrors.businessHours)}
                        onChange={(nextHours) => {
                          setBusinessHours(nextHours);
                          setHoursConfigured(true);
                          clearCompanyError("businessHours");
                        }}
                        onConfirm={() => {
                          setHoursConfigured(true);
                          clearCompanyError("businessHours");
                        }}
                      />
                      {companyErrors.businessHours ? (
                        <span className={styles.fieldErrorText}>
                          {companyErrors.businessHours}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </section>

                {/* Section 3: Company Overview */}
                <section className={styles.companySectionCard}>
                  <div className={styles.companySectionHeader}>
                    <span className={styles.companySectionTitle}>
                      <FileSignature size={15} color="#f59e0b" aria-hidden="true" />
                      <span>3. Company Overview &amp; AI Context</span>
                    </span>
                    <span className={styles.companySectionHint}>
                      Used in AI chat answers, proposal cover notes &amp; buyer intros
                    </span>
                  </div>

                  <label className={styles.fieldLabel}>
                    <span>
                      About Company, Core Offerings, Target Customers &amp; Key USPs *
                    </span>
                    <textarea
                      required
                      aria-invalid={
                        companyErrors.companyBio ? "true" : undefined
                      }
                      value={companyBio}
                      onChange={(e) => {
                        setCompanyBio(e.target.value);
                        clearCompanyError("companyBio");
                      }}
                      placeholder="Describe what your company manufactures or delivers, target buyers, regions served, warranty commitments, typical lead times, and differentiators..."
                      className={`${styles.studioTextarea} ${
                        companyErrors.companyBio
                          ? styles.studioInputInvalid
                          : ""
                      }`}
                    />
                    {companyErrors.companyBio ? (
                      <span className={styles.fieldErrorText}>
                        {companyErrors.companyBio}
                      </span>
                    ) : null}
                  </label>
                </section>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                    <strong>{mandatoryCompletedCount}/9</strong> mandatory fields ready for AI · saved into{" "}
                    <strong>{companyName}</strong>
                  </span>
                  <button type="submit" className={styles.primaryActionBtn}>
                    <Building2 size={15} aria-hidden="true" />
                    <span>Save Complete Company Info</span>
                  </button>
                </div>
              </form>
            ) : categoryMeta.slug === "faqs-playbooks" ? (
              <form
                onSubmit={handleSaveManualFaqs}
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <label className={styles.fieldLabel}>
                  <span>Playbook / FAQ Title</span>
                  <input
                    type="text"
                    value={faqTitle}
                    onChange={(e) => setFaqTitle(e.target.value)}
                    className={styles.studioInput}
                  />
                </label>

                {faqRows.map((row, idx) => (
                  <div key={row.id} className={styles.manualTableCard}>
                    <div className={styles.manualRowHeader}>
                      <span style={{ fontSize: "0.75rem", fontWeight: 700 }}>
                        Q&amp;A Pair #{idx + 1}
                      </span>
                      {faqRows.length > 1 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setFaqRows((prev) =>
                              prev.filter((r) => r.id !== row.id)
                            )
                          }
                          className={styles.miniBtn}
                          aria-label={`Remove FAQ ${idx + 1}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    <label className={styles.fieldLabel}>
                      <span>Customer Question</span>
                      <input
                        type="text"
                        value={row.question}
                        onChange={(e) =>
                          setFaqRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? { ...r, question: e.target.value }
                                : r
                            )
                          )
                        }
                        placeholder="e.g. What is the warranty on 48V actuators?"
                        className={styles.studioInput}
                      />
                    </label>
                    <label className={styles.fieldLabel}>
                      <span>Approved Response</span>
                      <textarea
                        value={row.answer}
                        onChange={(e) =>
                          setFaqRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? { ...r, answer: e.target.value }
                                : r
                            )
                          )
                        }
                        placeholder="Approved company answer for AI quotes & chat..."
                        className={styles.studioTextarea}
                      />
                    </label>
                  </div>
                ))}

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setFaqRows((prev) => [
                        ...prev,
                        {
                          id: `fq-${Date.now()}`,
                          question: "",
                          answer: "",
                          tag: "General",
                        },
                      ])
                    }
                    className={styles.secondaryNavBtn}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Add Q&amp;A Pair</span>
                  </button>

                  <button type="submit" className={styles.primaryActionBtn}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>Save Q&amp;A Playbook</span>
                  </button>
                </div>
              </form>
            ) : (
              <form
                onSubmit={handlePublishSnippet}
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <label className={styles.fieldLabel}>
                  <span>Title ({categoryMeta.label})</span>
                  <input
                    type="text"
                    value={snippetTitle}
                    onChange={(e) => setSnippetTitle(e.target.value)}
                    placeholder={`e.g. Verified ${categoryMeta.shortLabel} Record`}
                    className={styles.studioInput}
                  />
                </label>

                <label className={styles.fieldLabel}>
                  <span>Reference URL (optional)</span>
                  <input
                    type="url"
                    value={snippetSourceUrl}
                    onChange={(e) => setSnippetSourceUrl(e.target.value)}
                    placeholder="https://company.com/reference"
                    className={styles.studioInput}
                  />
                </label>

                <label className={styles.fieldLabel}>
                  <span>{categoryMeta.label} Details</span>
                  <textarea
                    value={snippetBody}
                    onChange={(e) => setSnippetBody(e.target.value)}
                    placeholder={`Enter structured details for ${categoryMeta.label}...`}
                    className={styles.studioTextarea}
                  />
                </label>

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="submit" className={styles.primaryActionBtn}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>Save to {categoryMeta.label}</span>
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
