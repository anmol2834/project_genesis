"use client";

import * as React from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Download,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Filter,
  Info,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  PanelLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import type { Audience } from "@/lib/conversations/api";
import {
  getRfqExportUrl,
  submitConversationTurn,
  uploadConversationAttachment,
} from "@/lib/conversations/api";
import { conversationQueryKeys } from "@/lib/conversations/hooks";
import {
  createQuoteReview,
  decideQuoteApproval,
  formatCurrencyAmount,
  getQuoteDraftPdfUrl,
  type QuotationDraftLibraryItem,
  type QuotationReviewLibraryItem,
  type QuoteApprovalItem,
  type RfqLibraryItem,
} from "@/lib/commercial/api";
import {
  commercialQueryKeys,
  useQuoteApprovals,
  useQuotationLibrary,
  useRfqLibrary,
} from "@/lib/commercial/hooks";
import { describeApiError } from "@/lib/api/errors";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { RfqLedgerCard } from "./RfqLedgerCard";
import { WorkspaceQuoteCard } from "./WorkspaceQuoteCard";
import { EvidenceInspectorModal } from "./EvidenceInspectorModal";
import styles from "./RfqQuotesCenter.module.scss";

type VaultTab = "rfqs" | "drafts" | "reviews" | "approvals";

const SEARCH_SYNTAX_HINTS = [
  { label: "client:", hint: "Client name inside PDF" },
  { label: "gstin:", hint: "15-char GSTIN / Tax ID" },
  { label: "email:", hint: "Contact email" },
  { label: "date:", hint: "DD-MM-YYYY or YYYY-MM-DD" },
  { label: "sku:", hint: "Product / item code" },
  { label: "quote:", hint: "Draft code (QT-...)" },
  { label: "thread:", hint: "Chat thread UUID / prefix" },
  { label: "ref:", hint: "PO / Ref / Enquiry number" },
] as const;

function formatDisplayDate(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatFileSize(bytes: number | null | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes)) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatStatusLabel(value: string): string {
  if (value === "not_required") return "Ready";
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatGrandTotalOrNull(
  amount: string | number | null | undefined,
  currency?: string | null,
): string | null {
  if (amount === null || amount === undefined || amount === "") return null;
  if (!Number.isFinite(Number(amount))) return null;
  return formatCurrencyAmount(amount, currency);
}

function approvalBadgeClass(status: string): string {
  if (status === "approved" || status === "not_required") return styles.badgeEmerald;
  if (status === "pending" || status === "pending_approval") return styles.badgeAmber;
  if (status === "rejected" || status === "failed") return styles.badgeDanger;
  return styles.badgeViolet;
}

function rfqStatusBadgeClass(status: string): string {
  if (status === "completed") return styles.badgeEmerald;
  if (status === "failed" || status === "cancelled") return styles.badgeDanger;
  if (status === "partial") return styles.badgeAmber;
  return styles.badgeViolet;
}

function normalizeTokenQuery(text: string): string[] {
  return text
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function RfqQuotesCenterView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const access = useWorkspaceAccess();
  const userId = access.user.id;
  const canReadKnowledge = useCan("knowledge.read");
  const canApprove = useCan("quotes.approve");

  const {
    baseRoute,
    workspaceId,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    isWorkspaceUnlocked,
    showToast,
  } = useWorkspaceShell();

  const audience: Audience = "buyer";

  // Top tabs (strictly separated views, initialized directly from URL searchParams)
  const [activeTab, setActiveTab] = React.useState<VaultTab>(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "rfqs" || tabParam === "drafts" || tabParam === "reviews" || tabParam === "approvals") {
      return tabParam;
    }
    if (searchParams.get("reviewId")) return "reviews";
    return "rfqs";
  });

  // Search & precision filters
  const [searchInput, setSearchInput] = React.useState<string>(() => searchParams.get("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = React.useState<string>(() => searchParams.get("q") ?? "");
  const [rfqStatusFilter, setRfqStatusFilter] = React.useState<
    "all" | "queued" | "running" | "completed" | "partial" | "failed" | "cancelled"
  >("all");
  const [quoteLinkageFilter, setQuoteLinkageFilter] = React.useState<
    "all" | "quoted" | "in_review" | "not_generated"
  >("all");
  const [draftOriginFilter, setDraftOriginFilter] = React.useState<
    "all" | "rfq_only" | "direct_only"
  >("all");
  const [approvalStatusFilter, setApprovalStatusFilter] = React.useState("all");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");
  const [rfqJobFilter, setRfqJobFilter] = React.useState<{
    id: string;
    label: string;
  } | null>(() => {
    const rfqIdParam = searchParams.get("rfqJobId");
    if (rfqIdParam && searchParams.get("tab") === "drafts") {
      return { id: rfqIdParam, label: `RFQ #${rfqIdParam.slice(0, 8)}` };
    }
    return null;
  });
  const [threadFilter, setThreadFilter] = React.useState<string | null>(
    () => searchParams.get("threadId"),
  );

  // Overlays / interactive workbenches
  const [inspectRfqId, setInspectRfqId] = React.useState<string | null>(() => {
    const rfqIdParam = searchParams.get("rfqJobId");
    if (rfqIdParam && searchParams.get("tab") !== "drafts") return rfqIdParam;
    return null;
  });
  const [selectedReviewModal, setSelectedReviewModal] = React.useState<{
    reviewId: string;
    readOnly: boolean;
  } | null>(() => {
    const reviewIdParam = searchParams.get("reviewId");
    return reviewIdParam ? { reviewId: reviewIdParam, readOnly: false } : null;
  });
  const [inspectEvidenceId, setInspectEvidenceId] = React.useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = React.useState(false);

  // Debounce search query cleanly (220ms)
  React.useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Escape closes the topmost custom overlay cleanly
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (inspectEvidenceId) {
        setInspectEvidenceId(null);
      } else if (uploadOpen) {
        setUploadOpen(false);
      } else if (selectedReviewModal) {
        setSelectedReviewModal(null);
      } else if (inspectRfqId) {
        setInspectRfqId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectEvidenceId, inspectRfqId, selectedReviewModal, uploadOpen]);

  const rfqParams = React.useMemo(
    () => ({
      audience,
      q: debouncedSearch || undefined,
      status: rfqStatusFilter,
      quoteStatus: quoteLinkageFilter,
      threadId: threadFilter ?? undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      limit: 120,
    }),
    [audience, dateFrom, dateTo, debouncedSearch, quoteLinkageFilter, rfqStatusFilter, threadFilter],
  );

  const quotationParams = React.useMemo(
    () => ({
      audience,
      q: debouncedSearch || undefined,
      threadId: threadFilter ?? undefined,
      rfqJobId: rfqJobFilter?.id,
      approvalStatus: approvalStatusFilter,
      linkedToRfq: draftOriginFilter,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      limit: 120,
    }),
    [
      approvalStatusFilter,
      audience,
      dateFrom,
      dateTo,
      debouncedSearch,
      draftOriginFilter,
      rfqJobFilter,
      threadFilter,
    ],
  );

  const rfqLibraryQuery = useRfqLibrary(userId, workspaceId, rfqParams, canReadKnowledge);
  const quotationLibraryQuery = useQuotationLibrary(userId, workspaceId, quotationParams, canReadKnowledge);
  const approvalsQuery = useQuoteApprovals(userId, workspaceId, undefined, canReadKnowledge);

  const rfqItems = React.useMemo(() => rfqLibraryQuery.data?.items ?? [], [rfqLibraryQuery.data]);
  const drafts = React.useMemo(() => quotationLibraryQuery.data?.drafts ?? [], [quotationLibraryQuery.data]);
  const reviews = React.useMemo(() => quotationLibraryQuery.data?.reviews ?? [], [quotationLibraryQuery.data]);
  const unmatchedRfqHints = React.useMemo(
    () => quotationLibraryQuery.data?.unmatchedRfqHints ?? [],
    [quotationLibraryQuery.data],
  );

  const allApprovals = React.useMemo(() => approvalsQuery.data ?? [], [approvalsQuery.data]);
  const filteredApprovals = React.useMemo(() => {
    const tokens = normalizeTokenQuery(debouncedSearch);
    return allApprovals.filter((ap) => {
      if (approvalStatusFilter !== "all" && ap.status !== approvalStatusFilter) return false;
      if (rfqJobFilter && ap.rfq_job_id !== rfqJobFilter.id) return false;
      if (threadFilter && ap.thread_id !== threadFilter) return false;
      if (tokens.length === 0) return true;
      const hay = [
        ap.draft_code,
        ap.buyer_name,
        ap.requester_name,
        ap.requester_email,
        ap.reviewer_name,
        ap.policy_reason,
        ap.decision_note,
        ap.thread_id,
        ap.rfq_job_id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => {
        if (t.includes(":")) {
          const [, v] = t.split(":");
          return !v || hay.includes(v);
        }
        return hay.includes(t);
      });
    });
  }, [allApprovals, approvalStatusFilter, debouncedSearch, rfqJobFilter, threadFilter]);

  const rfqById = React.useMemo(() => {
    const map = new Map<string, RfqLibraryItem>();
    for (const item of rfqItems) map.set(item.id, item);
    return map;
  }, [rfqItems]);

  const inspectedRfq = inspectRfqId ? rfqById.get(inspectRfqId) ?? null : null;

  const invalidateVault = React.useCallback(() => {
    const keys = commercialQueryKeys(userId, workspaceId);
    void queryClient.invalidateQueries({ queryKey: keys.root });
    void queryClient.invalidateQueries({ queryKey: conversationQueryKeys(userId, workspaceId).threads() });
  }, [queryClient, userId, workspaceId]);

  const insertSearchPrefix = (prefix: string) => {
    setSearchInput((prev) => {
      const trimmed = prev.trimEnd();
      if (!trimmed) return prefix;
      if (trimmed.endsWith(prefix)) return prev;
      return `${trimmed} ${prefix}`;
    });
  };

  const handleOpenLinkedQuote = (rfq: RfqLibraryItem) => {
    setRfqJobFilter({
      id: rfq.id,
      label: rfq.files[0]?.fileName ?? `RFQ #${rfq.id.slice(0, 8)}`,
    });
    setActiveTab("drafts");
  };

  const clearAllFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setRfqStatusFilter("all");
    setQuoteLinkageFilter("all");
    setDraftOriginFilter("all");
    setApprovalStatusFilter("all");
    setDateFrom("");
    setDateTo("");
    setRfqJobFilter(null);
    setThreadFilter(null);
  };

  const hasAnyActiveFilter =
    Boolean(debouncedSearch) ||
    rfqStatusFilter !== "all" ||
    quoteLinkageFilter !== "all" ||
    draftOriginFilter !== "all" ||
    approvalStatusFilter !== "all" ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(rfqJobFilter) ||
    Boolean(threadFilter);

  const threadHref = (tid: string) =>
    `${baseRoute}/c/${encodeURIComponent(tid)}`;

  return (
    <main className={styles.rfqStage}>
      <div className={styles.rfqFrame}>
        {/* Top Controls Header */}
        <header className={styles.topControlsBar}>
          <div className={styles.leftControlsCluster}>
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className={styles.mobileOnlyBtn}
              aria-label="Open navigation menu"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>

            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                className={styles.desktopReopenBtn}
                aria-label="Expand workspace sidebar"
                title="Show sidebar"
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>
            ) : null}

            <div className={styles.titleBlock}>
              <h1 className={styles.pageTitle}>
                <FileSpreadsheet size={18} color="var(--selected-violet-accent)" aria-hidden="true" />
                <span>RFQ &amp; Draft Quotes</span>
              </h1>
              <p className={styles.pageSubtitle}>
                Isolated document vault for {companyName} — search by client, GSTIN, email, date, SKU, quote code, or chat thread ID.
              </p>
            </div>
          </div>

          <div className={styles.rightActionsCluster}>
            <button
              type="button"
              onClick={() => invalidateVault()}
              className={styles.ghostBtn}
              title="Refresh RFQs and quotations"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => router.push(baseRoute)}
              className={styles.ghostBtn}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back to Chat</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!isWorkspaceUnlocked) {
                  showToast("Upload Company Info & Catalog first before uploading RFQs.");
                  return;
                }
                setUploadOpen(true);
              }}
              className={styles.primaryBtn}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Upload RFQ</span>
            </button>
          </div>
        </header>

        {/* Fixed Navigation Tabs & Multi-Signal Smart Search */}
        <section className={styles.controlsToolbar} aria-label="Search and filter controls">
          <div className={styles.tabRow}>
            <div className={styles.tabGroup} role="tablist" aria-label="Isolated commercial vaults">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "rfqs"}
                onClick={() => setActiveTab("rfqs")}
                className={`${styles.tabBtn} ${activeTab === "rfqs" ? styles.tabBtnActive : ""}`}
              >
                <span>Uploaded RFQs</span>
                <span className={styles.tabCount}>{rfqItems.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "drafts"}
                onClick={() => setActiveTab("drafts")}
                className={`${styles.tabBtn} ${activeTab === "drafts" ? styles.tabBtnActive : ""}`}
              >
                <span>Draft Quotations</span>
                <span className={styles.tabCount}>{drafts.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "reviews"}
                onClick={() => setActiveTab("reviews")}
                className={`${styles.tabBtn} ${activeTab === "reviews" ? styles.tabBtnActive : ""}`}
              >
                <span>Quote Reviews</span>
                <span className={styles.tabCount}>{reviews.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "approvals"}
                onClick={() => setActiveTab("approvals")}
                className={`${styles.tabBtn} ${activeTab === "approvals" ? styles.tabBtnActive : ""}`}
              >
                <span>Approval Queue</span>
                <span className={styles.tabCount}>{filteredApprovals.length}</span>
              </button>
            </div>

            <span className={styles.isolationNote}>
              <Lock size={12} aria-hidden="true" />
              <span>RFQs &amp; Quotations stay strictly isolated with verified cross-links</span>
            </span>
          </div>

          <div className={styles.searchRow}>
            <div className={styles.searchInputWrap}>
              <Search size={15} className={styles.searchIcon} aria-hidden="true" />
              <input
                type="text"
                role="searchbox"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Exact search: client name, GSTIN, email, date (07-12-2026), SKU, QT code, thread ID, keyword…"
                aria-label="Search RFQs and quotations"
                className={styles.searchInput}
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setDebouncedSearch("");
                  }}
                  className={styles.searchClearBtn}
                  aria-label="Clear search query"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {activeTab === "rfqs" ? (
              <>
                <select
                  aria-label="Filter by RFQ parse status"
                  value={rfqStatusFilter}
                  onChange={(e) =>
                    setRfqStatusFilter(e.target.value as typeof rfqStatusFilter)
                  }
                  className={styles.filterSelect}
                >
                  <option value="all">All Parse Status</option>
                  <option value="completed">Completed</option>
                  <option value="partial">Partial</option>
                  <option value="running">Running</option>
                  <option value="queued">Queued</option>
                  <option value="failed">Failed</option>
                </select>

                <select
                  aria-label="Filter by linked quotation status"
                  value={quoteLinkageFilter}
                  onChange={(e) =>
                    setQuoteLinkageFilter(e.target.value as typeof quoteLinkageFilter)
                  }
                  className={styles.filterSelect}
                >
                  <option value="all">All Quote Status</option>
                  <option value="quoted">Quoted Only</option>
                  <option value="in_review">Quote In Review</option>
                  <option value="not_generated">No Quotation Yet</option>
                </select>
              </>
            ) : (
              <>
                {activeTab !== "approvals" ? (
                  <select
                    aria-label="Filter by RFQ linkage origin"
                    value={draftOriginFilter}
                    onChange={(e) =>
                      setDraftOriginFilter(e.target.value as typeof draftOriginFilter)
                    }
                    className={styles.filterSelect}
                  >
                    <option value="all">All Origins (RFQ &amp; Chat)</option>
                    <option value="rfq_only">Generated From RFQ</option>
                    <option value="direct_only">Direct Chat Quote</option>
                  </select>
                ) : null}

                {activeTab !== "reviews" ? (
                  <select
                    aria-label="Filter by approval status"
                    value={approvalStatusFilter}
                    onChange={(e) => setApprovalStatusFilter(e.target.value)}
                    className={styles.filterSelect}
                  >
                    <option value="all">All Approval States</option>
                    <option value="pending_approval">Pending Approval</option>
                    <option value="pending">Pending (Queue)</option>
                    <option value="approved">Approved</option>
                    <option value="not_required">Ready (No Gate)</option>
                    <option value="revision_requested">Revision Requested</option>
                    <option value="rejected">Rejected</option>
                  </select>
                ) : null}
              </>
            )}

            <input
              type="date"
              aria-label="From date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className={styles.dateInput}
              title="From date"
            />
            <input
              type="date"
              aria-label="To date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className={styles.dateInput}
              title="To date"
            />

            {hasAnyActiveFilter ? (
              <button
                type="button"
                onClick={clearAllFilters}
                className={styles.smallActionBtn}
              >
                <Filter size={12} aria-hidden="true" />
                <span>Reset</span>
              </button>
            ) : null}
          </div>

          <div className={styles.quickTokenRow}>
            <span className={styles.quickTokenLabel}>Precision prefixes:</span>
            {SEARCH_SYNTAX_HINTS.map((item) => (
              <button
                key={item.label}
                type="button"
                title={item.hint}
                onClick={() => insertSearchPrefix(item.label)}
                className={styles.quickTokenChip}
              >
                {item.label}
              </button>
            ))}
          </div>
        </section>

        {/* Only the file viewing area scrolls */}
        <div className={styles.mainScroll}>

          {/* Active Cross-Filter Badge */}
          {rfqJobFilter || threadFilter ? (
            <div className={styles.activeCrossFilterPill}>
              <Sparkles size={13} aria-hidden="true" />
              <span>
                {rfqJobFilter
                  ? `Showing quotations linked strictly to ${rfqJobFilter.label}`
                  : `Filtered to thread #${threadFilter?.slice(0, 8)}`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setRfqJobFilter(null);
                  setThreadFilter(null);
                }}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  display: "inline-flex",
                }}
                aria-label="Clear cross filter"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {/* TAB 1: UPLOADED RFQs (STRICTLY ISOLATED) */}
          {activeTab === "rfqs" ? (
            rfqLibraryQuery.isLoading ? (
              <div className={styles.cardsGrid}>
                <div className={styles.skeletonCard} />
                <div className={styles.skeletonCard} />
              </div>
            ) : rfqItems.length === 0 ? (
              <div className={styles.emptyStateBox}>
                <FileSpreadsheet size={28} strokeWidth={1.6} aria-hidden="true" />
                <strong style={{ color: "var(--text-primary)" }}>
                  {hasAnyActiveFilter ? "No uploaded RFQs match this exact query" : "No RFQs uploaded yet"}
                </strong>
                <p style={{ margin: 0, fontSize: "0.8rem", maxWidth: "460px" }}>
                  {hasAnyActiveFilter
                    ? "Try loosening a filter prefix, checking another date range, or clearing the search bar."
                    : "Upload an Excel, CSV, PDF, Word, or image RFQ sheet to index client contacts, GSTINs, dates, keywords, and match lines against your catalog."}
                </p>
                <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                  {hasAnyActiveFilter ? (
                    <button type="button" onClick={clearAllFilters} className={styles.ghostBtn}>
                      Clear Filters
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (!isWorkspaceUnlocked) {
                          showToast("Upload Company Info & Catalog first before uploading RFQs.");
                          return;
                        }
                        setUploadOpen(true);
                      }}
                      className={styles.primaryBtn}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Upload First RFQ</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className={styles.cardsGrid}>
                {rfqItems.map((rfq) => (
                  <RfqLibraryCard
                    key={rfq.id}
                    rfq={rfq}
                    workspaceId={workspaceId}
                    audience={audience}
                    threadHref={rfq.threadId ? threadHref(rfq.threadId) : null}
                    onInspect={() => setInspectRfqId(rfq.id)}
                    onViewLinkedQuote={() => handleOpenLinkedQuote(rfq)}
                    onPrepareQuote={async () => {
                      try {
                        const review = await createQuoteReview(workspaceId, {
                          rfqJobId: rfq.id,
                          audience,
                        });
                        invalidateVault();
                        setSelectedReviewModal({ reviewId: review.id, readOnly: !rfq.isOwnJob });
                      } catch (err) {
                        showToast(describeApiError(err, "Could not prepare quote from this RFQ."));
                      }
                    }}
                    onOpenReview={(revId) =>
                      setSelectedReviewModal({ reviewId: revId, readOnly: !rfq.isOwnJob })
                    }
                  />
                ))}
              </div>
            )
          ) : null}

          {/* TAB 2: DRAFT QUOTATIONS (STRICTLY ISOLATED) */}
          {activeTab === "drafts" ? (
            <>
              {/* Honest cross-check banner if user searched Draft Quotations and matching RFQs never generated a quote */}
              {debouncedSearch && drafts.length === 0 && unmatchedRfqHints.length > 0 ? (
                <div className={styles.honestHintBanner} role="status">
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700, fontSize: "0.84rem" }}>
                    <Info size={16} aria-hidden="true" />
                    <span>
                      No quotation draft exists yet for &ldquo;{debouncedSearch}&rdquo; — matched {unmatchedRfqHints.length} uploaded RFQ{unmatchedRfqHints.length === 1 ? "" : "s"} without a generated quote:
                    </span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {unmatchedRfqHints.map((hint) => (
                      <div
                        key={hint.rfqJobId}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          flexWrap: "wrap",
                          padding: "9px 12px",
                          borderRadius: "10px",
                          background: "var(--surface-card)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                            {hint.fileNames.join(", ") || `RFQ #${hint.rfqJobId.slice(0, 8)}`}
                          </div>
                          <div style={{ fontSize: "0.73rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                            {hint.shortSummary}
                            {hint.threadTitle ? ` · Thread: ${hint.threadTitle}` : ""}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            onClick={() => setInspectRfqId(hint.rfqJobId)}
                            className={styles.smallActionBtn}
                          >
                            <FileSpreadsheet size={12} aria-hidden="true" />
                            <span>Inspect RFQ</span>
                          </button>
                          {hint.reviewId ? (
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedReviewModal({ reviewId: hint.reviewId!, readOnly: false })
                              }
                              className={styles.smallPrimaryBtn}
                            >
                              <span>Open In-Progress Review</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {quotationLibraryQuery.isLoading ? (
                <div className={styles.cardsGrid}>
                  <div className={styles.skeletonCard} />
                  <div className={styles.skeletonCard} />
                </div>
              ) : drafts.length === 0 ? (
                <div className={styles.emptyStateBox}>
                  <FileCheck2 size={28} strokeWidth={1.6} aria-hidden="true" />
                  <strong style={{ color: "var(--text-primary)" }}>
                    {hasAnyActiveFilter ? "No draft quotations match this exact search" : "No quotation drafts generated yet"}
                  </strong>
                  <p style={{ margin: 0, fontSize: "0.8rem", maxWidth: "460px" }}>
                    {hasAnyActiveFilter
                      ? "Quotations are kept isolated from raw RFQs. Verify your search term or check Uploaded RFQs if a quote has not been confirmed yet."
                      : "Draft quotations appear here after you inspect a Quote Review snapshot and confirm PDF generation."}
                  </p>
                  <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                    {hasAnyActiveFilter ? (
                      <button type="button" onClick={clearAllFilters} className={styles.ghostBtn}>
                        Clear Filters
                      </button>
                    ) : null}
                    <button type="button" onClick={() => setActiveTab("rfqs")} className={styles.smallActionBtn}>
                      <span>Browse Uploaded RFQs</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className={styles.cardsGrid}>
                  {drafts.map((draft) => (
                    <DraftQuotationCard
                      key={draft.id}
                      draft={draft}
                      workspaceId={workspaceId}
                      audience={audience}
                      quoteWorkspaceHref={`/w/${encodeURIComponent(access.workspace.slug)}/quotes/${encodeURIComponent(draft.reviewId)}`}
                      threadHref={draft.threadId ? threadHref(draft.threadId) : null}
                      onOpenSourceRfq={() => {
                        if (draft.rfqJobId) setInspectRfqId(draft.rfqJobId);
                      }}
                      onOpenReview={() =>
                        setSelectedReviewModal({
                          reviewId: draft.reviewId,
                          readOnly: !draft.isOwnDraft,
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </>
          ) : null}

          {/* TAB 3: QUOTE REVIEWS */}
          {activeTab === "reviews" ? (
            quotationLibraryQuery.isLoading ? (
              <div className={styles.cardsGrid}>
                <div className={styles.skeletonCard} />
                <div className={styles.skeletonCard} />
              </div>
            ) : reviews.length === 0 ? (
              <div className={styles.emptyStateBox}>
                <ClipboardCheck size={28} strokeWidth={1.6} aria-hidden="true" />
                <strong style={{ color: "var(--text-primary)" }}>
                  {hasAnyActiveFilter ? "No quote reviews match this filter" : "No quote reviews yet"}
                </strong>
                <p style={{ margin: 0, fontSize: "0.8rem", maxWidth: "460px" }}>
                  Upload an RFQ or ask ProxiPilot in chat to create a quote review snapshot so you can verify stock, quantities, buyer details, and PDF layout.
                </p>
              </div>
            ) : (
              <div className={styles.cardsGrid}>
                {reviews.map((rev) => (
                  <QuoteReviewCard
                    key={rev.id}
                    review={rev}
                    threadHref={rev.threadId ? threadHref(rev.threadId) : null}
                    onOpenSourceRfq={() => {
                      if (rev.rfqJobId) setInspectRfqId(rev.rfqJobId);
                    }}
                    onOpenWorkbench={() =>
                      setSelectedReviewModal({
                        reviewId: rev.id,
                        readOnly: !rev.isOwnReview,
                      })
                    }
                  />
                ))}
              </div>
            )
          ) : null}

          {/* TAB 4: APPROVAL QUEUE */}
          {activeTab === "approvals" ? (
            approvalsQuery.isLoading ? (
              <div className={styles.cardsGrid}>
                <div className={styles.skeletonCard} />
                <div className={styles.skeletonCard} />
              </div>
            ) : filteredApprovals.length === 0 ? (
              <div className={styles.emptyStateBox}>
                <ShieldCheck size={28} strokeWidth={1.6} aria-hidden="true" />
                <strong style={{ color: "var(--text-primary)" }}>
                  Approval queue is clear
                </strong>
                <p style={{ margin: 0, fontSize: "0.8rem", maxWidth: "460px" }}>
                  When discount thresholds or manager gates apply, quotation approvals appear here for Owner/Admin sign-off with complete thread and RFQ audit context.
                </p>
              </div>
            ) : (
              <div className={styles.cardsGrid}>
                {filteredApprovals.map((ap) => (
                  <ApprovalQueueCard
                    key={ap.id}
                    approval={ap}
                    workspaceId={workspaceId}
                    audience={audience}
                    currentUserId={userId}
                    canApprove={canApprove}
                    threadHref={ap.thread_id ? threadHref(ap.thread_id) : null}
                    onOpenReview={() =>
                      setSelectedReviewModal({
                        reviewId: ap.review_id,
                        readOnly: ap.requested_by !== userId,
                      })
                    }
                    onOpenSourceRfq={() => {
                      if (ap.rfq_job_id) setInspectRfqId(ap.rfq_job_id);
                    }}
                    onDecided={() => {
                      invalidateVault();
                    }}
                    onToast={showToast}
                  />
                ))}
              </div>
            )
          ) : null}
        </div>
      </div>

      {/* OVERLAY 1: RFQ Document Intelligence & Line Ledger */}
      {inspectRfqId ? (
        <RfqInspectOverlay
          rfqId={inspectRfqId}
          rfq={inspectedRfq}
          userId={userId}
          workspaceId={workspaceId}
          audience={audience}
          threadHref={inspectedRfq?.threadId ? threadHref(inspectedRfq.threadId) : null}
          onClose={() => setInspectRfqId(null)}
          onOpenLinkedQuote={() => {
            if (inspectedRfq) {
              setInspectRfqId(null);
              handleOpenLinkedQuote(inspectedRfq);
            }
          }}
          onReviewCreated={(reviewId) => {
            setInspectRfqId(null);
            invalidateVault();
            setActiveTab("reviews");
            setSelectedReviewModal({
              reviewId,
              readOnly: inspectedRfq ? !inspectedRfq.isOwnJob : false,
            });
          }}
          onInspectEvidence={(eid) => setInspectEvidenceId(eid)}
          onToast={showToast}
        />
      ) : null}

      {/* OVERLAY 2: Quote Review Workbench (Interactive Snapshot, Stock, Buyer Form & 20 PDF Templates) */}
      {selectedReviewModal
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Quote Review Workbench"
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 8500,
                background: "rgba(15, 23, 42, 0.58)",
                backdropFilter: "blur(5px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "16px",
              }}
              onClick={() => setSelectedReviewModal(null)}
            >
              <div
                style={{
                  width: "min(980px, 100%)",
                  maxHeight: "92dvh",
                  borderRadius: "18px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-card)",
                  boxShadow: "var(--shadow-lg)",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    padding: "14px 18px",
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <ClipboardCheck size={17} color="var(--selected-violet-accent)" aria-hidden="true" />
                    <strong style={{ fontSize: "0.94rem", color: "var(--text-primary)" }}>
                      Quote Review &amp; PDF Builder
                    </strong>
                    {selectedReviewModal.readOnly ? (
                      <span className={`${styles.badgePill} ${styles.badgeAmber}`}>
                        <Lock size={11} aria-hidden="true" />
                        <span>Read-only teammate snapshot</span>
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedReviewModal(null)}
                    className={styles.smallActionBtn}
                    aria-label="Close quote workbench"
                  >
                    <X size={14} aria-hidden="true" />
                    <span>Close</span>
                  </button>
                </div>

                <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "16px 18px" }}>
                  <WorkspaceQuoteCard
                    userId={userId}
                    workspaceId={workspaceId}
                    reviewId={selectedReviewModal.reviewId}
                    audience={audience}
                    readOnly={selectedReviewModal.readOnly}
                    onInspectEvidence={(eid) => setInspectEvidenceId(eid)}
                    onDraftCreated={(draft) => {
                      invalidateVault();
                      showToast(`Generated ${draft.draftCode} (${draft.templateId ?? "template"}).`);
                    }}
                    onToast={showToast}
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* OVERLAY 3: Upload New RFQ Modal */}
      {uploadOpen ? (
        <UploadRfqOverlay
          workspaceId={workspaceId}
          audience={audience}
          onClose={() => setUploadOpen(false)}
          onUploaded={(rfqJobId) => {
            setUploadOpen(false);
            invalidateVault();
            setActiveTab("rfqs");
            if (rfqJobId) setInspectRfqId(rfqJobId);
          }}
          onToast={showToast}
        />
      ) : null}

      {/* Evidence Inspector (always above everything at z-index 10050) */}
      <EvidenceInspectorModal
        workspaceId={workspaceId}
        evidenceId={inspectEvidenceId}
        audience={audience}
        onClose={() => setInspectEvidenceId(null)}
      />
    </main>
  );
}

/* ============================================================================
   CARD COMPONENTS
   ============================================================================ */

function RfqLibraryCard({
  rfq,
  workspaceId,
  audience,
  threadHref,
  onInspect,
  onViewLinkedQuote,
  onPrepareQuote,
  onOpenReview,
}: {
  rfq: RfqLibraryItem;
  workspaceId: string;
  audience: Audience;
  threadHref: string | null;
  onInspect: () => void;
  onViewLinkedQuote: () => void;
  onPrepareQuote: () => Promise<void>;
  onOpenReview: (reviewId: string) => void;
}) {
  const [preparing, setPreparing] = React.useState(false);
  const primaryTitle =
    rfq.files.length > 0
      ? rfq.files.map((f) => f.fileName).join(", ")
      : `RFQ Batch #${rfq.id.slice(0, 8)}`;

  const clientName = rfq.intelligence.clientNames[0] ?? null;
  const unresolvedCount = rfq.clarificationCount + rfq.unmatchedCount + rfq.failedCount;
  const linkedAmount = formatGrandTotalOrNull(
    rfq.quoteLinkage.latestDraftGrandTotal,
    rfq.quoteLinkage.latestDraftCurrency
  );
  const qStatus = rfq.quoteLinkage.quotationStatus;
  const quoteBadge =
    qStatus === "quoted"
      ? {
          cls: styles.badgeEmerald,
          label: `Quoted · ${rfq.quoteLinkage.latestDraftCode ?? "Draft"}`,
        }
      : qStatus === "in_review"
        ? { cls: styles.badgeViolet, label: "Quote In Review" }
        : { cls: styles.badgeAmber, label: "Awaiting Quote" };

  return (
    <article className={styles.recordCard}>
      <div className={styles.recordHeader}>
        <div className={styles.recordIdentity}>
          <span className={styles.recordIconBox}>
            <FileSpreadsheet size={17} aria-hidden="true" />
          </span>
          <div className={styles.recordTitleWrap}>
            <div className={styles.recordTitleRow}>
              <h2 className={styles.recordTitle}>{clientName ? `${clientName} — ${primaryTitle}` : primaryTitle}</h2>
            </div>
            <div className={styles.recordSubMeta}>
              <span>Uploaded {formatDisplayDate(rfq.createdAt)}</span>
              <span>·</span>
              <span>{rfq.verifiedCount}/{rfq.totalLines} lines matched</span>
              {linkedAmount ? (
                <>
                  <span>·</span>
                  <strong style={{ color: "var(--text-primary)" }}>{linkedAmount}</strong>
                </>
              ) : null}
              {!rfq.isOwnJob && rfq.createdByName ? (
                <>
                  <span>·</span>
                  <span style={{ color: "var(--selected-violet-accent)", fontWeight: 600 }}>
                    {rfq.createdByName}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className={styles.badgesRow}>
          <span className={`${styles.badgePill} ${rfqStatusBadgeClass(rfq.status)}`}>
            {formatStatusLabel(rfq.status)}
          </span>
          <span className={`${styles.badgePill} ${quoteBadge.cls}`}>{quoteBadge.label}</span>
        </div>
      </div>

      <p className={styles.summaryBox}>{rfq.intelligence.shortSummary || rfq.summaryText || "RFQ batch parsed and indexed."}</p>

      {/* Essential high-signal chips only (client phone & full metadata stay inside authorized Inspect RFQ detail view) */}
      {(clientName || rfq.intelligence.gstins.length > 0 || rfq.threadId) ? (
        <div className={styles.entitiesStrip}>
          {clientName ? (
            <span key={clientName} className={styles.entityChip} title={clientName}>
              <Building2 size={12} aria-hidden="true" />
              <span>{clientName}</span>
            </span>
          ) : null}
          {rfq.intelligence.gstins.slice(0, 1).map((gstin) => (
            <span key={gstin} className={styles.entityChip} title="GSTIN">
              <ShieldCheck size={12} aria-hidden="true" />
              <span>{gstin}</span>
            </span>
          ))}
          {rfq.threadId ? (
            <span className={styles.entityChip} title={`Thread ID: ${rfq.threadId}`}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>{rfq.threadTitle || `Thread #${rfq.threadId.slice(0, 8)}`}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Match explanation pills during active search */}
      {rfq.matchReasons.length > 0 ? (
        <div className={styles.matchReasonsRow}>
          {rfq.matchReasons.map((reason) => (
            <span key={reason} className={styles.matchReasonChip}>
              <CheckCircle2 size={11} aria-hidden="true" />
              <span>{reason}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div className={styles.recordFooter}>
        <div className={styles.footerBtnGroup}>
          {rfq.quoteLinkage.latestDraftId ? (
            <a
              href={getQuoteDraftPdfUrl(workspaceId, rfq.quoteLinkage.latestDraftId, audience)}
              download
              className={styles.smallPrimaryBtn}
            >
              <Download size={12} aria-hidden="true" />
              <span>Download draft</span>
            </a>
          ) : rfq.quoteLinkage.latestReviewId ? (
            <button
              type="button"
              onClick={() => onOpenReview(rfq.quoteLinkage.latestReviewId!)}
              className={styles.smallPrimaryBtn}
            >
              <ClipboardCheck size={12} aria-hidden="true" />
              <span>Resume quote</span>
            </button>
          ) : unresolvedCount > 0 ? (
            <button type="button" onClick={onInspect} className={styles.smallPrimaryBtn}>
              <AlertCircle size={12} aria-hidden="true" />
              <span>Resolve {unresolvedCount} {unresolvedCount === 1 ? "line" : "lines"}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={preparing || !rfq.isOwnJob || rfq.totalLines === 0}
              onClick={() => {
                setPreparing(true);
                void onPrepareQuote().finally(() => setPreparing(false));
              }}
              className={styles.smallPrimaryBtn}
            >
              {preparing ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <ClipboardCheck size={12} aria-hidden="true" />}
              <span>{preparing ? "Preparing…" : "Prepare quote"}</span>
            </button>
          )}

          <button type="button" onClick={onInspect} className={styles.smallActionBtn}>
            <FileText size={12} aria-hidden="true" />
            <span>Inspect</span>
          </button>

          {threadHref ? (
            <Link href={threadHref} className={styles.smallActionBtn}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>Thread</span>
            </Link>
          ) : null}
        </div>

        <div className={styles.footerBtnGroup}>
          {rfq.quoteLinkage.latestDraftId ? (
            <button
              type="button"
              onClick={onViewLinkedQuote}
              className={styles.smallActionBtn}
            >
              <FileCheck2 size={12} aria-hidden="true" />
              <span>Linked Quote</span>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function DraftQuotationCard({
  draft,
  workspaceId,
  audience,
  quoteWorkspaceHref,
  threadHref,
  onOpenSourceRfq,
  onOpenReview,
}: {
  draft: QuotationDraftLibraryItem;
  workspaceId: string;
  audience: Audience;
  quoteWorkspaceHref: string;
  threadHref: string | null;
  onOpenSourceRfq: () => void;
  onOpenReview: () => void;
}) {
  const sizeStr = formatFileSize(draft.pdfSizeBytes);
  const grandTotal = formatGrandTotalOrNull(draft.totals?.grandTotal, draft.currency);

  return (
    <article className={styles.recordCard}>
      <div className={styles.recordHeader}>
        <div className={styles.recordIdentity}>
          <span className={`${styles.recordIconBox} ${styles.recordIconBoxTeal}`}>
            <FileCheck2 size={17} aria-hidden="true" />
          </span>
          <div className={styles.recordTitleWrap}>
            <div className={styles.recordTitleRow}>
              <h2 className={styles.recordTitle}>
                {draft.buyerName || "Draft Quotation"}
              </h2>
              <span className={styles.codePill}>
                {draft.draftCode} · v{draft.versionNumber}
              </span>
            </div>
            <div className={styles.recordSubMeta}>
              <span>
                {draft.lifecycleState === "issued" && draft.issuedAt
                  ? `Issued ${formatDisplayDate(draft.issuedAt)}`
                  : `Draft · ${formatDisplayDate(draft.createdAt)}`}
              </span>
              <span>·</span>
              <span>{draft.lineCount} item{draft.lineCount === 1 ? "" : "s"}</span>
              {grandTotal ? (
                <>
                  <span>·</span>
                  <strong style={{ color: "var(--text-primary)" }}>{grandTotal}</strong>
                </>
              ) : null}
              <span>·</span>
              <span>
                {draft.rfqJobId
                  ? `From RFQ: ${draft.linkedRfqFileNames[0] ?? `#${draft.rfqJobId.slice(0, 8)}`}`
                  : "Direct Chat Quote"}
              </span>
              {!draft.isOwnDraft && draft.createdByName ? (
                <>
                  <span>·</span>
                  <span style={{ color: "var(--selected-violet-accent)", fontWeight: 600 }}>
                    {draft.createdByName}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className={styles.badgesRow}>
          <span className={`${styles.badgePill} ${approvalBadgeClass(draft.approvalStatus)}`}>
            {formatStatusLabel(draft.approvalStatus)}
          </span>
          <span
            className={`${styles.badgePill} ${
              draft.pdfStatus === "ready"
                ? styles.badgeTeal
                : draft.pdfStatus === "failed"
                  ? styles.badgeDanger
                  : styles.badgeViolet
            }`}
          >
            {draft.pdfStatus === "ready"
              ? `PDF Ready${sizeStr ? ` · ${sizeStr}` : ""}`
              : `PDF ${formatStatusLabel(draft.pdfStatus)}`}
          </span>
        </div>
      </div>

      {/* Essential chips only (phone, address & extracted keywords stay searchable & inside Inspect modal) */}
      {(draft.buyerTaxId || draft.buyerEmail || draft.threadId) ? (
        <div className={styles.entitiesStrip}>
          {draft.buyerTaxId ? (
            <span className={styles.entityChip}>
              <ShieldCheck size={12} aria-hidden="true" />
              <span>{draft.buyerTaxId}</span>
            </span>
          ) : null}
          {draft.buyerEmail ? (
            <span className={styles.entityChip} title={draft.buyerEmail}>
              <Mail size={12} aria-hidden="true" />
              <span>{draft.buyerEmail}</span>
            </span>
          ) : null}
          {draft.threadId ? (
            <span className={styles.entityChip} title={`Thread ID: ${draft.threadId}`}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>{draft.threadTitle || `Thread #${draft.threadId.slice(0, 8)}`}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      {draft.matchReasons.length > 0 ? (
        <div className={styles.matchReasonsRow}>
          {draft.matchReasons.map((reason) => (
            <span key={reason} className={styles.matchReasonChip}>
              <CheckCircle2 size={11} aria-hidden="true" />
              <span>{reason}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div className={styles.recordFooter}>
        <div className={styles.footerBtnGroup}>
          <a
            href={getQuoteDraftPdfUrl(workspaceId, draft.id, audience)}
            download
            className={styles.smallPrimaryBtn}
          >
            <Download size={12} aria-hidden="true" />
            <span>Download PDF</span>
          </a>
          <Link href={quoteWorkspaceHref} className={styles.smallActionBtn}>
            <FileText size={12} aria-hidden="true" />
            <span>Open Workspace</span>
          </Link>
          <button type="button" onClick={onOpenReview} className={styles.smallActionBtn}>
            <ExternalLink size={12} aria-hidden="true" />
            <span>Inspect Snapshot</span>
          </button>
        </div>

        <div className={styles.footerBtnGroup}>
          {draft.rfqJobId ? (
            <button type="button" onClick={onOpenSourceRfq} className={styles.smallActionBtn}>
              <FileSpreadsheet size={12} aria-hidden="true" />
              <span>Source RFQ</span>
            </button>
          ) : null}
          {threadHref ? (
            <Link href={threadHref} className={styles.smallActionBtn}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>Open Thread</span>
            </Link>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function QuoteReviewCard({
  review,
  threadHref,
  onOpenSourceRfq,
  onOpenWorkbench,
}: {
  review: QuotationReviewLibraryItem;
  threadHref: string | null;
  onOpenSourceRfq: () => void;
  onOpenWorkbench: () => void;
}) {
  const grandTotal = formatGrandTotalOrNull(review.totals?.grandTotal, review.currency);

  return (
    <article className={styles.recordCard}>
      <div className={styles.recordHeader}>
        <div className={styles.recordIdentity}>
          <span className={styles.recordIconBox}>
            <ClipboardCheck size={17} aria-hidden="true" />
          </span>
          <div className={styles.recordTitleWrap}>
            <div className={styles.recordTitleRow}>
              <h2 className={styles.recordTitle}>
                {review.buyerName || "Buyer Name Pending"}
              </h2>
              <span className={styles.codePill}>Rev {review.revision}</span>
            </div>
            <div className={styles.recordSubMeta}>
              <span>{review.lineCount} line{review.lineCount === 1 ? "" : "s"}</span>
              <span>·</span>
              <span>Updated {formatDisplayDate(review.updatedAt)}</span>
              {grandTotal ? (
                <>
                  <span>·</span>
                  <strong style={{ color: "var(--text-primary)" }}>{grandTotal}</strong>
                </>
              ) : null}
              <span>·</span>
              <span>
                {review.rfqJobId
                  ? `From RFQ: ${review.linkedRfqFileNames[0] ?? `#${review.rfqJobId.slice(0, 8)}`}`
                  : "Direct Chat Quote"}
              </span>
            </div>
          </div>
        </div>

        <div className={styles.badgesRow}>
          <span className={`${styles.badgePill} ${approvalBadgeClass(review.status.toLowerCase())}`}>
            {formatStatusLabel(review.status)}
          </span>
          {review.draftCount > 0 ? (
            <span className={`${styles.badgePill} ${styles.badgeEmerald}`}>
              {review.draftCount} Draft{review.draftCount === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
      </div>

      {(review.buyerTaxId || review.buyerEmail || review.unresolvedCount > 0 || (!review.isOwnReview && review.createdByName)) ? (
        <div className={styles.entitiesStrip}>
          {review.buyerTaxId ? (
            <span className={styles.entityChip}>
              <ShieldCheck size={12} aria-hidden="true" />
              <span>{review.buyerTaxId}</span>
            </span>
          ) : null}
          {review.buyerEmail ? (
            <span className={styles.entityChip} title={review.buyerEmail}>
              <Mail size={12} aria-hidden="true" />
              <span>{review.buyerEmail}</span>
            </span>
          ) : null}
          {review.unresolvedCount > 0 ? (
            <span className={`${styles.badgePill} ${styles.badgeAmber}`}>
              <AlertCircle size={11} aria-hidden="true" />
              <span>{review.unresolvedCount} unresolved</span>
            </span>
          ) : null}
          {!review.isOwnReview && review.createdByName ? (
            <span className={styles.entityChip}>
              <Lock size={11} aria-hidden="true" />
              <span>{review.createdByName} · Read-only</span>
            </span>
          ) : null}
        </div>
      ) : null}

      {review.matchReasons.length > 0 ? (
        <div className={styles.matchReasonsRow}>
          {review.matchReasons.map((reason) => (
            <span key={reason} className={styles.matchReasonChip}>
              <CheckCircle2 size={11} aria-hidden="true" />
              <span>{reason}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div className={styles.recordFooter}>
        <button type="button" onClick={onOpenWorkbench} className={styles.smallPrimaryBtn}>
          <ClipboardCheck size={12} aria-hidden="true" />
          <span>{review.isOwnReview ? "Open Quote Workbench" : "Inspect Review"}</span>
        </button>

        <div className={styles.footerBtnGroup}>
          {review.rfqJobId ? (
            <button type="button" onClick={onOpenSourceRfq} className={styles.smallActionBtn}>
              <FileSpreadsheet size={12} aria-hidden="true" />
              <span>Source RFQ</span>
            </button>
          ) : null}
          {threadHref ? (
            <Link href={threadHref} className={styles.smallActionBtn}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>Open Thread</span>
            </Link>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function ApprovalQueueCard({
  approval,
  workspaceId,
  audience,
  currentUserId,
  canApprove,
  threadHref,
  onOpenReview,
  onOpenSourceRfq,
  onDecided,
  onToast,
}: {
  approval: QuoteApprovalItem;
  workspaceId: string;
  audience: Audience;
  currentUserId: string;
  canApprove: boolean;
  threadHref: string | null;
  onOpenReview: () => void;
  onOpenSourceRfq: () => void;
  onDecided: () => void;
  onToast: (msg: string) => void;
}) {
  const [note, setNote] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  const handleDecision = async (decision: "approved" | "rejected" | "revision_requested") => {
    setSubmitting(true);
    try {
      await decideQuoteApproval(workspaceId, approval.id, {
        decision,
        note: note.trim() || undefined,
      });
      onDecided();
      onToast(`Recorded decision: ${decision.replace(/_/g, " ")}`);
    } catch (err) {
      onToast(describeApiError(err, "Could not submit approval decision."));
    } finally {
      setSubmitting(false);
    }
  };

  const grandTotal = formatGrandTotalOrNull(approval.totals_json?.grandTotal, approval.currency);

  return (
    <article className={styles.recordCard}>
      <div className={styles.recordHeader}>
        <div className={styles.recordIdentity}>
          <span className={styles.recordIconBox}>
            <ShieldCheck size={17} aria-hidden="true" />
          </span>
          <div className={styles.recordTitleWrap}>
            <div className={styles.recordTitleRow}>
              <h2 className={styles.recordTitle}>
                {approval.buyer_name || "Quote Approval"}
              </h2>
              <span className={styles.codePill}>
                {approval.draft_code} · v{approval.version_number}
              </span>
            </div>
            <div className={styles.recordSubMeta}>
              <span>Requested by {approval.requester_name || approval.requester_email || "Member"}</span>
              {grandTotal ? (
                <>
                  <span>·</span>
                  <strong style={{ color: "var(--text-primary)" }}>{grandTotal}</strong>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className={styles.badgesRow}>
          <span className={`${styles.badgePill} ${approvalBadgeClass(approval.status)}`}>
            {formatStatusLabel(approval.status)}
          </span>
        </div>
      </div>

      <p className={styles.summaryBox}>{approval.policy_reason}</p>

      {approval.status === "pending" && canApprove ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {approval.requested_by === currentUserId ? (
            <span style={{ fontSize: "0.71rem", color: "var(--text-tertiary)" }}>
              Separation-of-duties policy may require another Owner/Admin to approve drafts you requested.
            </span>
          ) : null}
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional reviewer note or reason…"
            style={{
              height: "34px",
              padding: "0 10px",
              borderRadius: "9px",
              border: "1px solid var(--border-default)",
              background: "var(--surface-sheet)",
              color: "var(--text-primary)",
              fontSize: "0.76rem",
            }}
          />
          <div className={styles.footerBtnGroup}>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleDecision("approved")}
              className={styles.smallPrimaryBtn}
            >
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>Approve</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleDecision("revision_requested")}
              className={styles.smallActionBtn}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Revision</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleDecision("rejected")}
              className={styles.smallActionBtn}
            >
              <XCircle size={12} aria-hidden="true" />
              <span>Reject</span>
            </button>
          </div>
        </div>
      ) : approval.decision_note ? (
        <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
          Reviewer ({approval.reviewer_name || approval.reviewer_email || "Manager"}): {approval.decision_note}
        </div>
      ) : null}

      <div className={styles.recordFooter}>
        <div className={styles.footerBtnGroup}>
          <button type="button" onClick={onOpenReview} className={styles.smallActionBtn}>
            <ExternalLink size={12} aria-hidden="true" />
            <span>Inspect Snapshot</span>
          </button>
          <a
            href={getQuoteDraftPdfUrl(workspaceId, approval.draft_version_id, audience)}
            download
            className={styles.smallActionBtn}
          >
            <Download size={12} aria-hidden="true" />
            <span>PDF</span>
          </a>
        </div>

        <div className={styles.footerBtnGroup}>
          {approval.rfq_job_id ? (
            <button type="button" onClick={onOpenSourceRfq} className={styles.smallActionBtn}>
              <FileSpreadsheet size={12} aria-hidden="true" />
              <span>Source RFQ</span>
            </button>
          ) : null}
          {threadHref ? (
            <Link href={threadHref} className={styles.smallActionBtn}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>Open Thread</span>
            </Link>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/* ============================================================================
   MODAL OVERLAYS
   ============================================================================ */

function RfqInspectOverlay({
  rfqId,
  rfq,
  userId,
  workspaceId,
  audience,
  threadHref,
  onClose,
  onOpenLinkedQuote,
  onReviewCreated,
  onInspectEvidence,
  onToast,
}: {
  rfqId: string;
  rfq: RfqLibraryItem | null;
  userId: string;
  workspaceId: string;
  audience: Audience;
  threadHref: string | null;
  onClose: () => void;
  onOpenLinkedQuote: () => void;
  onReviewCreated: (reviewId: string) => void;
  onInspectEvidence: (eid: string) => void;
  onToast: (msg: string) => void;
}) {
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="RFQ Intelligence and Line Ledger"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 8500,
        background: "rgba(15, 23, 42, 0.58)",
        backdropFilter: "blur(5px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(980px, 100%)",
          maxHeight: "92dvh",
          borderRadius: "18px",
          border: "1px solid var(--border-subtle)",
          background: "var(--surface-card)",
          boxShadow: "var(--shadow-lg)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <FileSpreadsheet size={17} color="var(--selected-violet-accent)" aria-hidden="true" />
              <strong style={{ fontSize: "0.95rem", color: "var(--text-primary)" }}>
                {rfq?.files.map((f) => f.fileName).join(", ") || `RFQ #${rfqId.slice(0, 8)}`}
              </strong>
              {rfq ? (
                <span className={`${styles.badgePill} ${rfqStatusBadgeClass(rfq.status)}`}>
                  {formatStatusLabel(rfq.status)}
                </span>
              ) : null}
            </div>
            <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)", marginTop: "2px" }}>
              RFQ ID: {rfqId}
              {rfq?.threadTitle ? ` · Thread: ${rfq.threadTitle}` : ""}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            {threadHref ? (
              <Link href={threadHref} className={styles.smallActionBtn}>
                <MessageSquare size={12} aria-hidden="true" />
                <span>Open Thread</span>
              </Link>
            ) : null}
            {rfq?.quoteLinkage.latestDraftId ? (
              <button type="button" onClick={onOpenLinkedQuote} className={styles.smallActionBtn}>
                <FileCheck2 size={12} aria-hidden="true" />
                <span>Linked Quote ({rfq.quoteLinkage.latestDraftCode})</span>
              </button>
            ) : null}
            <a href={getRfqExportUrl(workspaceId, rfqId, audience)} download className={styles.smallActionBtn}>
              <Download size={12} aria-hidden="true" />
              <span>Export CSV</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              className={styles.smallActionBtn}
              aria-label="Close RFQ inspection modal"
            >
              <X size={14} aria-hidden="true" />
              <span>Close</span>
            </button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "16px 18px", display: "flex", flexDirection: "column", gap: "14px" }}>
          {rfq ? (
            <>
              <div className={styles.summaryBox}>
                <strong style={{ display: "block", fontSize: "0.74rem", marginBottom: "4px", color: "var(--text-primary)" }}>
                  Document Summary
                </strong>
                {rfq.intelligence.shortSummary}
              </div>

              <div className={styles.intelGrid}>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>Client / Buyer Name</span>
                  <span className={styles.intelValue}>
                    {rfq.intelligence.clientNames.join(", ") || "Not explicitly extracted"}
                  </span>
                </div>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>GSTIN / Tax IDs</span>
                  <span className={styles.intelValue}>
                    {[...rfq.intelligence.gstins, ...rfq.intelligence.taxIds].slice(0, 4).join(", ") || "—"}
                  </span>
                </div>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>Email &amp; Phone</span>
                  <span className={styles.intelValue}>
                    {[...rfq.intelligence.emails, ...rfq.intelligence.phones].slice(0, 3).join(" · ") || "—"}
                  </span>
                </div>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>Document Dates</span>
                  <span className={styles.intelValue}>
                    {rfq.intelligence.documentDateLabels.join(", ") || formatDisplayDate(rfq.createdAt)}
                  </span>
                </div>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>Reference / Enquiry No.</span>
                  <span className={styles.intelValue}>
                    {rfq.intelligence.referenceNumbers.join(", ") || "—"}
                  </span>
                </div>
                <div className={styles.intelCell}>
                  <span className={styles.intelLabel}>Locations &amp; Linked Quote</span>
                  <span className={styles.intelValue}>
                    {rfq.quoteLinkage.latestDraftCode
                      ? `Draft ${rfq.quoteLinkage.latestDraftCode}`
                      : rfq.quoteLinkage.latestReviewId
                        ? "Quote Review In Progress"
                        : "No Quotation Generated Yet"}
                    {rfq.intelligence.locations.length > 0
                      ? ` · ${rfq.intelligence.locations.join(", ")}`
                      : ""}
                  </span>
                </div>
              </div>

              {rfq.intelligence.rawExcerpt ? (
                <details
                  style={{
                    borderRadius: "10px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--surface-sheet)",
                    padding: "9px 12px",
                  }}
                >
                  <summary style={{ cursor: "pointer", fontSize: "0.76rem", fontWeight: 600, color: "var(--text-primary)" }}>
                    View indexed document excerpt &amp; search keywords
                  </summary>
                  <p style={{ margin: "8px 0 0", fontSize: "0.74rem", lineHeight: 1.5, color: "var(--text-secondary)", whiteSpace: "pre-wrap" }}>
                    {rfq.intelligence.rawExcerpt}
                  </p>
                </details>
              ) : null}
            </>
          ) : null}

          <RfqLedgerCard
            userId={userId}
            workspaceId={workspaceId}
            rfqJobId={rfqId}
            audience={audience}
            onInspectEvidence={onInspectEvidence}
            onReviewCreated={onReviewCreated}
            onToast={onToast}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function UploadRfqOverlay({
  workspaceId,
  audience,
  onClose,
  onUploaded,
  onToast,
}: {
  workspaceId: string;
  audience: Audience;
  onClose: () => void;
  onUploaded: (rfqJobId?: string) => void;
  onToast: (msg: string) => void;
}) {
  const [files, setFiles] = React.useState<File[]>([]);
  const [note, setNote] = React.useState("");
  const [progress, setProgress] = React.useState<number>(0);
  const [submitting, setSubmitting] = React.useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      onToast("Select at least one RFQ file (.xlsx, .csv, .pdf, .docx, or image).");
      return;
    }
    setSubmitting(true);
    setProgress(5);
    try {
      const attachmentIds: string[] = [];
      for (let i = 0; i < files.length; i += 1) {
        const res = await uploadConversationAttachment(workspaceId, files[i], {
          onProgress: (pct) => {
            const overall = Math.round(((i + pct / 100) / files.length) * 80);
            setProgress(overall);
          },
        });
        attachmentIds.push(res.attachmentId);
      }

      setProgress(90);
      const turn = await submitConversationTurn(workspaceId, {
        attachmentIds,
        message:
          note.trim() ||
          `Process uploaded RFQ attachment(s): ${files.map((f) => f.name).join(", ")}`,
        requestedAudience: audience,
      });

      setProgress(100);
      onToast("RFQ uploaded, indexed, and linked to a new conversation thread.");
      onUploaded(turn.result?.rfqJobId ?? undefined);
    } catch (err) {
      onToast(describeApiError(err, "Could not upload and index RFQ."));
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Upload RFQ Document"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 8500,
        background: "rgba(15, 23, 42, 0.58)",
        backdropFilter: "blur(5px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          width: "min(520px, 100%)",
          borderRadius: "18px",
          border: "1px solid var(--border-subtle)",
          background: "var(--surface-card)",
          boxShadow: "var(--shadow-lg)",
          padding: "20px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Upload size={17} color="var(--selected-violet-accent)" aria-hidden="true" />
            <strong style={{ fontSize: "0.98rem", color: "var(--text-primary)" }}>
              Upload RFQ to Vault
            </strong>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className={styles.smallActionBtn}
            aria-label="Close upload dialog"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
          ProxiPilot extracts buyer name, GSTIN, email, dates, line items, and keywords cleanly inside a new conversation thread while keeping uploaded RFQs isolated from Quotations.
        </p>

        <label
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "6px",
            padding: "20px 14px",
            borderRadius: "14px",
            border: "1.5px dashed var(--selected-violet-border)",
            background: "var(--surface-sheet)",
            cursor: submitting ? "wait" : "pointer",
            textAlign: "center",
          }}
        >
          <FileSpreadsheet size={22} color="var(--selected-violet-accent)" aria-hidden="true" />
          <span style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--text-primary)" }}>
            {files.length > 0
              ? `${files.length} file${files.length === 1 ? "" : "s"} selected`
              : "Click to choose RFQ files (XLSX, CSV, PDF, DOCX, PNG/JPG)"}
          </span>
          {files.length > 0 ? (
            <span style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              {files.map((f) => f.name).join(", ")}
            </span>
          ) : null}
          <input
            type="file"
            multiple
            accept=".xlsx,.csv,.pdf,.docx,.txt,.md,.jpg,.jpeg,.png"
            disabled={submitting}
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            style={{ display: "none" }}
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
          <span style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--text-secondary)" }}>
            Optional client hint or note
          </span>
          <input
            type="text"
            value={note}
            disabled={submitting}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g., RFQ for Apex Metals · urgent quote needed"
            style={{
              height: "38px",
              padding: "0 11px",
              borderRadius: "10px",
              border: "1px solid var(--border-default)",
              background: "var(--surface-sheet)",
              color: "var(--text-primary)",
              fontSize: "0.8rem",
            }}
          />
        </label>

        {submitting ? (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.76rem", color: "var(--selected-violet-fg)" }}>
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span>Uploading &amp; indexing RFQ ({progress}%)…</span>
          </div>
        ) : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className={styles.ghostBtn}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || files.length === 0}
            className={styles.primaryBtn}
          >
            <Upload size={14} aria-hidden="true" />
            <span>{submitting ? "Uploading…" : "Upload & Index RFQ"}</span>
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
