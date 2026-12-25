"use client";

import * as React from "react";
import { CheckCircle2, Eye, FileText, Loader2 } from "lucide-react";
import type { Audience } from "@/lib/conversations/api";
import {
  confirmQuoteDraft,
  getQuoteReview,
  prepareQuoteConfirmation,
  type ConfirmDraftResponse,
  type QuoteReviewDetail,
} from "@/lib/commercial/api";
import { describeApiError } from "@/lib/api/errors";
import { QuotePreviewEditorModal } from "./QuotePreviewEditorModal";

export interface QuoteDraftPreviewCardProps {
  workspaceId: string;
  reviewId: string;
  audience: Audience;
  revision?: number;
  buyerName?: string | null;
  lineCount?: number;
  totalUnits?: number;
  currency?: string | null;
  totalDisplay?: string | null;
  readOnly?: boolean;
  onDraftCreated: (draft: ConfirmDraftResponse["draft"]) => void;
  onReviewUpdated?: (review: QuoteReviewDetail) => void;
  onToast?: (msg: string) => void;
}

function formatCompactMoney(amount: string | null | undefined, currency: string | null | undefined): string | null {
  if (!amount) return null;
  const num = Number(String(amount).replace(/,/g, ""));
  if (!Number.isFinite(num)) return null;
  const code = (currency || "INR").toUpperCase();
  const formatted = new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", {
    maximumFractionDigits: 2,
  }).format(num);
  return code === "INR" ? `₹${formatted}` : `${code} ${formatted}`;
}

/**
 * Clean chatbox Draft Quotation Preview Card:
 *  - Shows a crisp miniature draft-sheet visual, buyer title, line/total summary,
 *    an **Open** button (launches the full Preview & Editor Modal with backdrop),
 *    and a **Confirm** button (generates the final downloadable PDF in 1 click).
 */
export function QuoteDraftPreviewCard({
  workspaceId,
  reviewId,
  audience,
  revision,
  buyerName,
  lineCount,
  totalUnits,
  currency,
  totalDisplay,
  readOnly = false,
  onDraftCreated,
  onReviewUpdated,
  onToast,
}: QuoteDraftPreviewCardProps) {
  const [modalOpen, setModalOpen] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [liveSummary, setLiveSummary] = React.useState<{
    revision: number;
    buyerName: string | null;
    lineCount: number;
    totalUnits: number;
    currency: string;
    totalStr: string | null;
  } | null>(null);

  const effectiveRevision = liveSummary?.revision ?? revision ?? 1;
  const effectiveBuyer = liveSummary?.buyerName ?? buyerName ?? null;
  const effectiveLines = liveSummary?.lineCount ?? lineCount ?? null;
  const effectiveUnits = liveSummary?.totalUnits ?? totalUnits ?? null;
  const effectiveCurrency = liveSummary?.currency ?? currency ?? "INR";
  const effectiveTotal = liveSummary?.totalStr ?? formatCompactMoney(totalDisplay, effectiveCurrency);

  const handleConfirmDirect = async () => {
    if (readOnly || confirming) return;
    setConfirming(true);
    try {
      const freshReview = await getQuoteReview(workspaceId, reviewId, audience);
      const prep = await prepareQuoteConfirmation(workspaceId, freshReview.id, {
        expectedRevision: freshReview.revision,
        audience,
        acknowledgeUnresolvedExclusions: true,
      });
      const confirmed = await confirmQuoteDraft(workspaceId, freshReview.id, {
        challengeId: prep.challengeId,
        expectedRevision: prep.expectedRevision,
        snapshotDigest: prep.snapshotDigest,
        audience,
      });
      onToast?.(`Quotation ${confirmed.draft.draftCode} PDF is ready to download.`);
      onDraftCreated(confirmed.draft);
    } catch (err) {
      onToast?.(describeApiError(err, "Could not confirm and generate quotation PDF."));
    } finally {
      setConfirming(false);
    }
  };

  return (
    <>
      <div
        data-testid="quote-draft-preview-card"
        data-review-id={reviewId}
        className="mt-2.5 flex flex-col gap-1.5"
      >
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-indigo-700 dark:text-indigo-300">
          <FileText size={13} className="shrink-0" aria-hidden="true" />
          <span>Draft preview ready · Open to edit or confirm to generate PDF</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-3 shadow-[var(--shadow-xs)]">
          {/* Miniature Draft Document Thumbnail + Summary */}
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              aria-label="Open quotation draft preview"
              className="group relative flex h-12 w-10 shrink-0 flex-col justify-between overflow-hidden rounded-lg border border-indigo-200/80 bg-white p-1.5 text-left shadow-xs transition-transform hover:scale-105 dark:border-indigo-500/30 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between">
                <span className="h-1.5 w-3 rounded-xs bg-slate-800 dark:bg-slate-200" />
                <span className="rounded-xs bg-indigo-500/15 px-1 text-[6px] font-bold tracking-wider text-indigo-700 dark:text-indigo-300">
                  DRAFT
                </span>
              </div>
              <div className="space-y-1">
                <span className="block h-0.5 w-full rounded-full bg-slate-200 dark:bg-slate-700" />
                <span className="block h-0.5 w-4/5 rounded-full bg-slate-200 dark:bg-slate-700" />
                <span className="block h-0.5 w-full rounded-full bg-slate-200 dark:bg-slate-700" />
              </div>
              <div className="flex justify-end">
                <span className="h-1 w-4 rounded-xs bg-emerald-500/70" />
              </div>
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {effectiveBuyer ? `Quotation Draft · ${effectiveBuyer}` : "Quotation Draft Preview"}
                </span>
                <span className="rounded-full bg-[var(--surface-card-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
                  r{effectiveRevision}
                </span>
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)]">
                {[
                  effectiveLines !== null ? `${effectiveLines} item${effectiveLines === 1 ? "" : "s"}` : null,
                  effectiveUnits !== null && effectiveUnits > 0 ? `${effectiveUnits} units` : null,
                  effectiveTotal ? effectiveTotal : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Editable draft preview"}
              </div>
            </div>
          </div>

          {/* Clean Open & Confirm Buttons */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              data-testid="quote-preview-open-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
            >
              <Eye size={13} aria-hidden="true" />
              <span>Open</span>
            </button>

            {!readOnly ? (
              <button
                type="button"
                onClick={() => void handleConfirmDirect()}
                disabled={confirming}
                data-testid="quote-preview-confirm-btn"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 disabled:opacity-50"
              >
                {confirming ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 size={13} aria-hidden="true" />
                )}
                <span>{confirming ? "Generating…" : "Confirm"}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <QuotePreviewEditorModal
        open={modalOpen}
        workspaceId={workspaceId}
        reviewId={reviewId}
        audience={audience}
        readOnly={readOnly}
        onClose={() => setModalOpen(false)}
        onReviewSaved={(saved) => {
          const active = saved.lines.filter((l) => !l.excluded);
          const cur = saved.totals?.currency ?? saved.currency ?? "INR";
          setLiveSummary({
            revision: saved.revision,
            buyerName: saved.buyerName ?? null,
            lineCount: active.length,
            totalUnits: active.reduce((acc, l) => acc + (Number(l.quotedQuantity) || 0), 0),
            currency: cur,
            totalStr: formatCompactMoney(saved.totals?.grandTotal ?? saved.totals?.subtotal, cur),
          });
          onReviewUpdated?.(saved);
        }}
        onDraftConfirmed={(draft) => {
          onDraftCreated(draft);
        }}
        onToast={onToast}
      />
    </>
  );
}
