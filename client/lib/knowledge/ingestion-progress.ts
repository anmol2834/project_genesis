import type { ImportRunDetail } from "./contracts";
import type { KnowledgeCategorySlug } from "@/components/workspace/workspace-data";

export type PipelineStepStatus = "done" | "active" | "pending" | "warning" | "error";

export interface DerivedPipelineState {
  resolvedFileName: string;
  resolvedCategorySlug: KnowledgeCategorySlug;
  resolvedSourceId: string | null;
  targetListHref: string;
  uploadDone: boolean;
  parseFailed: boolean;
  statusUnknown: boolean;
  statusError: string | null;
  isPublishingStage: boolean;
  isPublished: boolean;
  isNeedsReview: boolean;
  isSearchReady: boolean;
  isIndexStale: boolean;
  isIndexing: boolean;
  terminalStop: boolean;
  shouldAutoRedirect: boolean;
  blockingCount: number;
  mappedFieldCount: number;
  customFieldCount: number;
  rowCount: number;
  acceptedRows: number;
  publishedRows: number;
  duplicateRows: number;
  excludedRows: number;
  needsReviewRows: number;
  searchableRows: number;
  expectedChunks: number;
  embeddedChunks: number;
  indexPct: number;
  compositePct: number;
  step1Status: PipelineStepStatus;
  step2Status: PipelineStepStatus;
  step3Status: PipelineStepStatus;
  step4Status: PipelineStepStatus;
  headlineText: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function derivePipelineState(input: {
  fileName: string;
  categorySlug: KnowledgeCategorySlug;
  baseKnowledgePath: string;
  uploadPct: number;
  importId: string | null;
  sourceId?: string | null;
  directComplete?: boolean;
  uploadError?: string | null;
  statusFetchError?: string | null;
  run: ImportRunDetail | null;
  autoRedirect?: boolean;
}): DerivedPipelineState {
  const {
    fileName,
    categorySlug,
    baseKnowledgePath,
    uploadPct,
    importId,
    sourceId,
    directComplete = false,
    uploadError = null,
    statusFetchError = null,
    run,
    autoRedirect = true,
  } = input;

  const resolvedSourceId = run?.sourceId ?? sourceId ?? null;
  const resolvedCategorySlug = run?.primaryCategorySlug ?? categorySlug;
  const resolvedFileName = run?.sourceName ?? fileName;

  const targetListHref = resolvedSourceId
    ? `${baseKnowledgePath}/${encodeURIComponent(resolvedCategorySlug)}?sourceId=${encodeURIComponent(resolvedSourceId)}`
    : `${baseKnowledgePath}/${encodeURIComponent(resolvedCategorySlug)}`;

  const uploadDone =
    Boolean(importId) || directComplete || (uploadPct >= 100 && !uploadError);
  const parseFailed = run?.importState === "failed";
  const statusUnknown = Boolean(!run && importId && statusFetchError && !uploadError && !directComplete);
  const stageStr = run?.importStage ?? "";
  const isPublishingStage =
    stageStr === "publishing" || run?.reviewState === "publishing";
  const isPublished = (directComplete && !importId) || run?.importState === "published";
  const isNeedsReview = !isPublishingStage && run?.importState === "needs_review";
  const isSearchReady =
    (directComplete && !importId) || (isPublished && run?.indexState === "search_ready");
  const isIndexStale = isPublished && run?.indexState === "stale";
  const isIndexing =
    isPublished &&
    (run?.indexState === "indexing" || run?.indexState === "not_indexed");

  const blockingCount =
    run?.blockingIssueCount ??
    (run?.issues.filter((i) => !i.resolved && i.severity === "blocking_error")
      .length ??
      0);

  const terminalStop =
    Boolean(uploadError) ||
    statusUnknown ||
    parseFailed ||
    isSearchReady ||
    isIndexStale ||
    isNeedsReview;

  const step1Status: PipelineStepStatus = uploadError
    ? "error"
    : uploadDone
      ? "done"
      : "active";

  const mappedFieldCount =
    run?.columns.filter(
      (c) => c.outcome === "mapped" || Boolean(c.proposedTargetField),
    ).length ?? 0;
  const customFieldCount =
    run?.columns.filter((c) => c.outcome === "attribute").length ?? 0;
  const rowCount = run?.totalRowCount ?? run?.sheets[0]?.rowCount ?? 0;

  const step2Status: PipelineStepStatus = uploadError
    ? "pending"
    : statusUnknown
      ? "warning"
      : parseFailed
        ? "error"
        : !uploadDone
          ? "pending"
          : isPublished || isNeedsReview || isPublishingStage
            ? "done"
            : "active";

  const publishedRows =
    run?.readinessLedger?.publishedRows ??
    run?.rowOutcomes?.published ??
    run?.rowOutcomes?.accepted ??
    0;
  const acceptedRows =
    run?.readinessLedger?.acceptedRows ??
    (run?.rowOutcomes?.accepted ?? 0) +
      (run?.rowOutcomes?.published ?? 0) +
      (run?.rowOutcomes?.unchanged ?? 0);
  const duplicateRows =
    run?.readinessLedger?.duplicateRows ??
    (run?.issues
      .filter((i) => i.code === "duplicate_auto_resolved" || i.code === "duplicate_identity")
      .reduce((sum, i) => sum + (i.rowCount ?? i.sampleCellRefs.length), 0) ?? 0);
  const excludedRows = run?.readinessLedger?.excludedRows ?? (run?.rowOutcomes?.excluded ?? 0);
  const needsReviewRows = run?.readinessLedger?.needsReviewRows ?? (run?.rowOutcomes?.needs_review ?? 0);
  const searchableRows =
    run?.readinessLedger?.searchableReadyRows ?? (isSearchReady ? publishedRows || acceptedRows : 0);

  const step3Status: PipelineStepStatus =
    uploadError || parseFailed || statusUnknown
      ? "pending"
      : isPublished
        ? "done"
        : isPublishingStage
          ? "active"
          : isNeedsReview
            ? blockingCount > 0
              ? "error"
              : "warning"
            : "pending";

  const expectedChunks = run?.expectedChunks ?? 0;
  const embeddedChunks = run?.embeddedChunks ?? 0;
  const indexPct = run?.indexingProgressPct ?? 0;

  const step4Status: PipelineStepStatus =
    uploadError || parseFailed || statusUnknown || isNeedsReview
      ? "pending"
      : isSearchReady
        ? "done"
        : isIndexStale
          ? "warning"
          : isIndexing
            ? "active"
            : "pending";

  let compositePct = 0;
  if (isSearchReady) {
    compositePct = 100;
  } else if (isIndexStale) {
    compositePct = Math.max(68, 65 + Math.round(indexPct * 0.34));
  } else if (isIndexing) {
    compositePct = Math.min(99, Math.max(66, 65 + Math.round(indexPct * 0.34)));
  } else if (isPublishingStage) {
    compositePct = 56;
  } else if (isNeedsReview) {
    compositePct = 50;
  } else if (uploadDone && run) {
    const p = run.processingProgressPct ?? 10;
    compositePct = Math.min(48, Math.max(16, 15 + Math.round(p * 0.4)));
  } else if (uploadDone) {
    compositePct = 16;
  } else {
    compositePct = Math.max(3, Math.round(uploadPct * 0.15));
  }

  const headlineText = uploadError
    ? "Upload didn't finish"
    : statusUnknown
      ? "Checking status paused"
      : parseFailed
        ? "We couldn't read this file"
        : isSearchReady
          ? "All set! Your items are ready"
          : isIndexStale
            ? "Saved · Finishing AI setup"
            : isNeedsReview
              ? blockingCount > 0
                ? "Quick check needed"
                : "Saved · Waiting for approval"
              : isIndexing
                ? "Getting everything ready for AI…"
                : isPublishingStage
                  ? "Saving your items…"
                  : uploadDone
                    ? "Reading your file…"
                    : "Uploading your file…";

  return {
    resolvedFileName,
    resolvedCategorySlug,
    resolvedSourceId,
    targetListHref,
    uploadDone,
    parseFailed,
    statusUnknown,
    statusError: statusUnknown ? statusFetchError : null,
    isPublishingStage,
    isPublished,
    isNeedsReview,
    isSearchReady,
    isIndexStale,
    isIndexing,
    terminalStop,
    shouldAutoRedirect: Boolean(autoRedirect && isSearchReady),
    blockingCount,
    mappedFieldCount,
    customFieldCount,
    rowCount,
    acceptedRows,
    publishedRows,
    duplicateRows,
    excludedRows,
    needsReviewRows,
    searchableRows,
    expectedChunks,
    embeddedChunks,
    indexPct,
    compositePct,
    step1Status,
    step2Status,
    step3Status,
    step4Status,
    headlineText,
  };
}
