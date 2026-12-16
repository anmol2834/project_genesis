"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  AlertTriangle,
  FileSpreadsheet,
  Info,
  Menu,
  PanelLeft,
  SlidersHorizontal,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  EvidenceReference,
  MappingColumnProposal,
  PublishMode,
} from "@/lib/knowledge/contracts";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { useImportRun, useKnowledgeMutations } from "@/lib/knowledge/hooks";
import { KNOWLEDGE_CATEGORIES, type KnowledgeCategorySlug } from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { describeApiError } from "@/lib/api/errors";
import { useBusinessType } from "./WorkspaceAccessContext";
import { KnowledgeEvidenceDrawer } from "./KnowledgeEvidenceDrawer";
import { KnowledgeIngestionProgress } from "./KnowledgeIngestionProgress";
import { ImportLifecycleBadge } from "./knowledge-ui";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import styles from "./KnowledgeCenter.module.scss";

/** Notes about decisions the server made on its own (shown, never asked). */
const AUTO_DECISION_CODES = new Set([
  "columns_auto_mapped",
  "fields_created",
  "currency_assumed",
  "duplicate_auto_resolved",
]);

function mappingStatusBadge(col: MappingColumnProposal) {
  const styles: Record<MappingColumnProposal["status"], string> = {
    auto_matched:
      "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
    needs_confirmation:
      "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
    resolved:
      "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200",
    skipped:
      "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  };
  const labels: Record<MappingColumnProposal["status"], string> = {
    auto_matched: "Auto-Matched",
    needs_confirmation: "Confirm Mapping",
    resolved: "Mapped",
    skipped: "Skipped",
  };
  const label =
    col.status === "auto_matched" && col.outcome === "attribute" ? "New Field" : labels[col.status];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${styles[col.status]}`}
    >
      {label}
    </span>
  );
}

export function KnowledgeImportReviewView() {
  const params = useParams<{ importId?: string }>();
  const router = useRouter();
  const importId =
    typeof params?.importId === "string"
      ? decodeURIComponent(params.importId)
      : "";

  const {
    rawSlug,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();
  const { permissions } = useKnowledgeContext();
  const importQuery = useImportRun(importId, { enabled: permissions.canManage });
  // A failed review edit is rolled back by refetching the import (see hooks);
  // say why, e.g. a teammate changed it first (409) or the role lacks access.
  const reportReviewError = React.useCallback(
    (error: unknown) => showToast(describeApiError(error, "That change wasn't saved. Please try again.")),
    [showToast],
  );
  const {
    updateColumnMapping,
    switchImportCurrency,
    setSheetCategory,
    setPublishMode,
    commitImportPublication,
    retryImport,
    deleteSource,
  } = useKnowledgeMutations();

  const [selectedEvidence, setSelectedEvidence] =
    React.useState<EvidenceReference | null>(null);
  const [mobileEvidenceOpen, setMobileEvidenceOpen] = React.useState(false);

  const run = importQuery.data ?? null;

  const defaultEvidence = React.useMemo<EvidenceReference | null>(() => {
    const col = run?.columns[0];
    const cell = col?.sampleRawCells[0];
    if (!run || !col || !cell) return null;
    return {
      evidenceId: `ev-${col.columnId}-${cell.cellRef}`,
      sourceId: run.sourceId,
      sourceName: run.sourceName,
      versionLabel: `v${run.serverVersion}`,
      locatorType: "cell",
      sheetName: run.sheets[0]?.sheetName ?? "Sheet 1",
      cellRef: cell.cellRef,
      rawValueDisplay: cell.rawDisplay,
      rawCellType: cell.rawType,
      normalizedValueDisplay: cell.normalizedPreview,
      decisionNote: col.ambiguityQuestion ?? `Header "${col.sourceHeader}"`,
      reviewedBy: null,
      reviewedAt: run.lastUpdatedAt,
      visibility: "buyer_facing",
    };
  }, [run]);

  const effectiveEvidence = selectedEvidence ?? defaultEvidence;
  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  const { profile: business } = useBusinessType();
  const blockingOpen = React.useMemo(
    () => run?.issues.filter((i) => i.severity === "blocking_error" && !i.resolved) ?? [],
    [run]
  );
  const blockingOpenCount = blockingOpen.length;
  const autoDecisions = React.useMemo(
    () => run?.issues.filter((i) => i.code && AUTO_DECISION_CODES.has(i.code) && !i.resolved) ?? [],
    [run]
  );
  const unmappedCount =
    run?.issues.filter(
      (i) => i.severity === "warning" && !i.resolved && !(i.code && AUTO_DECISION_CODES.has(i.code))
    ).length ?? 0;
  // Spreadsheets other than CSV are read on the server; until then only placeholder headers exist.
  const headersPending = Boolean(
    run?.columns.length && run.columns.every((c) => /^Column [A-Z]+$/.test(c.sourceHeader))
  );
  const categoryLabel = (slug: string, fallback: string) =>
    slug === "products-services" ? business.catalogLabel : fallback;

  if (!permissions.canManage) {
    return (
      <div className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <WorkspaceRestrictedCard
            title="Import review is locked"
            description="Reviewing spreadsheet mappings and publishing knowledge imports is restricted to Owners and Admins."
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
              href={baseKnowledgePath}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              aria-label="Back to Knowledge Hub"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100">
                {run?.importState === "needs_review"
                  ? "Quick Check"
                  : "Adding Your File"}
              </h1>
              <p className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                {run ? run.sourceName : "Getting your file ready"}
              </p>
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
          <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5">
          {!run && !importQuery.isLoading ? (
            <section className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs dark:border-slate-800 dark:bg-slate-950/80">
              <FileSpreadsheet className="mx-auto mb-2.5 h-8 w-8 text-slate-400" />
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                No staged import found for &ldquo;{importId}&rdquo;
              </p>
              <Link
                href={baseKnowledgePath}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 font-medium text-white dark:bg-slate-100 dark:text-slate-900"
              >
                Back to Knowledge Hub
              </Link>
            </section>
          ) : !run ||
            run.importState === "processing" ||
            run.importState === "uploaded" ||
            run.importState === "published" ||
            run.importState === "failed" ? (
            <KnowledgeIngestionProgress
              fileName={run?.sourceName ?? "Uploaded file"}
              categorySlug={run?.primaryCategorySlug ?? "products-services"}
              categoryLabel={
                run
                  ? categoryLabel(
                      run.primaryCategorySlug,
                      KNOWLEDGE_CATEGORIES.find(
                        (c) => c.slug === run.primaryCategorySlug
                      )?.label ?? "Catalog",
                    )
                  : business.catalogLabel
              }
              uploadPct={100}
              importId={importId}
              sourceId={run?.sourceId}
              autoRedirect
              baseKnowledgePath={baseKnowledgePath}
              onRetryUpload={
                run?.importState === "failed"
                  ? () => {
                      retryImport.mutate(run.importId, {
                        onSuccess: () => {
                          showToast("Retrying your file…");
                        },
                        onError: (err) => {
                          showToast(
                            describeApiError(
                              err,
                              "Please upload the file again to continue.",
                            ),
                          );
                          router.push(
                            `${baseKnowledgePath}/${run.primaryCategorySlug}/upload`,
                          );
                        },
                      });
                    }
                  : undefined
              }
              onDeleteFailed={
                run?.importState === "failed" && permissions.canPublishAndApprove
                  ? () => {
                      deleteSource.mutate(run.sourceId, {
                        onSuccess: () => {
                          showToast("Failed upload removed.");
                          router.push(
                            `${baseKnowledgePath}/${run.primaryCategorySlug}`,
                          );
                        },
                        onError: (err) => {
                          showToast(
                            describeApiError(err, "Could not remove this upload."),
                          );
                        },
                      });
                    }
                  : undefined
              }
              onReset={() => router.push(`${baseKnowledgePath}/${run?.primaryCategorySlug ?? "products-services"}/upload`)}
            />
          ) : (
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
              <div className="min-w-0 space-y-5">
                {/* Summary Header Card */}
                <section className="rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-950/85">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="break-all text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {run.sourceName}
                        </h2>
                        <ImportLifecycleBadge state={run.importState} />
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {run.importState === "version_conflict"
                          ? "A newer change was saved. Reload to continue."
                          : "Confirm the remaining column mapping so this file can be published."}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium text-slate-600 dark:text-slate-300">
                        Currency:
                      </span>
                      <Select
                        value={run.sourceCurrency}
                        onValueChange={(v) =>
                          switchImportCurrency.mutate({
                            importId: run.importId,
                            currency: v as "INR" | "USD" | "EUR",
                          }, { onError: reportReviewError })
                        }
                      >
                        <SelectTrigger className="min-h-[36px] w-[96px] rounded-xl text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="INR">INR (₹)</SelectItem>
                          <SelectItem value="USD">USD ($)</SelectItem>
                          <SelectItem value="EUR">EUR (€)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </section>

                {/* Sheet Category Assignment */}
                <section className="rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs dark:border-slate-800 dark:bg-slate-950/85">
                  <h2 className="mb-3 text-sm font-semibold">Target Category</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {run.sheets.map((sheet) => (
                      <div
                        key={sheet.sheetId}
                        className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">
                            {sheet.sheetName}
                          </span>
                          <span className="text-[11px] tabular-nums text-slate-500">
                            {sheet.rowCount} rows
                          </span>
                        </div>
                        <Select
                          value={sheet.detectedCategorySlug}
                          onValueChange={(val) =>
                            setSheetCategory.mutate({
                              importId: run.importId,
                              sheetId: sheet.sheetId,
                              categorySlug: val as KnowledgeCategorySlug,
                            }, { onError: reportReviewError })
                          }
                        >
                          <SelectTrigger className="min-h-[36px] rounded-xl bg-white text-xs dark:bg-slate-950">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {KNOWLEDGE_CATEGORIES.filter((c) => !c.manualOnly).map((c) => (
                              <SelectItem key={c.slug} value={c.slug}>
                                {categoryLabel(c.slug, c.label)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Column Mapping List */}
                <section className="rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs dark:border-slate-800 dark:bg-slate-950/85">
                  <h2 className="mb-1 text-sm font-semibold">
                    Columns ({run.columns.length})
                  </h2>
                  <p className="mb-3 text-[11px] text-slate-500 dark:text-slate-400">
                    We matched what we could. Check the suggestions; columns you don&apos;t map are kept as extra details.
                  </p>
                  {headersPending && (
                    <div className="mb-3 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Column names from Excel files appear once the file is processed. For instant matching now,
                        save the sheet as <strong>CSV UTF-8</strong> (File → Save As) and upload that instead.
                      </span>
                    </div>
                  )}
                  {blockingOpen.length > 0 && (
                    <div className="mb-3 space-y-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                      {blockingOpen.map((issue) => (
                        <p key={issue.issueId} className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            <strong>{issue.title}.</strong> {issue.description}
                          </span>
                        </p>
                      ))}
                    </div>
                  )}
                  {autoDecisions.length > 0 && (
                    <div className="mb-3 space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                      {autoDecisions.map((issue) => (
                        <p key={issue.issueId} className="flex items-start gap-2">
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            <strong>{issue.title}.</strong> {issue.description}
                          </span>
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="space-y-3">
                    {run.columns.map((col) => (
                      <div
                        key={col.columnId}
                        className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {col.sourceHeader}
                              </span>
                              {mappingStatusBadge(col)}
                            </div>
                            {col.ambiguityQuestion && col.status !== "skipped" && (
                              <p
                                className={
                                  col.proposedTargetField
                                    ? "text-slate-500 dark:text-slate-400"
                                    : "font-medium text-amber-800 dark:text-amber-300"
                                }
                              >
                                {col.ambiguityQuestion}
                              </p>
                            )}
                            {!col.ambiguityQuestion && col.autoDecision && col.status !== "skipped" && (
                              <p className="text-slate-500 dark:text-slate-400">{col.autoDecision}</p>
                            )}
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {col.sampleRawCells.map((cell) => (
                                <button
                                  key={cell.cellRef}
                                  type="button"
                                  onClick={() => {
                                    setSelectedEvidence({
                                      evidenceId: `ev-${col.columnId}-${cell.cellRef}`,
                                      sourceId: run.sourceId,
                                      sourceName: run.sourceName,
                                      versionLabel: `v${run.serverVersion}`,
                                      locatorType: "cell",
                                      sheetName:
                                        run.sheets[0]?.sheetName ?? "Sheet 1",
                                      cellRef: cell.cellRef,
                                      rawValueDisplay: cell.rawDisplay,
                                      rawCellType: cell.rawType,
                                      normalizedValueDisplay:
                                        cell.normalizedPreview,
                                      decisionNote:
                                        col.ambiguityQuestion ??
                                        `Header "${col.sourceHeader}"`,
                                      reviewedBy: null,
                                      reviewedAt: run.lastUpdatedAt,
                                      visibility: "buyer_facing",
                                    });
                                    setMobileEvidenceOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] hover:border-slate-400 dark:border-slate-700 dark:bg-slate-950"
                                >
                                  <Eye className="h-3 w-3 text-slate-500" />
                                  <span className="font-mono font-semibold">
                                    {cell.cellRef}:
                                  </span>
                                  <span>{cell.rawDisplay}</span>
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex min-w-[220px] flex-col gap-2">
                            <Select
                              value={
                                col.status === "skipped"
                                  ? "__skip__"
                                  : col.proposedTargetField ?? "__unmapped__"
                              }
                              onValueChange={(val) => {
                                if (!permissions.canEditDrafts) return;
                                if (val === "__skip__") {
                                  updateColumnMapping.mutate({
                                    importId: run.importId,
                                    columnId: col.columnId,
                                    targetField: null,
                                    skipReason: "Skipped during column review",
                                  }, { onError: reportReviewError });
                                  return;
                                }
                                if (val === "__unmapped__") return;
                                updateColumnMapping.mutate({
                                  importId: run.importId,
                                  columnId: col.columnId,
                                  targetField: val,
                                }, { onError: reportReviewError });
                              }}
                            >
                              <SelectTrigger className="min-h-[36px] rounded-xl bg-white text-xs dark:bg-slate-950">
                                <SelectValue placeholder="Choose field…" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="__unmapped__">
                                  Choose field…
                                </SelectItem>
                                {Array.from(new Set(col.availableTargetFields.map((c) => c.group))).map((group) => (
                                  <SelectGroup key={group}>
                                    <SelectLabel className="text-[10px] uppercase tracking-wide text-slate-400">
                                      {group}
                                    </SelectLabel>
                                    {col.availableTargetFields
                                      .filter((cand) => cand.group === group)
                                      .map((cand) => (
                                        <SelectItem key={cand.key} value={cand.key}>
                                          {cand.label}
                                        </SelectItem>
                                      ))}
                                  </SelectGroup>
                                ))}
                                <SelectItem value="__skip__">
                                  Skip Column
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Save & Apply Bar */}
                <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-950/85">
                  <div className="flex gap-2">
                    {(
                      [
                        {
                          value: "incremental_merge",
                          label: "Merge New Rows",
                        },
                        {
                          value: "full_replacement",
                          label: "Replace Category",
                        },
                      ] as Array<{ value: PublishMode; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          setPublishMode.mutate({
                            importId: run.importId,
                            mode: opt.value,
                          }, { onError: reportReviewError })
                        }
                        className={`min-h-[36px] rounded-xl border px-3 py-1 text-xs font-medium ${
                          run.publishMode === opt.value
                            ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                            : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-col items-stretch gap-1 sm:items-end">
                  <button
                    type="button"
                    disabled={
                      commitImportPublication.isPending ||
                      blockingOpenCount > 0 ||
                      !permissions.canPublishAndApprove ||
                      run.importState !== "needs_review"
                    }
                    title={
                      !permissions.canPublishAndApprove
                        ? "An owner or admin publishes reviewed imports"
                        : blockingOpenCount > 0
                          ? "Map the required column first"
                          : undefined
                    }
                    onClick={() => {
                      commitImportPublication.mutate(
                        {
                          importId: run.importId,
                          publishValidOnly: false,
                        },
                        {
                          onSuccess: () => {
                            showToast("Saving your items…");
                          },
                          onError: (error) => {
                            showToast(
                              describeApiError(error, "Publishing failed. Please try again.")
                            );
                          },
                        }
                      );
                    }}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Apply Mapping &amp; Save
                  </button>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {!permissions.canPublishAndApprove
                      ? "Your review is saved. An owner or admin publishes it."
                      : blockingOpenCount > 0
                      ? "Map the required column above to continue."
                      : unmappedCount > 0
                        ? `${unmappedCount} unmapped ${unmappedCount === 1 ? "column" : "columns"} will be kept as extra details.`
                        : `${run.totalRowCount ?? run.sheets[0]?.rowCount ?? 0} rows ready.`}
                  </span>
                  </div>
                </section>
              </div>

              <div>
                <KnowledgeEvidenceDrawer
                  evidence={effectiveEvidence}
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
