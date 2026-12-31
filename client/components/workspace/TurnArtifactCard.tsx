"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, Download, FileText, Loader2, Pencil, RefreshCw, Sparkles, X } from "lucide-react";
import type { Audience, TurnOwnedArtifactView } from "@/lib/conversations/api";
import {
  directEditDraftPdf,
  getDraftPdfStatus,
  getQuoteDraftPdfUrl,
  retryDraftPdf,
  type DirectPdfEditResponse,
} from "@/lib/commercial/api";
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
  const [directEditOpen, setDirectEditOpen] = React.useState(false);
  const [directEditInstruction, setDirectEditInstruction] = React.useState("");
  const [directEditing, setDirectEditing] = React.useState(false);
  const [directEditResult, setDirectEditResult] = React.useState<DirectPdfEditResponse | null>(null);
  const [directEditError, setDirectEditError] = React.useState<string | null>(null);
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

  const handleDirectPdfEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = directEditInstruction.trim();
    if (!cmd || directEditing || readOnly || !isReady) return;
    setDirectEditing(true);
    setDirectEditError(null);
    try {
      const res = await directEditDraftPdf(workspaceId, activeArtifact.draftVersionId, {
        audience,
        instruction: cmd,
      });
      setDirectEditResult(res);
      setDirectEditInstruction("");
      onToast?.(
        `Edited ${res.editsApplied.length} field(s) directly in PDF (${res.verification.passed ? "Verified · 0 overlaps" : "Review warnings"}).`,
      );
    } catch (err) {
      setDirectEditError(describeApiError(err, "Could not apply direct PDF edit."));
    } finally {
      setDirectEditing(false);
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
          {!readOnly && isReady ? (
            <button
              type="button"
              onClick={() => {
                setDirectEditOpen((v) => !v);
                setDirectEditError(null);
              }}
              data-testid="direct-pdf-edit-btn"
              title="Edit text directly inside the generated PDF using coordinate detection, redaction & overlay"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                directEditOpen
                  ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  : "border-[var(--border-default)] bg-[var(--surface-card-subtle)] text-[var(--text-primary)] hover:border-indigo-400"
              }`}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>AI PDF Edit</span>
            </button>
          ) : null}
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

      {directEditOpen && isReady && !readOnly ? (
        <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-800/70 bg-indigo-50/40 dark:bg-indigo-950/25 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-indigo-900 dark:text-indigo-200">
              <Sparkles size={12} />
              <span>Direct PDF Coordinate Edit (Redact + Overlay + Visual Check)</span>
            </div>
            <button
              type="button"
              onClick={() => setDirectEditOpen(false)}
              className="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
              aria-label="Close direct PDF editor"
            >
              <X size={13} />
            </button>
          </div>
          <form onSubmit={(e) => void handleDirectPdfEdit(e)} className="flex items-center gap-2">
            <input
              type="text"
              value={directEditInstruction}
              onChange={(e) => setDirectEditInstruction(e.target.value)}
              placeholder='e.g. "Quotation No ke aage wali value QT-999 kar do" or "Replace Rahul Mehta with Priya Sharma"'
              className="flex-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={directEditing || !directEditInstruction.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {directEditing ? <Loader2 size={12} className="animate-spin" /> : null}
              <span>{directEditing ? "Applying…" : "Apply"}</span>
            </button>
          </form>
          {directEditError ? (
            <div className="text-[11px] text-red-600 dark:text-red-400">{directEditError}</div>
          ) : null}
          {directEditResult ? (
            <div className="space-y-1 rounded-lg border border-emerald-200/80 dark:border-emerald-800/60 bg-white/90 dark:bg-zinc-900/80 p-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                  {directEditResult.verification.passed
                    ? `Visual Check Passed · ${directEditResult.verification.overlapsDetected} overlaps · ${directEditResult.verification.iterations} pass`
                    : `Applied with warnings (${directEditResult.verification.iterations} pass)`}
                </span>
                <span className="font-mono text-[10px] text-slate-400">{directEditResult.durationMs}ms</span>
              </div>
              {directEditResult.editsApplied.map((ed, i) => (
                <div key={i} className="text-slate-600 dark:text-zinc-300">
                  <span className="font-mono text-[10px] text-indigo-600 dark:text-indigo-400">
                    p{ed.page} [{Math.round(ed.redactedBox.x1)},{Math.round(ed.redactedBox.y1)}]
                  </span>{" "}
                  <span className="line-through opacity-70">{ed.originalText || "box"}</span> →{" "}
                  <strong className="text-slate-900 dark:text-zinc-100">{ed.replacementText}</strong>{" "}
                  <span className="text-[10px] text-slate-400">
                    ({ed.fontSize}pt · bg {ed.backgroundColorHex})
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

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
