"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, Download, FileText, Loader2, Pencil, RefreshCw } from "lucide-react";
import type { Audience, TurnOwnedArtifactView } from "@/lib/conversations/api";
import { getDraftPdfStatus, getQuoteDraftPdfUrl, retryDraftPdf } from "@/lib/commercial/api";
import { describeApiError } from "@/lib/api/errors";
import { QuotePreviewEditorModal } from "./QuotePreviewEditorModal";

export interface TurnArtifactCardProps {
  workspaceId: string;
  audience: Audience;
  artifact: TurnOwnedArtifactView;
  readOnly?: boolean;
  onToast?: (msg: string) => void;
}

/**
 * Isolated single-column inline quotation file card bound to ONE immutable draft version ID (Section 8).
 *
 * Guarantees:
 *  - Bound strictly to `artifact.draftVersionId` (never reads thread-wide "latest PDF").
 *  - Polls ONLY while `queued` or `rendering` and stops immediately on terminal state or unmount.
 *  - Direct attachment download via blob + `<a download>` — ZERO side viewer, preview modal,
 *    iframe, new tab, or route change.
 *  - Never exposes raw phone numbers, storage keys, internal template slugs, or debug receipt chips.
 */
export function TurnArtifactCard({
  workspaceId,
  audience,
  artifact,
  readOnly = false,
  onToast,
}: TurnArtifactCardProps) {
  const [polledState, setPolledState] = React.useState<{
    draftId: string;
    pdfStatus: TurnOwnedArtifactView["pdfStatus"];
    pdfError: string | null;
  } | null>(null);
  const [downloading, setDownloading] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [overrideArtifact, setOverrideArtifact] = React.useState<{
    baseDraftId: string;
    artifact: TurnOwnedArtifactView;
  } | null>(null);
  const activeArtifact =
    overrideArtifact && overrideArtifact.baseDraftId === artifact.draftVersionId
      ? overrideArtifact.artifact
      : artifact;

  const activePolled =
    polledState && polledState.draftId === activeArtifact.draftVersionId ? polledState : null;
  const pdfStatus = activePolled ? activePolled.pdfStatus : activeArtifact.pdfStatus;
  const pdfError = activePolled ? activePolled.pdfError : (activeArtifact.pdfError ?? null);

  // Bounded polling ONLY for non-terminal rendering states; stops cleanly on ready/failed/unmount
  React.useEffect(() => {
    if (pdfStatus !== "queued" && pdfStatus !== "rendering") return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 40;

    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > maxAttempts) {
        window.clearInterval(timer);
        return;
      }
      void getDraftPdfStatus(workspaceId, activeArtifact.draftVersionId, audience)
        .then((status) => {
          if (cancelled) return;
          setPolledState({
            draftId: activeArtifact.draftVersionId,
            pdfStatus: status.pdfStatus,
            pdfError: status.error ?? null,
          });
          if (status.pdfStatus === "ready" || status.pdfStatus === "failed") {
            window.clearInterval(timer);
          }
        })
        .catch(() => undefined);
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [workspaceId, audience, activeArtifact.draftVersionId, pdfStatus]);

  const fileName = activeArtifact.fileName || `${activeArtifact.draftCode}.pdf`;
  const isReady = pdfStatus === "ready";
  const isPending = pdfStatus === "queued" || pdfStatus === "rendering";
  const isFailed = pdfStatus === "failed";
  const statusTag =
    activeArtifact.approvalStatus === "pending_approval"
      ? "Pending approval"
      : activeArtifact.approvalStatus === "revoked"
        ? "Revoked"
        : "Quotation";

  const handleDownload = async () => {
    if (!isReady || downloading) return;
    setDownloading(true);
    try {
      const url = getQuoteDraftPdfUrl(workspaceId, activeArtifact.draftVersionId, audience);
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        throw new Error(`Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      try {
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = fileName;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      }
    } catch (err) {
      onToast?.(describeApiError(err, "Could not download quotation PDF."));
    } finally {
      setDownloading(false);
    }
  };

  const handleRetry = async () => {
    if (readOnly || retrying) return;
    setRetrying(true);
    setPolledState({
      draftId: artifact.draftVersionId,
      pdfStatus: "rendering",
      pdfError: null,
    });
    try {
      const next = await retryDraftPdf(workspaceId, artifact.draftVersionId, audience);
      setPolledState({
        draftId: artifact.draftVersionId,
        pdfStatus: next.pdfStatus,
        pdfError: next.error ?? null,
      });
    } catch (err) {
      const msg = describeApiError(err, "Could not retry PDF generation.");
      setPolledState({
        draftId: artifact.draftVersionId,
        pdfStatus: "failed",
        pdfError: msg,
      });
      onToast?.(msg);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      data-testid="turn-artifact-card"
      data-draft-id={artifact.draftVersionId}
      data-draft-code={artifact.draftCode}
      data-owner-turn-id={artifact.ownerTurnId}
      className="mt-2.5 flex flex-col gap-1.5"
    >
      {/* Small truthful status line directly above the single-column file card */}
      <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
        {isReady ? (
          <>
            <CheckCircle2 size={13} className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span className="text-emerald-700 dark:text-emerald-300">PDF ready</span>
          </>
        ) : isPending ? (
          <>
            <Loader2 size={13} className="shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span className="text-[var(--text-secondary)]">Preparing PDF…</span>
          </>
        ) : (
          <>
            <AlertCircle size={13} className="shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
            <span className="text-red-700 dark:text-red-300">
              Draft saved. PDF creation failed.
            </span>
          </>
        )}
      </div>

      {/* Clean single-column accessible inline file card */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-2.5 shadow-[var(--shadow-xs)]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
            <FileText size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-semibold text-[var(--text-primary)]">
              {fileName}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              {statusTag}
              {artifact.pdfPageCount ? ` · ${artifact.pdfPageCount} page${artifact.pdfPageCount === 1 ? "" : "s"}` : ""}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!readOnly && activeArtifact.reviewId ? (
            <button
              type="button"
              onClick={() => setEditorOpen(true)}
              data-testid="edit-artifact-preview-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-indigo-400"
            >
              <Pencil size={12} aria-hidden="true" />
              <span>Edit</span>
            </button>
          ) : null}
          {isFailed && !readOnly ? (
            <button
              type="button"
              onClick={() => void handleRetry()}
              disabled={retrying}
              data-testid="retry-artifact-pdf-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 disabled:opacity-50"
            >
              {retrying ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              <span>Retry PDF</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={!isReady || downloading}
              aria-disabled={!isReady || downloading}
              data-testid="download-artifact-pdf-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {downloading || isPending ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              <span>Download quotation PDF</span>
            </button>
          )}
        </div>
      </div>

      {isFailed && pdfError ? (
        <div className="text-[11px] text-red-600 dark:text-red-400">{pdfError}</div>
      ) : null}

      {activeArtifact.reviewId ? (
        <QuotePreviewEditorModal
          open={editorOpen}
          workspaceId={workspaceId}
          reviewId={activeArtifact.reviewId}
          audience={audience}
          initialMode="edit"
          readOnly={readOnly}
          onClose={() => setEditorOpen(false)}
          onDraftConfirmed={(draft) => {
            setOverrideArtifact({
              baseDraftId: artifact.draftVersionId,
              artifact: {
                ...activeArtifact,
                id: draft.id,
                draftVersionId: draft.id,
                draftCode: draft.draftCode,
                versionNumber: draft.versionNumber,
                fileName: `${draft.draftCode}.pdf`,
                approvalStatus: draft.approvalStatus,
                pdfStatus: draft.pdfStatus ?? "ready",
                pdfPageCount: draft.pdfPageCount ?? null,
                pdfSizeBytes: draft.pdfSizeBytes ?? null,
                pdfError: draft.pdfError ?? null,
              },
            });
          }}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
