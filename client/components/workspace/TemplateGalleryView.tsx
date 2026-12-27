"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  CheckCircle2,
  Eye,
  Grid2x2,
  Grid3x3,
  Loader2,
  Lock,
  Maximize2,
  Menu,
  MessageSquare,
  Package,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useInfiniteTemplateCatalog,
  useSelectTemplatePreset,
  useWorkspaceTemplateState,
  type CatalogTemplateSummary,
  type QuoteTemplateCategory,
  type TemplateColorFamily,
  type TemplateStyleTag,
  type WorkspaceQuoteTemplateSchema,
} from "@/lib/quotations/template-api";
import {
  LiveQuoteSheet,
  type LivePreviewSellerContext,
} from "@/lib/quotations/template-renderer";
import { describeApiError } from "@/lib/api/errors";
import { useBusinessType } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { TemplateCustomizerModal } from "./TemplateCustomizerModal";
import styles from "./TemplateGallery.module.scss";

const COLOR_HEX: Record<TemplateColorFamily, string> = {
  slate: "#334155",
  indigo: "#4f46e5",
  emerald: "#059669",
  teal: "#0d9488",
  amber: "#d97706",
  rose: "#e11d48",
  violet: "#7c3aed",
  navy: "#1d4ed8",
  charcoal: "#18181b",
  crimson: "#dc2626",
};

const STYLE_TAGS: Array<"all" | TemplateStyleTag> = [
  "all",
  "Executive",
  "Dark Hero",
  "Minimal",
  "Modern",
  "Luxury",
  "Technical",
  "Bold",
  "Editorial",
  "Compact",
  "Vibrant",
];

/**
 * Renders the ACTUAL crisp live quotation preview inside each gallery card
 * scaled precisely to the card width — powered by the ONE-TIME fetched
 * workspace `companyInfo` & `logo` with ZERO per-card API calls.
 */
const CardLivePreview = React.memo(function CardLivePreview({
  item,
  seller,
}: {
  item: CatalogTemplateSummary;
  seller: LivePreviewSellerContext;
}) {
  const frameRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.28);

  React.useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const updateScale = () => {
      const w = el.clientWidth;
      if (w > 20) setScale(w / 794);
    };
    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={frameRef} className={styles.cardLiveFrame}>
      <div
        className={styles.cardLiveScale}
        style={{ transform: `scale(${scale})` }}
      >
        <LiveQuoteSheet schema={item.schema} seller={seller} compact />
      </div>
    </div>
  );
});

function activeSchemaToCatalogCard(schema: WorkspaceQuoteTemplateSchema): CatalogTemplateSummary {
  return {
    id: schema.id,
    name: schema.name,
    category: schema.category,
    styleTag: schema.styleTag,
    colorFamily: schema.colorFamily,
    headerLayout: schema.theme.headerLayout,
    tableStyle: schema.theme.tableStyle,
    pageFrame: schema.theme.pageFrame,
    density: schema.theme.density,
    primaryColor: schema.theme.primaryColor,
    accentColor: schema.theme.accentColor,
    pageBg: schema.theme.pageBg,
    surfaceBg: schema.theme.surfaceBg,
    headerTextColor: schema.theme.headerTextColor,
    fontFamily: schema.theme.fontFamily,
    headingFontFamily: schema.theme.headingFontFamily,
    documentTitle: schema.labels.documentTitle,
    watermarkDefault: schema.watermark.enabled,
    schema,
  };
}

export function TemplateGalleryView() {
  const router = useRouter();
  const { workspaceId, companyName, baseRoute, setMobileSidebarOpen, showToast } =
    useWorkspaceShell();
  const { businessType } = useBusinessType();

  const isProductLocked = businessType === "service";
  const isServiceLocked = businessType === "product";
  const [preferredCategory, setPreferredCategory] = React.useState<QuoteTemplateCategory>(
    () => (businessType === "service" ? "service" : "product")
  );
  const category: QuoteTemplateCategory = isProductLocked
    ? "service"
    : isServiceLocked
      ? "product"
      : preferredCategory;
  const [styleFilter, setStyleFilter] = React.useState<"all" | TemplateStyleTag>("all");
  const [colorFilter, setColorFilter] = React.useState<"all" | TemplateColorFamily>("all");
  const [searchText, setSearchText] = React.useState("");
  const [deferredSearch, setDeferredSearch] = React.useState("");
  const [gridCols, setGridCols] = React.useState<3 | 4>(4);

  const [demoTemplate, setDemoTemplate] = React.useState<CatalogTemplateSummary | null>(null);
  const [customizerOpen, setCustomizerOpen] = React.useState(false);
  const [activatingId, setActivatingId] = React.useState<string | null>(null);
  const [justActivatedId, setJustActivatedId] = React.useState<string | null>(null);
  const [demoManualZoom, setDemoManualZoom] = React.useState<number | null>(null);
  const [demoFitZoom, setDemoFitZoom] = React.useState(0.9);
  const [demoArtboardHeight, setDemoArtboardHeight] = React.useState(1123);
  const demoViewportRef = React.useRef<HTMLDivElement>(null);
  const demoArtboardRef = React.useRef<HTMLDivElement>(null);
  const effectiveDemoZoom = demoManualZoom ?? demoFitZoom;

  React.useEffect(() => {
    const t = window.setTimeout(() => setDeferredSearch(searchText), 200);
    return () => window.clearTimeout(t);
  }, [searchText]);

  // ONE-TIME workspace state fetch — shared across ALL 200 cards & Demo modal (0 preview API calls!)
  const templateStateQuery = useWorkspaceTemplateState(workspaceId);
  const selectPresetMutation = useSelectTemplatePreset(workspaceId);

  const sellerContext = React.useMemo<LivePreviewSellerContext>(
    () => ({
      companyInfo: templateStateQuery.data?.companyInfo ?? {
        legalName: companyName,
        taxId: null,
        address: null,
        phone: null,
        email: null,
        website: null,
      },
      logoDataUri: templateStateQuery.data?.logo.dataUri ?? null,
      signatureDataUri: templateStateQuery.data?.signature?.dataUri ?? null,
      fallbackCompanyName: companyName,
    }),
    [companyName, templateStateQuery.data]
  );

  const catalogQuery = useInfiniteTemplateCatalog(workspaceId, {
    category,
    style: styleFilter === "all" ? undefined : styleFilter,
    color: colorFilter === "all" ? undefined : colorFilter,
    q: deferredSearch.trim() || undefined,
    limit: 20,
  });

  const activeTemplate = templateStateQuery.data?.activeTemplate ?? null;

  // Freeze ONLY the initial active template's slot key (`presetId || id`) on page mount/refresh
  // so Position #1 stays stable mid-session when clicking other cards — while ALWAYS rendering
  // the live customized `activeTemplate` schema immediately after Save Changes!
  const [pinnedSlotKey, setPinnedSlotKey] = React.useState<string | null>(
    () =>
      templateStateQuery.data?.activeTemplate
        ? (templateStateQuery.data.activeTemplate.presetId || templateStateQuery.data.activeTemplate.id)
        : null
  );
  const [pinCaptured, setPinCaptured] = React.useState<boolean>(
    () => !templateStateQuery.isPending
  );

  if (!pinCaptured && !templateStateQuery.isPending) {
    setPinCaptured(true);
    const initial = templateStateQuery.data?.activeTemplate;
    if (initial) {
      setPinnedSlotKey(initial.presetId || initial.id);
    }
  }

  const rawCatalogItems = React.useMemo(
    () => catalogQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [catalogQuery.data]
  );

  const allItems = React.useMemo(() => {
    // Hydrate whichever card matches the workspace's LIVE customized activeTemplate
    // so color, layout, header, subtitle, tax, terms, logo & e-sign reflect at 0ms on the card!
    const matchesActive = (item: CatalogTemplateSummary) =>
      activeTemplate !== null &&
      (item.id === activeTemplate.id || item.id === activeTemplate.presetId);

    const hydratedItems = rawCatalogItems.map((item) =>
      matchesActive(item) && activeTemplate ? activeSchemaToCatalogCard(activeTemplate) : item
    );

    if (!pinnedSlotKey) return hydratedItems;

    // Locate the pinned card: either the live customized activeTemplate (if same slot) or the catalog preset
    const pinnedIsCurrentlyActive =
      activeTemplate !== null &&
      (activeTemplate.presetId === pinnedSlotKey || activeTemplate.id === pinnedSlotKey);

    const pinnedCandidate: CatalogTemplateSummary | null = pinnedIsCurrentlyActive && activeTemplate
      ? activeSchemaToCatalogCard(activeTemplate)
      : (hydratedItems.find((item) => item.id === pinnedSlotKey) ?? null);

    if (!pinnedCandidate || pinnedCandidate.category !== category) return hydratedItems;

    // Respect active filters so the pinned card only appears when it matches current search/style/color
    if (styleFilter !== "all" && pinnedCandidate.styleTag.toLowerCase() !== styleFilter.toLowerCase()) {
      return hydratedItems;
    }
    if (colorFilter !== "all" && pinnedCandidate.colorFamily.toLowerCase() !== colorFilter.toLowerCase()) {
      return hydratedItems;
    }
    if (deferredSearch.trim()) {
      const q = deferredSearch.trim().toLowerCase();
      const hay = `${pinnedCandidate.id} ${pinnedCandidate.schema.presetId} ${pinnedCandidate.name} ${pinnedCandidate.styleTag} ${pinnedCandidate.colorFamily} ${pinnedCandidate.headerLayout} ${pinnedCandidate.tableStyle}`.toLowerCase();
      if (!hay.includes(q)) return hydratedItems;
    }

    const rest = hydratedItems.filter(
      (item) =>
        item.id !== pinnedCandidate.id &&
        item.id !== pinnedCandidate.schema.presetId &&
        item.id !== pinnedSlotKey
    );
    return [pinnedCandidate, ...rest];
  }, [activeTemplate, category, colorFilter, deferredSearch, pinnedSlotKey, rawCatalogItems, styleFilter]);

  const totalCount = catalogQuery.data?.pages[0]?.total ?? 100;

  // Batched Infinite Scrolling via IntersectionObserver
  const sentinelRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          catalogQuery.hasNextPage &&
          !catalogQuery.isFetchingNextPage
        ) {
          void catalogQuery.fetchNextPage();
        }
      },
      { rootMargin: "280px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [catalogQuery]);

  // Auto-fit Demo Modal A4 artboard + track natural height (zero double scrollbar!)
  React.useEffect(() => {
    if (!demoTemplate) return;
    const vp = demoViewportRef.current;
    if (!vp) return;
    const computeFit = () => {
      const pad = window.innerWidth <= 640 ? 20 : 48;
      const availW = Math.max(240, vp.clientWidth - pad);
      setDemoFitZoom(Math.min(1.0, Math.max(0.32, +(availW / 794).toFixed(3))));
    };
    computeFit();
    const ro = new ResizeObserver(computeFit);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [demoTemplate]);

  React.useEffect(() => {
    if (!demoTemplate) return;
    const node = demoArtboardRef.current;
    if (!node) return;
    const measure = () => {
      if (node.scrollHeight > 200) setDemoArtboardHeight(node.scrollHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [demoTemplate]);

  // Keyboard arrow stepping inside Demo Modal
  React.useEffect(() => {
    if (!demoTemplate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDemoTemplate(null);
        return;
      }
      const idx = allItems.findIndex((t) => t.id === demoTemplate.id);
      if (idx < 0) return;
      if (e.key === "ArrowRight" && idx < allItems.length - 1) {
        setDemoTemplate(allItems[idx + 1]!);
      } else if (e.key === "ArrowLeft" && idx > 0) {
        setDemoTemplate(allItems[idx - 1]!);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [allItems, demoTemplate]);

  const handleSelectPreset = async (item: CatalogTemplateSummary) => {
    if (activatingId) return;
    const presetTargetId = item.id.startsWith("custom-") ? item.schema.presetId : item.id;
    setActivatingId(item.id);
    try {
      await selectPresetMutation.mutateAsync(presetTargetId);
      setJustActivatedId(item.id);
      window.setTimeout(() => {
        setJustActivatedId((prev) => (prev === item.id ? null : prev));
      }, 850);
      showToast(`Activated "${item.name}" for ${companyName}`);
    } catch (err) {
      showToast(describeApiError(err, "Could not activate template"));
    } finally {
      setActivatingId(null);
    }
  };

  const handleCardStageClick = (item: CatalogTemplateSummary) => {
    const isDesktopPointer =
      typeof window !== "undefined" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (isDesktopPointer) {
      const alreadyActive =
        activeTemplate?.id === item.id || activeTemplate?.presetId === item.id;
      if (alreadyActive) {
        showToast(`"${item.name}" is already your active template`);
        return;
      }
      void handleSelectPreset(item);
      return;
    }
    // On phones / touch devices, tap opens Demo directly so user can Activate
    setDemoTemplate(item);
  };

  const demoIdx = demoTemplate ? allItems.findIndex((t) => t.id === demoTemplate.id) : -1;

  return (
    <main className={styles.pageWrap}>
      {/* Compact Full-Width Top Bar */}
      <header className={styles.topBar}>
        <div className={styles.topBarLeft}>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className={styles.ghostBtn}
            style={{ padding: "7px 9px" }}
            aria-label="Open workspace navigation menu"
            title="Workspace menu"
          >
            <Menu size={15} />
          </button>

          <button
            type="button"
            onClick={() => router.push(baseRoute)}
            className={styles.ghostBtn}
            title="Back to workspace"
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>

          <div className={styles.segmentedTabs} role="tablist" aria-label="Template category">
            <button
              type="button"
              role="tab"
              aria-selected={category === "product"}
              aria-disabled={isProductLocked || undefined}
              title={
                isProductLocked
                  ? "Locked for Service-based organizations"
                  : "Browse 100 Product-Based templates"
              }
              onClick={() => {
                if (isProductLocked) {
                  showToast(
                    "Product-based templates are locked for Service-based organizations. Switch business type to Both in Settings to unlock."
                  );
                  return;
                }
                setPreferredCategory("product");
              }}
              className={`${styles.segTab} ${category === "product" ? styles.segTabActive : ""} ${
                isProductLocked ? styles.segTabLocked : ""
              }`}
            >
              <Package size={15} />
              <span>Product-Based</span>
              {isProductLocked ? (
                <Lock size={12} aria-label="Locked" />
              ) : (
                <span className={styles.countPill}>100</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={category === "service"}
              aria-disabled={isServiceLocked || undefined}
              title={
                isServiceLocked
                  ? "Locked for Product-based organizations"
                  : "Browse 100 Service-Based templates"
              }
              onClick={() => {
                if (isServiceLocked) {
                  showToast(
                    "Service-based templates are locked for Product-based organizations. Switch business type to Both in Settings to unlock."
                  );
                  return;
                }
                setPreferredCategory("service");
              }}
              className={`${styles.segTab} ${category === "service" ? styles.segTabActive : ""} ${
                isServiceLocked ? styles.segTabLocked : ""
              }`}
            >
              <Briefcase size={15} />
              <span>Service-Based</span>
              {isServiceLocked ? (
                <Lock size={12} aria-label="Locked" />
              ) : (
                <span className={styles.countPill}>100</span>
              )}
            </button>
          </div>
        </div>

        <div className={styles.topBarRight}>
          {templateStateQuery.isPending ? null : activeTemplate ? (
            <>
              <span className={styles.activeChip}>
                <CheckCircle2 size={14} />
                <span>Active: {activeTemplate.name}</span>
              </span>
              <button
                type="button"
                onClick={() => setCustomizerOpen(true)}
                className={styles.primaryBtn}
              >
                <SlidersHorizontal size={14} />
                <span>Brand &amp; Customize</span>
              </button>
              <button
                type="button"
                onClick={() => router.push(baseRoute)}
                className={styles.ghostBtn}
              >
                <MessageSquare size={14} />
                <span>Open Chat</span>
              </button>
            </>
          ) : (
            <span className={styles.requiredChip}>
              <Sparkles size={14} />
              <span>Select a template below to unlock Chat</span>
            </span>
          )}
        </div>
      </header>

      {/* Filter Bar */}
      <div className={styles.filterBar}>
        <div className={styles.searchWrap}>
          <Search size={14} className={styles.searchIcon} />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search style, color, layout…"
            className={styles.searchInput}
          />
        </div>

        <div className={styles.filterDivider} />

        <div className={styles.stylePills} role="group" aria-label="Style filter">
          {STYLE_TAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setStyleFilter(tag)}
              className={`${styles.stylePill} ${styleFilter === tag ? styles.stylePillActive : ""}`}
            >
              {tag === "all" ? "All Styles" : tag}
            </button>
          ))}
        </div>

        <div className={styles.filterDivider} />

        <div className={styles.colorSwatches} role="group" aria-label="Color filter">
          <button
            type="button"
            title="All colors"
            onClick={() => setColorFilter("all")}
            className={`${styles.swatchDot} ${colorFilter === "all" ? styles.swatchDotActive : ""}`}
            style={{
              background:
                "conic-gradient(#4f46e5, #059669, #d97706, #e11d48, #7c3aed, #4f46e5)",
            }}
          />
          {(Object.keys(COLOR_HEX) as TemplateColorFamily[]).map((fam) => (
            <button
              key={fam}
              type="button"
              title={fam}
              onClick={() => setColorFilter(colorFilter === fam ? "all" : fam)}
              className={`${styles.swatchDot} ${colorFilter === fam ? styles.swatchDotActive : ""}`}
              style={{ background: COLOR_HEX[fam] }}
            />
          ))}
        </div>

        <div className={styles.densityToggle} aria-label="Grid density">
          <button
            type="button"
            onClick={() => setGridCols(3)}
            className={`${styles.densityBtn} ${gridCols === 3 ? styles.densityBtnActive : ""}`}
            title="Large cards"
          >
            <Grid2x2 size={14} />
          </button>
          <button
            type="button"
            onClick={() => setGridCols(4)}
            className={`${styles.densityBtn} ${gridCols === 4 ? styles.densityBtnActive : ""}`}
            title="Compact grid"
          >
            <Grid3x3 size={14} />
          </button>
        </div>
      </div>

      {/* Infinite-Scroll Live Preview Visual Gallery */}
      <div className={styles.galleryScroll}>
        {catalogQuery.isLoading || templateStateQuery.isPending ? (
          <div className={gridCols === 3 ? styles.galleryGrid3 : styles.galleryGrid4}>
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className={styles.skeletonCard} />
            ))}
          </div>
        ) : allItems.length === 0 ? (
          <div style={{ textAlign: "center", padding: "64px 20px", color: "var(--text-secondary)" }}>
            <p style={{ fontSize: "0.95rem", fontWeight: 600 }}>No templates match your filter.</p>
            <button
              type="button"
              onClick={() => {
                setStyleFilter("all");
                setColorFilter("all");
                setSearchText("");
              }}
              className={styles.ghostBtn}
              style={{ marginTop: 10 }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className={gridCols === 3 ? styles.galleryGrid3 : styles.galleryGrid4}>
            {allItems.map((item) => {
              const isSelected =
                activeTemplate?.id === item.id || activeTemplate?.presetId === item.id;
              const isActivating = activatingId === item.id;
              const isJustActivated = justActivatedId === item.id;
              return (
                <article
                  key={item.id}
                  className={`${styles.card} ${isSelected ? styles.cardSelected : ""} ${
                    isActivating ? styles.cardActivating : ""
                  } ${isJustActivated ? styles.cardJustActivated : ""}`}
                >
                  {/* Desktop click directly activates with stylish loader; phone tap opens Demo */}
                  <div
                    className={styles.cardStage}
                    role="button"
                    tabIndex={0}
                    aria-busy={isActivating || undefined}
                    aria-label={
                      isSelected
                        ? `${item.name} (Active template)`
                        : `Activate ${item.name} template`
                    }
                    onClick={() => handleCardStageClick(item)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleCardStageClick(item);
                      }
                    }}
                  >
                    {isSelected && !isActivating ? (
                      <span className={styles.selectedRibbon}>
                        <Check size={11} strokeWidth={3} /> Active
                      </span>
                    ) : null}

                    {isActivating ? (
                      <div className={styles.activatingOverlay} aria-live="polite">
                        <div className={styles.activatingShimmer} aria-hidden="true" />
                        <div className={styles.activatingPill}>
                          <span className={styles.orbitalSpinner} aria-hidden="true" />
                          <span>Activating…</span>
                        </div>
                      </div>
                    ) : null}

                    <CardLivePreview item={item} seller={sellerContext} />
                  </div>

                  {/* Smooth Footer Swap: Title/Tags at rest -> Demo & Edit buttons on Desktop Hover */}
                  <div className={styles.cardFooter}>
                    <div
                      className={styles.cardMetaLayer}
                      onClick={() => setDemoTemplate(item)}
                      style={{ cursor: "pointer" }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className={styles.cardName}>{item.name}</div>
                        <div className={styles.cardTags}>
                          <span className={styles.microTag}>{item.styleTag}</span>
                          <span className={styles.microTag}>
                            {item.headerLayout.replace(/-/g, " ")}
                          </span>
                        </div>
                      </div>
                      <span
                        className={styles.colorPip}
                        title={item.colorFamily}
                        style={{
                          background: `linear-gradient(135deg, ${item.primaryColor}, ${item.accentColor})`,
                        }}
                      />
                    </div>

                    <div className={styles.cardHoverActions}>
                      <button
                        type="button"
                        onClick={() => setDemoTemplate(item)}
                        className={styles.footerActionBtn}
                      >
                        <Eye size={14} />
                        <span>Demo</span>
                      </button>
                      <button
                        type="button"
                        disabled={isActivating}
                        onClick={() => {
                          if (isSelected) {
                            showToast(`"${item.name}" is already your active template`);
                            return;
                          }
                          void handleSelectPreset(item);
                        }}
                        className={`${styles.footerActionBtn} ${styles.footerActionBtnPrimary}`}
                      >
                        <Check size={14} />
                        <span>{isSelected ? "Active" : "Activate"}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Infinite Scroll Sentinel */}
        <div ref={sentinelRef} className={styles.sentinelRow}>
          {catalogQuery.isFetchingNextPage ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              <span>Loading more templates…</span>
            </>
          ) : allItems.length > 0 ? (
            <span>
              Showing {allItems.length} of {totalCount} {category}-based templates
            </span>
          ) : null}
        </div>
      </div>

      {/* Full-Screen Portaled Instant Demo Modal (Zero API Calls, Single Scrollbar) */}
      {demoTemplate && typeof document !== "undefined"
        ? createPortal(
            <div
              className={styles.modalBackdrop}
              role="dialog"
              aria-modal="true"
              aria-label={`Demo Preview: ${demoTemplate.name}`}
              onClick={(e) => {
                if (e.target === e.currentTarget) setDemoTemplate(null);
              }}
            >
              <div className={styles.demoModal}>
                <header className={styles.modalHeader}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <span
                      className={styles.colorPip}
                      style={{
                        width: 18,
                        height: 18,
                        background: `linear-gradient(135deg, ${demoTemplate.primaryColor}, ${demoTemplate.accentColor})`,
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>{demoTemplate.name}</div>
                      <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
                        {demoTemplate.styleTag} · {demoTemplate.tableStyle.replace(/-/g, " ")} ·{" "}
                        {demoTemplate.category === "service" ? "Service-Based" : "Product-Based"}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={demoIdx <= 0}
                      onClick={() => demoIdx > 0 && setDemoTemplate(allItems[demoIdx - 1]!)}
                      className={styles.ghostBtn}
                      style={{ padding: "6px 8px" }}
                      title="Previous template (←)"
                    >
                      <ArrowLeft size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={demoIdx < 0 || demoIdx >= allItems.length - 1}
                      onClick={() =>
                        demoIdx >= 0 && demoIdx < allItems.length - 1 && setDemoTemplate(allItems[demoIdx + 1]!)
                      }
                      className={styles.ghostBtn}
                      style={{ padding: "6px 8px" }}
                      title="Next template (→)"
                    >
                      <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDemoManualZoom(Math.max(0.35, +(effectiveDemoZoom - 0.1).toFixed(2)))
                      }
                      className={styles.ghostBtn}
                      style={{ padding: "6px 8px" }}
                      aria-label="Zoom out"
                    >
                      <ZoomOut size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDemoManualZoom(Math.min(1.4, +(effectiveDemoZoom + 0.1).toFixed(2)))
                      }
                      className={styles.ghostBtn}
                      style={{ padding: "6px 8px" }}
                      aria-label="Zoom in"
                    >
                      <ZoomIn size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDemoManualZoom(null)}
                      className={styles.ghostBtn}
                      style={{ padding: "6px 8px" }}
                      title="Auto-fit to screen"
                    >
                      <Maximize2 size={13} />
                    </button>

                    <button
                      type="button"
                      disabled={selectPresetMutation.isPending}
                      onClick={async () => {
                        await handleSelectPreset(demoTemplate);
                        setDemoTemplate(null);
                      }}
                      className={styles.primaryBtn}
                    >
                      <Check size={14} />
                      <span>Select &amp; Activate</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDemoTemplate(null)}
                      className={styles.ghostBtn}
                      style={{ padding: 7 }}
                      aria-label="Close demo preview"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </header>

                <div ref={demoViewportRef} className={styles.canvasViewport}>
                  <div
                    className={styles.artboardWrap}
                    style={{
                      width: Math.round(794 * effectiveDemoZoom),
                      height: Math.round(demoArtboardHeight * effectiveDemoZoom),
                    }}
                  >
                    <div
                      ref={demoArtboardRef}
                      className={styles.artboardSurface}
                      style={{ transform: `scale(${effectiveDemoZoom})` }}
                    >
                      <LiveQuoteSheet schema={demoTemplate.schema} seller={sellerContext} />
                    </div>
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* Focused Brand, Palette, Layout, E-Sign, Company Info & Optional Sections Customizer */}
      {customizerOpen && activeTemplate ? (
        <TemplateCustomizerModal
          workspaceId={workspaceId}
          companyName={companyName}
          initialSchema={activeTemplate}
          templateState={templateStateQuery.data}
          onClose={() => setCustomizerOpen(false)}
          onToast={showToast}
          onAssetsUpdated={() => {
            void templateStateQuery.refetch();
          }}
          onSaved={(syncedFields) => {
            setCustomizerOpen(false);
            if (syncedFields.length > 0) {
              showToast(
                `Saved branding & synced ${syncedFields.length} field(s) to Company Info!`
              );
            } else {
              showToast(`Saved branding & layout settings for ${companyName}`);
            }
          }}
        />
      ) : null}
    </main>
  );
}
