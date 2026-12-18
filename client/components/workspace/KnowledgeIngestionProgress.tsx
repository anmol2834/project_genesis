"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Database,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  UploadCloud,
  Wand2,
} from "lucide-react";
import { describeApiError } from "@/lib/api/errors";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { knowledgeQueryKeys, useImportRun, useKnowledgeMutations } from "@/lib/knowledge/hooks";
import { useReconcileIndex } from "@/lib/knowledge/operation-hooks";
import {
  derivePipelineState,
  formatBytes,
  formatDuration,
  type PipelineStepStatus,
} from "@/lib/knowledge/ingestion-progress";
import type { KnowledgeCategorySlug } from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";

export interface KnowledgeIngestionProgressProps {
  fileName: string;
  fileSizeBytes?: number;
  categorySlug: KnowledgeCategorySlug;
  categoryLabel: string;
  /** Byte transfer progress 0..100 before importRun is returned. */
  uploadPct: number;
  uploadedBytes?: number;
  /** Set once finalize returns an importId, or when tracking an existing import route. */
  importId: string | null;
  /** Optional known sourceId prior to run hydration or for local non-tabular uploads. */
  sourceId?: string | null;
  /** Marks instant completion (e.g. direct non-queued upload or local adapter). */
  directComplete?: boolean;
  /** Optional transfer error prior to receiving an importId. */
  uploadError?: string | null;
  /** Automatically navigate straight to the category product/entry list when ready. */
  autoRedirect?: boolean;
  baseKnowledgePath: string;
  onReset?: () => void;
  onRetryUpload?: () => void;
  onDeleteFailed?: () => void;
  /** Optional link to resolve unmapped required column issues if auto-publish stops. */
  manualResolveHref?: string;
}

export function KnowledgeIngestionProgress({
  fileName,
  fileSizeBytes,
  categorySlug,
  categoryLabel,
  uploadPct,
  uploadedBytes,
  importId,
  sourceId,
  directComplete = false,
  uploadError = null,
  autoRedirect = true,
  baseKnowledgePath,
  onReset,
  onRetryUpload,
  onDeleteFailed,
  manualResolveHref,
}: KnowledgeIngestionProgressProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { scope, permissions } = useKnowledgeContext();
  const { showToast } = useWorkspaceShell();
  const importQuery = useImportRun(importId ?? "");
  const reconcile = useReconcileIndex();
  const { retryImport } = useKnowledgeMutations();

  const run = importQuery.data ?? null;
  const statusFetchError = importQuery.isError
    ? describeApiError(importQuery.error, "Could not reach the server to check status.")
    : null;
  const state = derivePipelineState({
    fileName,
    categorySlug,
    baseKnowledgePath,
    uploadPct,
    importId,
    sourceId,
    directComplete,
    uploadError,
    statusFetchError,
    run,
    autoRedirect,
  });

  const [timing, setTiming] = React.useState<{ startedAt: number; now: number }>(
    () => {
      const t = Date.now();
      return { startedAt: t, now: t };
    },
  );
  const redirectedRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (state.terminalStop) return;
    const timer = window.setInterval(() => {
      setTiming((prev) => ({ startedAt: prev.startedAt, now: Date.now() }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state.terminalStop]);

  const elapsedSeconds = Math.max(
    0,
    Math.floor((timing.now - timing.startedAt) / 1000),
  );

  // Invalidate knowledge queries & trigger automatic direct redirect to product/category list.
  React.useEffect(() => {
    if (!state.shouldAutoRedirect) return;
    if (redirectedRef.current === state.targetListHref) return;
    redirectedRef.current = state.targetListHref;

    const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
    void queryClient.invalidateQueries({ queryKey: keys.root });

    const timeoutId = window.setTimeout(() => {
      showToast(
        state.rowCount > 0
          ? `${state.resolvedFileName} added — ${state.rowCount.toLocaleString()} items ready`
          : `${state.resolvedFileName} is ready`,
      );
      router.push(state.targetListHref);
    }, 650);

    return () => window.clearTimeout(timeoutId);
  }, [
    state.shouldAutoRedirect,
    state.targetListHref,
    state.resolvedFileName,
    state.rowCount,
    scope.userId,
    scope.workspaceId,
    queryClient,
    showToast,
    router,
  ]);

  const stageStr = run?.importStage ?? "";

  const parseSubtext = (() => {
    if (uploadError) return "Waiting for file upload";
    if (!state.uploadDone) return "Will start right after upload";
    if (state.statusUnknown) {
      return state.statusError || "Status check interrupted. Your file is uploaded; click Retry status check.";
    }
    if (state.parseFailed) {
      return run?.errorMessage || "We couldn't read this file. Please try another file.";
    }
    if (state.step2Status === "done") {
      return state.rowCount > 0
        ? `${state.rowCount.toLocaleString()} items read (${state.mappedFieldCount} standard, ${state.customFieldCount} custom details)`
        : "Your file has been read and organized";
    }
    switch (stageStr) {
      case "inventory":
        return "Reading your file contents…";
      case "mapping":
        return "Understanding your columns and details…";
      case "staging":
        return "Organizing your items…";
      case "validate":
        return "Checking your items for accuracy…";
      default:
        return "Preparing to read your file…";
    }
  })();

  const dbSubtext = (() => {
    if (state.step3Status === "pending") {
      return "Adds your items to your workspace";
    }
    if (state.step3Status === "active") {
      return state.rowCount > 0
        ? `Saving ${state.rowCount.toLocaleString()} items to your catalog…`
        : "Saving your items to your catalog…";
    }
    if (state.step3Status === "done") {
      const extras = [
        state.duplicateRows > 0 ? `${state.duplicateRows.toLocaleString()} duplicates handled` : null,
        state.excludedRows > 0 ? `${state.excludedRows.toLocaleString()} excluded` : null,
        state.needsReviewRows > 0 ? `${state.needsReviewRows.toLocaleString()} held for review` : null,
      ].filter(Boolean);
      const base =
        state.publishedRows > 0
          ? `${state.publishedRows.toLocaleString()} items saved to your catalog`
          : "Items saved to your catalog";
      return extras.length ? `${base} (${extras.join(", ")})` : base;
    }
    if (state.step3Status === "warning") {
      return permissions.canPublishAndApprove
        ? "Please confirm the remaining details to finish saving"
        : "Your file is ready and waiting for an admin to approve";
    }
    return (
      run?.issues.find((i) => !i.resolved && i.severity === "blocking_error")
        ?.title ?? "One required detail needs a quick selection"
    );
  })();

  const vectorSubtext = (() => {
    if (state.step4Status === "pending") {
      return "Helps your assistant find and answer questions accurately";
    }
    if (state.step4Status === "active") {
      if (state.indexPct > 0) {
        return `Preparing your items for search and AI replies (${state.indexPct}%)`;
      }
      return "Getting your assistant ready to answer questions…";
    }
    if (state.step4Status === "done") {
      return "Ready for instant search and AI replies";
    }
    return "Your items are saved; AI setup paused and can be retried anytime";
  })();

  const statusBadge = (() => {
    if (uploadError || state.parseFailed || (state.isNeedsReview && state.blockingCount > 0)) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300/80 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-800 dark:text-rose-300">
          <AlertTriangle className="h-3 w-3" />
          Needs Attention
        </span>
      );
    }
    if (state.isSearchReady) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/80 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-700/70 dark:text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          Ready
        </span>
      );
    }
    if (state.isIndexStale || state.isNeedsReview || state.statusUnknown) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/80 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-700/70 dark:text-amber-300">
          <ShieldAlert className="h-3 w-3" />
          {state.statusUnknown ? "Connection Paused" : state.isIndexStale ? "Almost Ready" : "Pending"}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-300/70 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:border-indigo-700/70 dark:text-indigo-300">
        <Loader2 className="h-3 w-3 animate-spin" />
        In Progress
      </span>
    );
  })();

  const steps: Array<{
    id: string;
    label: string;
    subtext: string;
    status: PipelineStepStatus;
    icon: React.ReactNode;
    subProgress?: number;
  }> = [
    {
      id: "upload",
      label: "Uploading File",
      subtext: uploadError
        ? uploadError
        : state.uploadDone
          ? `File uploaded${fileSizeBytes ? ` (${formatBytes(fileSizeBytes)})` : ""}`
          : uploadedBytes && fileSizeBytes
            ? `Uploading ${formatBytes(uploadedBytes)} of ${formatBytes(fileSizeBytes)} (${uploadPct}%)`
            : `Uploading your file (${uploadPct}%)`,
      status: state.step1Status,
      icon: <UploadCloud className="h-4 w-4" />,
      subProgress: !state.uploadDone && !uploadError ? uploadPct : undefined,
    },
    {
      id: "mapping",
      label: "Reading & Organizing Data",
      subtext: parseSubtext,
      status: state.step2Status,
      icon: <Wand2 className="h-4 w-4" />,
      subProgress:
        state.step2Status === "active"
          ? Math.max(8, run?.processingProgressPct ?? 12)
          : undefined,
    },
    {
      id: "database",
      label: "Saving to Your Catalog",
      subtext: dbSubtext,
      status: state.step3Status,
      icon: <Database className="h-4 w-4" />,
    },
    {
      id: "vectors",
      label: "Making Ready for AI & Search",
      subtext: vectorSubtext,
      status: state.step4Status,
      icon: <Cpu className="h-4 w-4" />,
      subProgress:
        state.step4Status === "active" ? Math.max(4, state.indexPct) : undefined,
    },
  ];

  const handleRetryIndex = () => {
    if (!state.resolvedSourceId) return;
    reconcile.mutate(
      { repair: true, sourceId: state.resolvedSourceId, force: true },
      {
        onSuccess: () => {
          showToast("Restarting AI setup…");
          void importQuery.refetch();
        },
        onError: (err) => {
          showToast(describeApiError(err, "Could not restart setup. Please try again."));
        },
      },
    );
  };

  return (
    <section
      aria-label="File upload progress"
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm"
    >
      {/* Stylish Animated Gradient Header */}
      <div className="relative overflow-hidden border-b border-border/80 bg-gradient-to-br from-indigo-500/[0.08] via-violet-500/[0.05] to-card px-5 py-4 dark:from-indigo-500/[0.14] dark:via-violet-500/[0.08]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
              {!state.terminalStop ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 animate-ping rounded-2xl bg-indigo-500/20"
                />
              ) : null}
              <span
                className={`relative flex h-12 w-12 items-center justify-center rounded-2xl border shadow-xs ${
                  state.isSearchReady
                    ? "border-emerald-300 bg-emerald-500/15 text-emerald-600 dark:border-emerald-700 dark:text-emerald-300"
                    : uploadError || state.parseFailed
                      ? "border-rose-300 bg-rose-500/15 text-rose-600 dark:border-rose-700 dark:text-rose-300"
                      : state.isIndexStale || state.isNeedsReview
                        ? "border-amber-300 bg-amber-500/15 text-amber-600 dark:border-amber-700 dark:text-amber-300"
                        : "border-indigo-300/80 bg-indigo-500/12 text-indigo-600 dark:border-indigo-700/70 dark:text-indigo-300"
                }`}
              >
                {state.isSearchReady ? (
                  <CheckCircle2 className="h-6 w-6" />
                ) : uploadError || state.parseFailed ? (
                  <AlertTriangle className="h-6 w-6" />
                ) : (
                  <Sparkles className="h-6 w-6" />
                )}
              </span>
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold tracking-tight text-foreground sm:text-base">
                  {state.headlineText}
                </h2>
                {statusBadge}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground/85">
                  <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="truncate">{state.resolvedFileName}</span>
                </span>
                <span aria-hidden="true">·</span>
                <span>{categoryLabel}</span>
                {fileSizeBytes ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(fileSizeBytes)}</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3 self-start sm:self-center">
            <div className="rounded-xl border border-border/80 bg-background/70 px-3 py-1.5 text-right backdrop-blur-xs">
              <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                {state.terminalStop ? "Time" : "Progress"}
              </p>
              <p className="font-mono text-sm font-bold tabular-nums text-foreground">
                {state.compositePct}%{" "}
                <span className="text-[11px] font-normal text-muted-foreground">
                  ({formatDuration(elapsedSeconds)})
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Smooth Multi-Tone Composite Progress Track */}
        <div
          role="progressbar"
          aria-valuenow={state.compositePct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Overall upload progress"
          className="relative mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800/90"
        >
          <div
            style={{ width: `${state.compositePct}%` }}
            className={`relative h-full overflow-hidden rounded-full transition-[width] duration-500 ease-out ${
              state.isSearchReady
                ? "bg-gradient-to-r from-emerald-500 to-teal-400"
                : uploadError || state.parseFailed
                  ? "bg-rose-500"
                  : state.isIndexStale || state.isNeedsReview
                    ? "bg-gradient-to-r from-indigo-500 to-amber-500"
                    : "bg-gradient-to-r from-indigo-600 via-violet-500 to-sky-500"
            }`}
          >
            {!state.terminalStop ? (
              <div
                aria-hidden="true"
                className="pipeline-progress-sheen absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent"
              />
            ) : null}
          </div>
        </div>
      </div>

      {/* 4-Stage Pipeline Timeline */}
      <div className="space-y-2.5 p-4 sm:p-5">
        {steps.map((step, idx) => {
          const isDone = step.status === "done";
          const isActive = step.status === "active";
          const isError = step.status === "error";
          const isWarning = step.status === "warning";

          return (
            <div
              key={step.id}
              className={`rounded-xl border px-3.5 py-3 transition-all ${
                isActive
                  ? "border-indigo-400/70 bg-indigo-500/[0.04] shadow-2xs dark:border-indigo-500/60 dark:bg-indigo-500/[0.08]"
                  : isDone
                    ? "border-emerald-300/60 bg-emerald-500/[0.03] dark:border-emerald-800/50 dark:bg-emerald-950/20"
                    : isError
                      ? "border-rose-300/80 bg-rose-500/[0.05] dark:border-rose-800/70 dark:bg-rose-950/25"
                      : isWarning
                        ? "border-amber-300/70 bg-amber-500/[0.05] dark:border-amber-800/60 dark:bg-amber-950/20"
                        : "border-border/75 bg-muted/20 opacity-75"
              }`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border text-xs font-semibold ${
                    isDone
                      ? "border-emerald-300 bg-emerald-500/15 text-emerald-600 dark:border-emerald-700 dark:text-emerald-300"
                      : isActive
                        ? "border-indigo-400/70 bg-indigo-500/15 text-indigo-600 dark:border-indigo-600 dark:text-indigo-300"
                        : isError
                          ? "border-rose-300 bg-rose-500/15 text-rose-600 dark:border-rose-700 dark:text-rose-300"
                          : isWarning
                            ? "border-amber-300 bg-amber-500/15 text-amber-700 dark:border-amber-700 dark:text-amber-300"
                            : "border-border bg-card text-muted-foreground"
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : isActive ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isError ? (
                    <AlertTriangle className="h-4 w-4" />
                  ) : (
                    step.icon
                  )}
                </span>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground sm:text-[13px]">
                      <span className="mr-1.5 font-mono text-[11px] text-muted-foreground">
                        0{idx + 1}.
                      </span>
                      {step.label}
                    </p>
                    <span
                      className={`shrink-0 text-[11px] font-semibold ${
                        isDone
                          ? "text-emerald-600 dark:text-emerald-400"
                          : isActive
                            ? "text-indigo-600 dark:text-indigo-400"
                            : isError
                              ? "text-rose-600 dark:text-rose-400"
                              : isWarning
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-muted-foreground"
                      }`}
                    >
                      {isDone
                        ? "Done"
                        : isActive
                          ? typeof step.subProgress === "number"
                            ? `${step.subProgress}%`
                            : "Working"
                          : isError
                            ? "Failed"
                            : isWarning
                              ? "Check"
                              : "Waiting"}
                    </span>
                  </div>

                  <p
                    className={`text-[11px] leading-relaxed ${
                      isActive
                        ? "font-medium text-foreground/85"
                        : isError
                          ? "text-rose-700 dark:text-rose-300"
                          : "text-muted-foreground"
                    }`}
                  >
                    {step.subtext}
                  </p>

                  {typeof step.subProgress === "number" ? (
                    <div className="pt-1">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                        <div
                          style={{ width: `${Math.max(4, step.subProgress)}%` }}
                          className="h-full rounded-full bg-indigo-500 transition-[width] duration-300 ease-out"
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}

        {/* Terminal Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/75 pt-3">
          <p className="text-[11px] text-muted-foreground">
            {state.isSearchReady
              ? `Taking you to ${categoryLabel}…`
              : state.statusUnknown
                ? "Your file is safely received on the server. Click Retry status check to continue tracking."
                : uploadError || state.parseFailed
                  ? "Your existing catalog was not changed."
                : state.isIndexStale
                  ? "Your items are already saved and ready to view right now."
                  : state.isNeedsReview
                    ? state.blockingCount > 0
                      ? "Please review one detail to finish adding this file."
                      : "Your items are organized and ready."
                    : `Hang tight — we'll open your ${categoryLabel} automatically as soon as everything is ready.`}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            {state.statusUnknown ? (
              <button
                type="button"
                onClick={() => void importQuery.refetch()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-amber-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry status check
              </button>
            ) : null}

            {state.parseFailed && importId && !state.statusUnknown ? (
              <button
                type="button"
                disabled={retryImport.isPending}
                onClick={() => void retryImport.mutateAsync(importId).catch((err) => showToast(describeApiError(err)))}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-50"
              >
                {retryImport.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Retry processing
              </button>
            ) : null}

            {(uploadError || state.parseFailed) && onRetryUpload ? (
              <button
                type="button"
                onClick={onRetryUpload}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 dark:bg-indigo-500"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Try Again
              </button>
            ) : null}

            {(uploadError || state.parseFailed) && onReset ? (
              <button
                type="button"
                onClick={onReset}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted/60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Upload Again
              </button>
            ) : null}

            {state.parseFailed && onDeleteFailed ? (
              <button
                type="button"
                onClick={onDeleteFailed}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </button>
            ) : null}

            {state.isIndexStale && state.resolvedSourceId ? (
              <button
                type="button"
                disabled={reconcile.isPending}
                onClick={handleRetryIndex}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
              >
                {reconcile.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Retry Setup
              </button>
            ) : null}

            {state.isNeedsReview && state.blockingCount > 0 && manualResolveHref ? (
              <Link
                href={manualResolveHref}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-amber-700"
              >
                Review Details
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : null}

            {(state.isSearchReady ||
              state.isIndexStale ||
              (state.isNeedsReview && state.blockingCount === 0)) && (
              <Link
                href={state.targetListHref}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                <span>Open {categoryLabel}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
