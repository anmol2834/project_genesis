"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  Building2,
  Eye,
  LayoutGrid,
  List,
  PanelLeft,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import {
  KNOWLEDGE_CATEGORIES,
  inferKnowledgeCategory,
  type KnowledgeCategoryMeta,
  type KnowledgeDocItem,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import {
  CategoryIconBadge,
  EmptyCategoryIllustration,
} from "./KnowledgeIllustrations";
import styles from "./KnowledgeCenter.module.scss";
import shellStyles from "./WorkspaceDashboard.module.scss";

export function KnowledgeCategoryDetailView() {
  const params = useParams<{ category?: string }>();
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
    knowledgeDocs,
    setKnowledgeDocs,
    showToast,
    askAiInWorkspace,
  } = useWorkspaceShell();

  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<
    "all" | "Verified" | "Indexed"
  >("all");
  const [viewMode, setViewMode] = React.useState<"grid" | "table">("grid");
  const [previewDoc, setPreviewDoc] = React.useState<KnowledgeDocItem | null>(
    null
  );

  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  const categoryDocs = React.useMemo(() => {
    if (!categoryMeta) return [];
    const needle = searchQuery.trim().toLowerCase();
    return knowledgeDocs.filter((doc) => {
      const slug =
        doc.categorySlug ?? inferKnowledgeCategory(doc.fileName || doc.category);
      if (slug !== categoryMeta.slug) return false;
      if (statusFilter !== "all" && doc.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        doc.fileName.toLowerCase().includes(needle) ||
        (doc.summary?.toLowerCase().includes(needle) ?? false) ||
        (doc.tags?.some((t) => t.toLowerCase().includes(needle)) ?? false)
      );
    });
  }, [categoryMeta, knowledgeDocs, searchQuery, statusFilter]);

  const totalInCategory = React.useMemo(() => {
    if (!categoryMeta) return 0;
    return knowledgeDocs.filter((doc) => {
      const slug =
        doc.categorySlug ?? inferKnowledgeCategory(doc.fileName || doc.category);
      return slug === categoryMeta.slug;
    }).length;
  }, [categoryMeta, knowledgeDocs]);

  const handleTogglePin = (docId: string) => {
    setKnowledgeDocs((prev) =>
      prev.map((doc) =>
        doc.id === docId ? { ...doc, priorityPinned: !doc.priorityPinned } : doc
      )
    );
    showToast("Updated high-priority AI grounding pin");
  };

  const handleDeleteDoc = (doc: KnowledgeDocItem) => {
    setKnowledgeDocs((prev) => prev.filter((item) => item.id !== doc.id));
    if (previewDoc?.id === doc.id) setPreviewDoc(null);
    showToast(`Removed ${doc.fileName}`);
  };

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
                Category not found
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

  const uploadHref = `${baseKnowledgePath}/${categoryMeta.slug}/upload`;

  return (
    <main className={styles.knowledgeStage}>
      <div className={styles.knowledgeFrame}>
        {/* Category Header Bar with Back Link + Prominent Upload Button */}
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

            <Link href={baseKnowledgePath} className={styles.backRouteLink}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Knowledge</span>
            </Link>

            <span className={styles.breadcrumbPill}>
              <span
                className={styles.liveDot}
                style={{ background: categoryMeta.accentColor }}
                aria-hidden="true"
              />
              <span>{categoryMeta.label}</span>
            </span>
          </div>

          <div className={styles.utilityRightCluster}>
            <Link href={uploadHref} className={styles.primaryLinkBtn}>
              {categoryMeta.manualOnly ? (
                <Building2 size={15} aria-hidden="true" />
              ) : (
                <UploadCloud size={15} aria-hidden="true" />
              )}
              <span>{categoryMeta.manualOnly ? "Add / Edit Info" : "Upload"}</span>
            </Link>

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

        {/* Scrollable Category Data Explorer */}
        <div className={styles.knowledgeScroller}>
          <section className={styles.categoryHeroStrip}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
              <span
                className={styles.categoryIconWrap}
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "12px",
                  background: `${categoryMeta.accentColor}22`,
                  color: categoryMeta.accentColor,
                }}
              >
                <CategoryIconBadge slug={categoryMeta.slug} size={20} />
              </span>
              <div style={{ minWidth: 0 }}>
                <h1
                  className={styles.sectionHeading}
                  style={{ fontSize: "1.08rem" }}
                >
                  {categoryMeta.label}
                </h1>
                <p
                  className={styles.sectionSubtext}
                  style={{ margin: "2px 0 0", display: "block" }}
                >
                  {categoryMeta.description} ·{" "}
                  {categoryMeta.manualOnly
                    ? "Manual Entry Only"
                    : `Formats: ${categoryMeta.acceptedFormats}`}
                </p>
              </div>
            </div>

            <span className={styles.categoryCountPill}>
              {categoryMeta.isTabular ? "Tabular (.xlsx/.csv) · " : ""}
              {totalInCategory} {totalInCategory === 1 ? "source" : "sources"} in{" "}
              {companyName}
            </span>
          </section>

          <div className={styles.vaultToolbar}>
            <div className={styles.searchInputWrap}>
              <Search
                size={15}
                className={styles.searchIconLeft}
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${categoryMeta.label.toLowerCase()}...`}
                className={styles.searchInput}
              />
            </div>

            <div className={styles.vaultFilterGroup}>
              {(["all", "Verified", "Indexed"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`${styles.filterChipBtn} ${
                    statusFilter === status ? styles.filterChipActive : ""
                  }`}
                >
                  {status === "all" ? "All Status" : status}
                </button>
              ))}

              <button
                type="button"
                onClick={() =>
                  setViewMode((prev) => (prev === "grid" ? "table" : "grid"))
                }
                className={styles.miniBtn}
                aria-label="Toggle grid or table view"
              >
                {viewMode === "grid" ? (
                  <>
                    <List size={13} aria-hidden="true" />
                    <span>Table</span>
                  </>
                ) : (
                  <>
                    <LayoutGrid size={13} aria-hidden="true" />
                    <span>Cards</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {categoryDocs.length === 0 ? (
            <div className={styles.emptyStateBox}>
              <EmptyCategoryIllustration />
              <div
                style={{
                  fontSize: "0.9rem",
                  fontWeight: 700,
                  color: "var(--text-primary)",
                }}
              >
                No {categoryMeta.label} data uploaded yet
              </div>
              <div
                style={{
                  fontSize: "0.77rem",
                  color: "var(--text-tertiary)",
                  maxWidth: "42ch",
                }}
              >
                {categoryMeta.manualOnly
                  ? `Complete your manual Company Info profile for ${companyName} so AI has full business context.`
                  : `Upload ${categoryMeta.acceptedFormats} files or add quick structured records for ${companyName}.`}
              </div>
              <Link href={uploadHref} className={styles.primaryLinkBtn}>
                {categoryMeta.manualOnly ? (
                  <Building2 size={15} aria-hidden="true" />
                ) : (
                  <UploadCloud size={15} aria-hidden="true" />
                )}
                <span>
                  {categoryMeta.manualOnly
                    ? `Fill ${categoryMeta.label}`
                    : `Upload ${categoryMeta.label}`}
                </span>
              </Link>
            </div>
          ) : viewMode === "grid" ? (
            <div className={styles.docsGrid}>
              {categoryDocs.map((doc) => (
                <article key={doc.id} className={styles.docCard}>
                  <div className={styles.docHeaderRow}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span
                        className={styles.categoryIconWrap}
                        style={{
                          background: `${categoryMeta.accentColor}22`,
                          color: categoryMeta.accentColor,
                        }}
                      >
                        <CategoryIconBadge slug={categoryMeta.slug} size={14} />
                      </span>
                      <span className={styles.docTypeBadge}>{doc.docType}</span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <span
                        className={
                          doc.status === "Processing"
                            ? styles.statusProcessing
                            : styles.statusVerified
                        }
                      >
                        {doc.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleTogglePin(doc.id)}
                        className={styles.miniBtn}
                        aria-label={
                          doc.priorityPinned
                            ? "Unpin priority source"
                            : "Pin priority source"
                        }
                      >
                        {doc.priorityPinned ? (
                          <Pin size={12} color="#6366f1" aria-hidden="true" />
                        ) : (
                          <PinOff size={12} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className={styles.docTitle}>{doc.fileName}</div>
                    <div
                      style={{
                        fontSize: "0.71rem",
                        color: "var(--text-tertiary)",
                        marginTop: "2px",
                      }}
                    >
                      {doc.pagesOrRows}
                    </div>
                  </div>

                  {doc.summary ? (
                    <p className={styles.docSummary}>{doc.summary}</p>
                  ) : null}

                  {doc.tags && doc.tags.length > 0 ? (
                    <div className={styles.docTagsRow}>
                      {doc.tags.map((tag) => (
                        <span key={tag} className={styles.docTag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div className={styles.docFooterRow}>
                    <span
                      style={{
                        fontSize: "0.69rem",
                        color: "var(--text-tertiary)",
                      }}
                    >
                      {doc.updatedAt}
                    </span>

                    <div className={styles.docActionRow}>
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        className={styles.miniBtn}
                      >
                        <Eye size={12} aria-hidden="true" />
                        <span>Inspect</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          askAiInWorkspace(
                            `Search verified details inside ${doc.fileName}`
                          )
                        }
                        className={styles.miniBtn}
                      >
                        <Sparkles size={12} aria-hidden="true" />
                        <span>Ask AI</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDoc(doc)}
                        className={styles.miniBtn}
                        aria-label={`Delete ${doc.fileName}`}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.dataTable}>
                <thead>
                  <tr>
                    <th>Source Name</th>
                    <th>Coverage</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {categoryDocs.map((doc) => (
                    <tr key={doc.id}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{doc.fileName}</div>
                        <div
                          style={{
                            fontSize: "0.7rem",
                            color: "var(--text-tertiary)",
                          }}
                        >
                          Updated {doc.updatedAt}
                        </div>
                      </td>
                      <td>{doc.pagesOrRows}</td>
                      <td>
                        <span
                          className={
                            doc.status === "Processing"
                              ? styles.statusProcessing
                              : styles.statusVerified
                          }
                        >
                          {doc.status}
                        </span>
                      </td>
                      <td>
                        <div className={styles.docActionRow}>
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className={styles.miniBtn}
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              askAiInWorkspace(
                                `Search details inside ${doc.fileName}`
                              )
                            }
                            className={styles.miniBtn}
                          >
                            Ask AI
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteDoc(doc)}
                            className={styles.miniBtn}
                            aria-label={`Delete ${doc.fileName}`}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Knowledge Source Inspector Modal */}
      <AnimatePresence>
        {previewDoc ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewDoc(null)}
            className={shellStyles.modalOverlayBackdrop}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              onClick={(e) => e.stopPropagation()}
              className={styles.previewModalCard}
            >
              <div className={shellStyles.modalHeaderRow}>
                <div>
                  <span className={styles.docTypeBadge}>{previewDoc.docType}</span>
                  <h3 style={{ margin: "6px 0 0", fontSize: "0.98rem" }}>
                    {previewDoc.fileName}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className={shellStyles.iconGhostBtn}
                  aria-label="Close source inspector"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <p className={styles.docSummary}>
                {previewDoc.summary ??
                  `${previewDoc.category} · ${previewDoc.pagesOrRows}`}
              </p>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: "8px",
                }}
              >
                <div className={styles.statTile}>
                  <span className={styles.statLabel}>Category</span>
                  <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                    {previewDoc.category}
                  </span>
                </div>
                <div className={styles.statTile}>
                  <span className={styles.statLabel}>Vector Chunks</span>
                  <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                    {previewDoc.chunksCount ?? 24}
                  </span>
                </div>
                <div className={styles.statTile}>
                  <span className={styles.statLabel}>Status</span>
                  <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                    {previewDoc.status}
                  </span>
                </div>
              </div>

              {previewDoc.previewRows && previewDoc.previewRows.length > 0 ? (
                <div
                  style={{
                    borderRadius: "12px",
                    background: "var(--surface-sheet-muted)",
                    border: "1px solid var(--border-subtle)",
                    padding: "10px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      color: "var(--text-secondary)",
                    }}
                  >
                    Extracted Grounding Samples
                  </span>
                  {previewDoc.previewRows.map((line, i) => (
                    <div
                      key={i}
                      style={{
                        fontSize: "0.75rem",
                        color: "var(--text-primary)",
                        padding: "6px 8px",
                        borderRadius: "8px",
                        background: "var(--surface-card)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              ) : null}

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    showToast(`Re-indexed vector chunks for ${previewDoc.fileName}`);
                  }}
                  className={styles.secondaryNavBtn}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>Re-index Embeddings</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const file = previewDoc.fileName;
                    setPreviewDoc(null);
                    askAiInWorkspace(
                      `Analyze ${file} and summarize key records for a quote`
                    );
                  }}
                  className={styles.primaryActionBtn}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>Query This in Chat</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </main>
  );
}
