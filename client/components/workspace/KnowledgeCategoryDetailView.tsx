"use client";

import * as React from "react";
import Link from "next/link";
import {
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileSpreadsheet,
  Loader2,
  Menu,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import type {
  EvidenceReference,
  KnowledgeCategoryRecord,
} from "@/lib/knowledge/contracts";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { describeApiError } from "@/lib/api/errors";
import {
  useCategorySources,
  useInfiniteSourceDetail,
  useKnowledgeMutations,
} from "@/lib/knowledge/hooks";
import { KNOWLEDGE_CATEGORIES, type KnowledgeCategoryMeta } from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useBusinessType } from "./WorkspaceAccessContext";
import {
  CategoryIconBadge,
  EmptyCategoryIllustration,
} from "./KnowledgeIllustrations";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import { KnowledgeEvidenceDrawer } from "./KnowledgeEvidenceDrawer";
import {
  CommercialValueCell,
  FreshnessBadge,
  ImportLifecycleBadge,
  TaxStateBadge,
  VisibilityBadge,
} from "./knowledge-ui";
import styles from "./KnowledgeCenter.module.scss";

function formatAddedDate(value: string): string {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(dt);
}

export function KnowledgeCategoryDetailView() {
  const params = useParams<{ category?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();

  const categoryParam =
    typeof params?.category === "string" ? params.category : "";
  const categoryMeta: KnowledgeCategoryMeta | undefined = React.useMemo(
    () => KNOWLEDGE_CATEGORIES.find((c) => c.slug === categoryParam),
    [categoryParam]
  );

  const {
    rawSlug,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    askAiInWorkspace,
    showToast,
  } = useWorkspaceShell();
  const { profile: business } = useBusinessType();
  const isCatalog = categoryMeta?.slug === "products-services";
  const displayLabel = isCatalog ? business.catalogLabel : categoryMeta?.label ?? "";
  const displayDescription = isCatalog ? business.catalogDescription : categoryMeta?.description ?? "";
  const { permissions } = useKnowledgeContext();
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [sourcesExpanded, setSourcesExpanded] = React.useState(false);
  const { toggleSourcePin, deleteSource, retryImport } = useKnowledgeMutations();

  const search = searchParams.get("q") ?? "";
  const status = searchParams.get("status") ?? "all";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const selectedSourceId = searchParams.get("sourceId");

  const updateUrlParams = React.useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [k, v] of Object.entries(updates)) {
        if (!v || v === "all") next.delete(k);
        else next.set(k, v);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const [selectedEvidence, setSelectedEvidence] =
    React.useState<EvidenceReference | null>(null);
  const [mobileEvidenceOpen, setMobileEvidenceOpen] = React.useState(false);
  const [recordSearchInput, setRecordSearchInput] = React.useState("");
  const [debouncedRecordSearch, setDebouncedRecordSearch] = React.useState("");
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedRecordSearch(recordSearchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [recordSearchInput]);

  const sourcesQuery = useCategorySources({
    categorySlug: categoryMeta?.slug ?? "company-info",
    search,
    status,
    page,
    pageSize: 10,
    enabled: permissions.canManage,
  });

  const sourceItems = React.useMemo(
    () => sourcesQuery.data?.items ?? [],
    [sourcesQuery.data],
  );

  // Pick the best default source when none is chosen (prefer sources with live
  // items over failed or 0-item uploads), and recover if a URL sourceId was deleted.
  const bestDefaultSource = React.useMemo(() => {
    return (
      sourceItems.find((s) => s.recordCount > 0) ??
      sourceItems.find((s) => s.importState === "published") ??
      sourceItems[0] ??
      null
    );
  }, [sourceItems]);

  const activeSourceId = React.useMemo(() => {
    if (selectedSourceId) {
      if (sourceItems.length === 0) return selectedSourceId;
      if (sourceItems.some((s) => s.sourceId === selectedSourceId)) {
        return selectedSourceId;
      }
      // URL still points to a source on another page or one that was just deleted;
      // allow sourceDetailQuery to resolve unless we know it was removed.
      return selectedSourceId;
    }
    return bestDefaultSource?.sourceId ?? null;
  }, [selectedSourceId, sourceItems, bestDefaultSource]);

  const BATCH_SIZE = 50;
  const sourceDetailQuery = useInfiniteSourceDetail({
    sourceId: activeSourceId,
    pageSize: BATCH_SIZE,
    search: debouncedRecordSearch,
    enabled: permissions.canManage,
  });

  // If the URL ?sourceId=... no longer exists (e.g. just deleted), switch smoothly
  // to the best remaining live source so items stay visible.
  React.useEffect(() => {
    if (
      selectedSourceId &&
      !sourceDetailQuery.isLoading &&
      sourceDetailQuery.data?.pages[0] === null &&
      bestDefaultSource &&
      bestDefaultSource.sourceId !== selectedSourceId
    ) {
      updateUrlParams({ sourceId: bestDefaultSource.sourceId });
    }
  }, [
    selectedSourceId,
    sourceDetailQuery.isLoading,
    sourceDetailQuery.data,
    bestDefaultSource,
    updateUrlParams,
  ]);

  const allRecords = React.useMemo<KnowledgeCategoryRecord[]>(() => {
    const pages = sourceDetailQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const out: KnowledgeCategoryRecord[] = [];
    for (const p of pages) {
      if (!p) continue;
      for (const rec of p.records) {
        if (seen.has(rec.recordId)) continue;
        seen.add(rec.recordId);
        out.push(rec);
      }
    }
    return out;
  }, [sourceDetailQuery.data]);

  const firstPage = sourceDetailQuery.data?.pages[0] ?? null;
  const totalRecords = firstPage?.totalRecords ?? 0;

  // Dual-trigger infinite scroll: IntersectionObserver + passive scroll fallback
  // anchored to the active scroll container, so batch loading fires reliably on
  // every viewport size, fast wheel scroll, and scrollbar drag.
  const {
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = sourceDetailQuery;

  const fetchingNextRef = React.useRef(false);
  React.useEffect(() => {
    fetchingNextRef.current = isFetchingNextPage;
  }, [isFetchingNextPage]);

  const triggerNextBatch = React.useCallback(() => {
    if (!hasNextPage || fetchingNextRef.current) return;
    fetchingNextRef.current = true;
    void fetchNextPage();
  }, [hasNextPage, fetchNextPage]);

  React.useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !hasNextPage || isFetchingNextPage) return;

    const scroller = scrollerRef.current;
    const scrollerIsScrollable =
      Boolean(scroller) && scroller!.scrollHeight > scroller!.clientHeight + 2;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerNextBatch();
        }
      },
      {
        root: scrollerIsScrollable ? scroller : null,
        rootMargin: "600px 0px",
        threshold: 0,
      },
    );

    observer.observe(sentinel);

    let rafId = 0;
    const checkNearBottom = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        if (scroller && scroller.scrollHeight > scroller.clientHeight + 2) {
          const remaining =
            scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
          if (remaining <= 650) triggerNextBatch();
        } else {
          const rect = sentinel.getBoundingClientRect();
          if (rect.top <= window.innerHeight + 650) triggerNextBatch();
        }
      });
    };

    if (scroller) {
      scroller.addEventListener("scroll", checkNearBottom, { passive: true });
    }
    window.addEventListener("scroll", checkNearBottom, { passive: true });
    // Also check immediately in case the current batch did not yet fill the viewport.
    checkNearBottom();

    return () => {
      observer.disconnect();
      if (scroller) scroller.removeEventListener("scroll", checkNearBottom);
      window.removeEventListener("scroll", checkNearBottom);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [hasNextPage, isFetchingNextPage, triggerNextBatch, allRecords.length, activeSourceId]);

  const defaultEvidence = React.useMemo<EvidenceReference | null>(() => {
    return allRecords[0]?.evidence ?? null;
  }, [allRecords]);

  const effectiveEvidence = selectedEvidence ?? defaultEvidence;
  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  if (!permissions.canManage) {
    return (
      <div className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <WorkspaceRestrictedCard
            title="Knowledge & Catalog is locked"
            description="Only Owners and Admins can inspect individual sources, catalog rows, or uploaded files."
            secondaryHref={`/w/${encodeURIComponent(rawSlug)}/settings/security`}
            secondaryLabel="Security & 2FA"
          />
        </div>
      </div>
    );
  }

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

  const totalPages = Math.max(
    1,
    Math.ceil(
      (sourcesQuery.data?.total ?? 0) / (sourcesQuery.data?.pageSize ?? 10)
    )
  );
  const selectedSource = firstPage?.source ?? null;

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
              href={baseKnowledgePath}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)] dark:hover:bg-[var(--surface-tile-hover)]"
              aria-label="Back to Knowledge Hub"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="flex min-w-0 items-center gap-2.5">
              <CategoryIconBadge slug={categoryMeta.slug} />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100">
                  {displayLabel}
                </h1>
                <p className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                  {displayDescription}
                </p>
              </div>
            </div>
          </div>

          <div className={styles.utilityRightCluster}>
            <Link
              href={`${baseKnowledgePath}/${categoryMeta.slug}/upload`}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{categoryMeta.manualOnly ? "Edit Entry" : "Add / Upload"}</span>
            </Link>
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

        <div ref={scrollerRef} className={styles.knowledgeScroller}>
          <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5">
          {/* Search & Filters */}
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3.5 shadow-2xs sm:flex-row sm:items-center sm:justify-between dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]">
            <label className="relative flex-1">
              <span className="sr-only">Search {displayLabel}</span>
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) =>
                  updateUrlParams({ q: e.target.value || null, page: "1" })
                }
                placeholder={`Search ${categoryMeta.shortLabel}…`}
                className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
              />
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: "all", label: "All" },
                { key: "ready", label: "Ready" },
                { key: "needs_review", label: "Needs Check" },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => updateUrlParams({ status: opt.key, page: "1" })}
                  className={`min-h-[34px] rounded-xl border px-3 py-1 text-xs font-medium transition-colors ${
                    status === opt.key
                      ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-secondary)] dark:hover:bg-[var(--surface-tile-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Empty State vs Populated Split View */}
          {!sourcesQuery.isLoading &&
          (sourcesQuery.data?.items.length ?? 0) === 0 ? (
            <section className="flex flex-col items-center justify-center rounded-2xl border border-slate-200/80 bg-white/95 px-6 py-12 text-center shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]">
              <EmptyCategoryIllustration />
              <h2 className="mt-4 text-base font-semibold text-slate-900 dark:text-slate-100">
                No entries in {displayLabel} yet
              </h2>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {displayDescription.replace(/\.$/, "")}. Add your company&rsquo;s own data or documents to make it searchable.
              </p>
              <Link
                href={`${baseKnowledgePath}/${categoryMeta.slug}/upload`}
                className="mt-5 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                <Plus className="h-4 w-4" />
                Add First {categoryMeta.shortLabel} Entry
              </Link>
            </section>
          ) : (
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
              <div className="min-w-0 space-y-4">
                <section
                  aria-label="Uploaded files and sources"
                  className="rounded-2xl border border-slate-200/90 bg-white/95 p-3.5 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
                >
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-[var(--text-secondary)]">
                        Files &amp; Sources ({sourcesQuery.data?.total ?? 0})
                      </h2>
                      {sourceItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setSourcesExpanded((v) => !v)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-secondary)] dark:hover:bg-[var(--surface-tile-hover)]"
                        >
                          {sourcesExpanded ? (
                            <>
                              Collapse
                              <ChevronUp className="h-3 w-3" />
                            </>
                          ) : (
                            <>
                              Show all ({sourceItems.length})
                              <ChevronDown className="h-3 w-3" />
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    {totalPages > 1 && (
                      <div className="flex items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          disabled={page <= 1}
                          onClick={() =>
                            updateUrlParams({ page: String(page - 1) })
                          }
                          className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                        >
                          Prev
                        </button>
                        <span className="tabular-nums text-slate-600 dark:text-slate-300">
                          {page} / {totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={page >= totalPages}
                          onClick={() =>
                            updateUrlParams({ page: String(page + 1) })
                          }
                          className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                        >
                          Next
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    {(sourcesExpanded
                      ? sourceItems
                      : sourceItems.filter(
                          (s, idx) => s.sourceId === activeSourceId || idx === 0,
                        ).slice(0, 2)
                    ).map((src) => {
                      const isSelected = src.sourceId === activeSourceId;
                      const isFailed = src.importState === "failed";
                      const isProcessing = src.importState === "processing";
                      const isNeedsReview = src.importState === "needs_review";
                      return (
                        <article
                          key={src.sourceId}
                          className={`rounded-xl border px-3 py-2.5 transition-colors ${
                            isSelected
                              ? "border-slate-900 bg-slate-50/90 dark:border-[var(--selected-violet-border)] dark:bg-[var(--surface-tile)]"
                              : "border-slate-200 bg-white hover:bg-slate-50/60 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:hover:bg-[var(--surface-tile)]"
                          }`}
                        >
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedEvidence(null);
                                    setRecordSearchInput("");
                                    setDebouncedRecordSearch("");
                                    updateUrlParams({ sourceId: src.sourceId });
                                  }}
                                  className="max-w-full break-all text-left text-xs font-semibold text-slate-900 hover:underline sm:text-sm dark:text-slate-100"
                                >
                                  {src.displayName}
                                </button>
                                <ImportLifecycleBadge state={src.importState} />
                                <FreshnessBadge state={src.commercialFreshness} />
                                <VisibilityBadge scope={src.visibility} />
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                <span className="font-medium text-slate-700 dark:text-slate-300">
                                  {src.recordCount > 0
                                    ? `${src.recordCount.toLocaleString()} ${src.recordCount === 1 ? "item" : "items"}`
                                    : src.summary}
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  <Calendar className="h-3 w-3" />
                                  {formatAddedDate(src.uploadedAt)}
                                </span>
                                {src.versionNumber > 1 && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                    v{src.versionNumber}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              {isFailed && src.activeImportId ? (
                                <button
                                  type="button"
                                  disabled={retryImport.isPending}
                                  onClick={() => {
                                    retryImport.mutate(src.activeImportId!, {
                                      onSuccess: () => {
                                        showToast("Retrying your file…");
                                        router.push(
                                          `${baseKnowledgePath}/imports/${encodeURIComponent(src.activeImportId!)}`,
                                        );
                                      },
                                      onError: (err) => {
                                        showToast(
                                          describeApiError(
                                            err,
                                            "Please upload the file again.",
                                          ),
                                        );
                                        router.push(
                                          `${baseKnowledgePath}/${categoryMeta.slug}/upload`,
                                        );
                                      },
                                    });
                                  }}
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Try Again
                                </button>
                              ) : (isProcessing || isNeedsReview) && src.activeImportId ? (
                                <Link
                                  href={`${baseKnowledgePath}/imports/${encodeURIComponent(
                                    src.activeImportId
                                  )}`}
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
                                >
                                  <FileSpreadsheet className="h-3 w-3" />
                                  {isProcessing ? "View Progress" : "Quick Check"}
                                </Link>
                              ) : null}

                              {permissions.canEditDrafts && (
                                <>
                                  <button
                                    type="button"
                                    aria-label={
                                      src.pinnedByUser
                                        ? "Unpin source"
                                        : "Pin source"
                                    }
                                    onClick={() =>
                                      toggleSourcePin.mutate(src.sourceId, { onError: (error) => showToast(describeApiError(error, "Could not update the pin")) })
                                    }
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-secondary)]"
                                  >
                                    {src.pinnedByUser ? (
                                      <PinOff className="h-3.5 w-3.5 text-amber-600" />
                                    ) : (
                                      <Pin className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                  {permissions.canPublishAndApprove ? (
                                    confirmDeleteId === src.sourceId ? (
                                      <button
                                        type="button"
                                        aria-label={`Confirm delete ${src.displayName}`}
                                        disabled={deleteSource.isPending}
                                        onClick={() => {
                                          deleteSource.mutate(src.sourceId, {
                                            onSuccess: () => {
                                              setConfirmDeleteId(null);
                                              if (selectedSourceId === src.sourceId) {
                                                updateUrlParams({ sourceId: null });
                                              }
                                              showToast("Removed from workspace.");
                                            },
                                            onError: (error) => {
                                              setConfirmDeleteId(null);
                                              showToast(describeApiError(error, "Could not remove this file"));
                                            },
                                          });
                                        }}
                                        onBlur={() => setConfirmDeleteId((id) => (id === src.sourceId && !deleteSource.isPending ? null : id))}
                                        className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                        {deleteSource.isPending ? "Removing…" : "Remove?"}
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        aria-label="Delete source"
                                        onClick={() => setConfirmDeleteId(src.sourceId)}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:text-rose-600 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-secondary)]"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    )
                                  ) : null}
                                </>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>

                {/* Structured Items for Selected Source (Infinite Batch Loading) */}
                {selectedSource && (
                    <section
                      aria-label="Listed items"
                      className="rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
                    >
                      <div className="mb-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-[var(--text-primary)]">
                            Items · {selectedSource.displayName}
                          </h2>
                          <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-secondary)]">
                            Showing {allRecords.length.toLocaleString()} of{" "}
                            {totalRecords.toLocaleString()}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="relative min-w-[180px] flex-1 sm:w-56 sm:flex-none">
                            <span className="sr-only">Filter items</span>
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                            <input
                              type="search"
                              value={recordSearchInput}
                              onChange={(e) => setRecordSearchInput(e.target.value)}
                              placeholder="Search items, code, details…"
                              className="min-h-[34px] w-full rounded-xl border border-slate-200 bg-slate-50 pr-7 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-[var(--border-default)] dark:bg-[var(--surface-input)] dark:text-[var(--text-primary)]"
                            />
                            {recordSearchInput ? (
                              <button
                                type="button"
                                aria-label="Clear item search"
                                onClick={() => setRecordSearchInput("")}
                                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              askAiInWorkspace(
                                `Summarize entries from "${selectedSource.displayName}".`
                              )
                            }
                            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)] dark:hover:bg-[var(--surface-tile-hover)]"
                          >
                            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                            Ask AI
                          </button>
                        </div>
                      </div>

                      {sourceDetailQuery.isLoading ? (
                        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/50 py-10 text-xs text-slate-500 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:text-[var(--text-secondary)]">
                          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                          <span>Loading items…</span>
                        </div>
                      ) : allRecords.length === 0 && debouncedRecordSearch ? (
                        <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:text-[var(--text-secondary)]">
                          <p>
                            No items matched &ldquo;{debouncedRecordSearch}&rdquo;.
                          </p>
                          <button
                            type="button"
                            onClick={() => setRecordSearchInput("")}
                            className="mt-2 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)]"
                          >
                            Clear search
                          </button>
                        </div>
                      ) : allRecords.length === 0 ? (
                        <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:text-[var(--text-secondary)]">
                          {selectedSource.importState === "failed" ? (
                            <>
                              <AlertTriangle className="h-5 w-5 text-rose-500" />
                              <p className="font-medium text-slate-800 dark:text-slate-200">
                                This upload didn&apos;t finish processing.
                              </p>
                              <p className="max-w-md text-[11px]">
                                Try processing it again, upload a fresh copy, or remove it from the list.
                              </p>
                            </>
                          ) : (
                            <>
                              <UploadCloud className="h-5 w-5 text-slate-400" />
                              <p className="font-medium text-slate-800 dark:text-slate-200">
                                No items are saved under this file.
                              </p>
                              <p className="max-w-md text-[11px]">
                                These items may already be managed by another uploaded file in this category.
                              </p>
                            </>
                          )}
                          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                            {bestDefaultSource &&
                              bestDefaultSource.sourceId !== selectedSource.sourceId &&
                              bestDefaultSource.recordCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedEvidence(null);
                                    updateUrlParams({ sourceId: bestDefaultSource.sourceId });
                                  }}
                                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                                >
                                  View {bestDefaultSource.recordCount.toLocaleString()} items from {bestDefaultSource.displayName}
                                </button>
                              )}
                            <Link
                              href={`${baseKnowledgePath}/${categoryMeta.slug}/upload`}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)]"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              Upload File
                            </Link>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[var(--border-default)]">
                            <table className="w-full border-collapse text-left text-xs">
                              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-[var(--surface-sheet-header)] dark:text-[var(--text-secondary)]">
                                <tr>
                                  <th className="px-2.5 py-2">Item &amp; Details</th>
                                  <th className="px-2.5 py-2">Rate / Stock / Tax</th>
                                  <th className="px-2.5 py-2 text-right">Source</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200 dark:divide-[var(--border-subtle)]">
                                {allRecords.map((rec) => (
                                  <tr
                                    key={rec.recordId}
                                    className={`hover:bg-slate-50/70 dark:hover:bg-[var(--surface-tile)] ${
                                      effectiveEvidence?.evidenceId ===
                                      rec.evidence.evidenceId
                                        ? "bg-amber-50/40 dark:bg-amber-950/20"
                                        : ""
                                    }`}
                                  >
                                    <td className="px-2.5 py-2.5 align-top">
                                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                                        {rec.title}
                                      </p>
                                      <p className="mt-0.5 text-[11px] text-slate-500">
                                        {rec.subtitle}
                                      </p>
                                      <dl className="mt-1.5 space-y-0.5 text-[11px]">
                                        {rec.metadataPairs.map((pair) => (
                                          <div key={pair.label}>
                                            <dt className="inline font-medium text-slate-500">
                                              {pair.label}:{" "}
                                            </dt>
                                            <dd className="inline text-slate-700 dark:text-slate-200">
                                              {pair.value}
                                            </dd>
                                          </div>
                                        ))}
                                      </dl>
                                    </td>
                                    <td className="space-y-1.5 px-2.5 py-2.5 align-top">
                                      {rec.commercialPrice && (
                                        <CommercialValueCell
                                          value={rec.commercialPrice}
                                        />
                                      )}
                                      {rec.stockOrCapacity && (
                                        <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                          {rec.stockOrCapacity.kind === "unknown"
                                            ? `Capacity: Unknown`
                                            : `${rec.stockOrCapacity.available} ${rec.stockOrCapacity.unitLabel}`}
                                        </p>
                                      )}
                                      {rec.taxState && (
                                        <TaxStateBadge state={rec.taxState} />
                                      )}
                                    </td>
                                    <td className="px-2.5 py-2.5 text-right align-top">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedEvidence(rec.evidence);
                                          setMobileEvidenceOpen(true);
                                        }}
                                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)] dark:hover:bg-[var(--surface-tile-hover)]"
                                      >
                                        <Eye className="h-3.5 w-3.5" />
                                        Inspect
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>

                          {/* Infinite Scroll Sentinel & Batch Status Footer */}
                          <div
                            ref={loadMoreSentinelRef}
                            className="mt-3 flex flex-col items-center justify-center gap-2 py-2 text-center"
                          >
                            {sourceDetailQuery.isFetchNextPageError ? (
                              <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                                <span>Could not load the next batch.</span>
                                <button
                                  type="button"
                                  onClick={() => void fetchNextPage()}
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Retry
                                </button>
                              </div>
                            ) : isFetchingNextPage ? (
                              <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-1.5 text-xs font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/40 dark:text-indigo-300">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>
                                  Loading next{" "}
                                  {Math.min(
                                    BATCH_SIZE,
                                    Math.max(0, totalRecords - allRecords.length),
                                  )}{" "}
                                  items…
                                </span>
                              </div>
                            ) : hasNextPage ? (
                              <button
                                type="button"
                                onClick={() => void fetchNextPage()}
                                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)] dark:hover:bg-[var(--surface-tile-hover)]"
                              >
                                Load more (
                                {(totalRecords - allRecords.length).toLocaleString()}{" "}
                                remaining)
                              </button>
                            ) : allRecords.length > 0 ? (
                              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/70 bg-emerald-50/60 px-3 py-1 text-[11px] font-medium text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-300">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  All {totalRecords.toLocaleString()} items loaded
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </>
                      )}
                    </section>
                  )}
              </div>

              <div className="lg:sticky lg:top-0 lg:self-start">
                <KnowledgeEvidenceDrawer
                  evidence={effectiveEvidence}
                  jumpHref={
                    selectedSource?.activeImportId &&
                    selectedSource.importState === "needs_review"
                      ? `${baseKnowledgePath}/imports/${encodeURIComponent(
                          selectedSource.activeImportId
                        )}`
                      : null
                  }
                  mobileOpen={mobileEvidenceOpen}
                  onCloseMobile={() => setMobileEvidenceOpen(false)}
                />
              </div>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
