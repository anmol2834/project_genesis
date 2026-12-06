"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  PanelLeft,
  SlidersHorizontal,
  UploadCloud,
} from "lucide-react";
import {
  KNOWLEDGE_CATEGORIES,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  inferKnowledgeCategory,
  type KnowledgeCategorySlug,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import {
  CategoryIconBadge,
  KnowledgeHeroIllustration,
} from "./KnowledgeIllustrations";
import styles from "./KnowledgeCenter.module.scss";

export function KnowledgeCenterView() {
  const {
    rawSlug,
    companyName,
    sidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    knowledgeDocs,
    uploadedCategories,
    missingRequiredCategories,
    isWorkspaceUnlocked,
    askAiInWorkspace,
  } = useWorkspaceShell();

  const categoryCounts = React.useMemo(() => {
    const counts = new Map<KnowledgeCategorySlug, number>();
    for (const cat of KNOWLEDGE_CATEGORIES) counts.set(cat.slug, 0);
    for (const doc of knowledgeDocs) {
      const slug =
        doc.categorySlug ?? inferKnowledgeCategory(doc.fileName || doc.category);
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    return counts;
  }, [knowledgeDocs]);

  const coveredCategoriesCount = React.useMemo(() => {
    let count = 0;
    for (const val of categoryCounts.values()) {
      if (val > 0) count++;
    }
    return count;
  }, [categoryCounts]);

  const readinessPct = Math.min(
    100,
    Math.round((coveredCategoriesCount / KNOWLEDGE_CATEGORIES.length) * 100)
  );

  const totalVectorChunks = React.useMemo(
    () =>
      knowledgeDocs.reduce((sum, doc) => sum + (doc.chunksCount ?? 24), 0),
    [knowledgeDocs]
  );

  const pinnedCount = React.useMemo(
    () => knowledgeDocs.filter((doc) => doc.priorityPinned).length,
    [knowledgeDocs]
  );

  // Sequential guided upload progression:
  // Starts with Products & Services, then advances cleanly to the next category once uploaded.
  const nextUploadCategory = React.useMemo(() => {
    const pending = KNOWLEDGE_CATEGORIES.find(
      (cat) => !uploadedCategories.includes(cat.slug)
    );
    return pending ?? KNOWLEDGE_CATEGORIES[0];
  }, [uploadedCategories]);

  const allCategoriesUploaded =
    uploadedCategories.length >= KNOWLEDGE_CATEGORIES.length;

  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  return (
    <main className={styles.knowledgeStage}>
      <div className={styles.knowledgeFrame}>
        {/* Minimal Utility Bar (NO Chat Header / Chatbox / Input Box) */}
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

            <span className={styles.breadcrumbPill}>
              <span className={styles.liveDot} aria-hidden="true" />
              <span>
                <span className="hidden sm:inline">{companyName} · </span>
                Knowledge &amp; Catalog
              </span>
            </span>
          </div>

          <div className={styles.utilityRightCluster}>
            {isWorkspaceUnlocked ? (
              <button
                type="button"
                onClick={() =>
                  askAiInWorkspace(
                    `Summarize ${companyName}'s uploaded company info, products, policies, offers, and GST rules`
                  )
                }
                className={styles.secondaryNavBtn}
              >
                <span className="hidden sm:inline">Test in Chat</span>
                <span className="sm:hidden">Chat</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : (
              <span className={styles.stepBadge}>
                Required setup:{" "}
                {REQUIRED_KNOWLEDGE_CATEGORIES.length -
                  missingRequiredCategories.length}
                /{REQUIRED_KNOWLEDGE_CATEGORIES.length}
              </span>
            )}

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

        {/* Scrollable Overview Body */}
        <div className={styles.knowledgeScroller}>
          {/* Hero Card with Single Progressive CTA Button & Custom Illustration */}
          <section
            className={styles.heroCard}
            aria-label="Knowledge hub overview"
          >
            <div>
              <h1 className={styles.heroTitle} style={{ marginTop: 0 }}>
                Organize every company catalog, policy, offer &amp; price book
              </h1>
              <p className={styles.heroSubtitle}>
                {isWorkspaceUnlocked
                  ? `Company Info and Products & Services are verified for ${companyName}. Open any category to browse or upload additional business data.`
                  : `Complete both required categories (Company Info and Products & Services) step by step to unlock full AI Chat, Quoting, Reminders & Workflows for ${companyName}.`}
              </p>

              <div className={styles.heroCtaRow}>
                <Link
                  href={`${baseKnowledgePath}/${nextUploadCategory.slug}/upload`}
                  className={styles.primaryLinkBtn}
                >
                  <UploadCloud size={15} aria-hidden="true" />
                  <span>
                    {allCategoriesUploaded
                      ? `Upload More ${nextUploadCategory.label}`
                      : `Upload ${nextUploadCategory.label}`}
                  </span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>

              <div className={styles.heroStatsRow}>
                <div className={styles.statTile}>
                  <span className={styles.statValue}>
                    {knowledgeDocs.length}
                  </span>
                  <span className={styles.statLabel}>Live Sources</span>
                </div>
                <div className={styles.statTile}>
                  <span className={styles.statValue}>
                    {coveredCategoriesCount}/{KNOWLEDGE_CATEGORIES.length}
                  </span>
                  <span className={styles.statLabel}>Categories Active</span>
                </div>
                <div className={styles.statTile}>
                  <span className={styles.statValue}>
                    {totalVectorChunks.toLocaleString("en-IN")}
                  </span>
                  <span className={styles.statLabel}>Indexed Chunks</span>
                </div>
                <div className={styles.statTile}>
                  <span className={styles.statValue}>{pinnedCount}</span>
                  <span className={styles.statLabel}>Pinned Priority</span>
                </div>
              </div>
            </div>

            <div className={styles.heroVisualWrap}>
              <KnowledgeHeroIllustration />
              <span className={styles.readinessPill}>
                <CheckCircle2 size={13} color="#10b981" aria-hidden="true" />
                <span>AI Quote Readiness: {readinessPct}% Covered</span>
              </span>
            </div>
          </section>

          {/* Clean Company Knowledge Category Directory */}
          <section aria-label="Knowledge categories">
            <div
              className={styles.sectionHeaderRow}
              style={{ marginBottom: "12px" }}
            >
              <div>
                <h2 className={styles.sectionHeading}>
                  Company Knowledge Categories
                </h2>
                <span className={styles.sectionSubtext}>
                  Open any category to browse its uploaded data or upload new files
                </span>
              </div>
              <span className={styles.stepBadge}>
                Next recommended: {nextUploadCategory.label}
              </span>
            </div>

            <div className={styles.categoryGrid}>
              {KNOWLEDGE_CATEGORIES.map((cat) => {
                const count = categoryCounts.get(cat.slug) ?? 0;
                const isNextRecommended =
                  !allCategoriesUploaded &&
                  cat.slug === nextUploadCategory.slug;
                const isDone = uploadedCategories.includes(cat.slug);

                return (
                  <Link
                    key={cat.slug}
                    href={`${baseKnowledgePath}/${cat.slug}`}
                    className={`${styles.categoryCardBtn} ${
                      isNextRecommended ? styles.categoryCardNextStep : ""
                    }`}
                  >
                    <div className={styles.categoryTopLine}>
                      <span
                        className={styles.categoryIconWrap}
                        style={{
                          background: `${cat.accentColor}22`,
                          color: cat.accentColor,
                        }}
                      >
                        <CategoryIconBadge slug={cat.slug} />
                      </span>
                      <span className={styles.categoryCountPill}>
                        {count} {count === 1 ? "item" : "items"}
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" }}>
                      <span className={styles.categoryTitle}>{cat.label}</span>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        {cat.isTabular ? (
                          <span className={styles.tabularBadge}>Table</span>
                        ) : null}
                        {cat.required ? (
                          <span
                            style={{
                              fontSize: "0.64rem",
                              fontWeight: 700,
                              padding: "2px 6px",
                              borderRadius: "9999px",
                              background: isDone
                                ? "rgba(16, 185, 129, 0.14)"
                                : "rgba(245, 158, 11, 0.16)",
                              color: isDone ? "#10b981" : "#f59e0b",
                              flexShrink: 0,
                            }}
                          >
                            {isDone ? "Required ✓" : "Required"}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <span className={styles.categoryDesc}>{cat.description}</span>

                    <div className={styles.categoryActionHint}>
                      <span>
                        {isDone
                          ? "Uploaded · Open"
                          : isNextRecommended
                            ? "Recommended first"
                            : "Open category"}
                      </span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
