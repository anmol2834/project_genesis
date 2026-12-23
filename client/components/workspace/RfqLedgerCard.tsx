"use client";

import * as React from "react";
import { Download, RefreshCw, ChevronLeft, ChevronRight, FileSpreadsheet, ClipboardCheck } from "lucide-react";
import {
  type Audience,
  getRfqExportUrl,
  patchRfqLine,
  retryRfqJob,
} from "@/lib/conversations/api";
import { createQuoteReview } from "@/lib/commercial/api";
import { useRfqJob, useRfqLines } from "@/lib/conversations/hooks";
import { describeApiError } from "@/lib/api/errors";

interface RfqLedgerCardProps {
  userId: string;
  workspaceId: string;
  rfqJobId: string;
  audience: Audience;
  onInspectEvidence: (evidenceId: string) => void;
  onReviewCreated?: (reviewId: string) => void;
  onToast: (msg: string) => void;
}

const STATUS_TABS = [
  { id: "all", label: "All" },
  { id: "verified", label: "Verified" },
  { id: "clarification_needed", label: "Clarification" },
  { id: "no_verified_match", label: "Unmatched" },
  { id: "failed", label: "Failed" },
];

export function RfqLedgerCard({
  userId,
  workspaceId,
  rfqJobId,
  audience,
  onInspectEvidence,
  onReviewCreated,
  onToast,
}: RfqLedgerCardProps) {
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [page, setPage] = React.useState(1);
  const [retrying, setRetrying] = React.useState(false);
  const [creatingReview, setCreatingReview] = React.useState(false);
  const [togglingLineId, setTogglingLineId] = React.useState<string | null>(null);

  const jobQuery = useRfqJob(userId, workspaceId, rfqJobId, audience);
  const linesQuery = useRfqLines(userId, workspaceId, rfqJobId, audience, statusFilter, page);
  const job = jobQuery.data;
  const lines = linesQuery.data;

  // Live checkpoint reconciliation: whenever the worker commits a new exact/wave checkpoint
  // or transitions status, refresh the visible ledger rows automatically!
  const lastCheckpointSigRef = React.useRef<string>("");
  const refetchLines = linesQuery.refetch;
  const checkpointSig = job
    ? `${job.status}:${job.processedLines}:${job.totalLines}:${job.verifiedCount}:${job.clarificationCount}`
    : "";
  React.useEffect(() => {
    if (!checkpointSig) return;
    if (lastCheckpointSigRef.current && lastCheckpointSigRef.current !== checkpointSig) {
      void refetchLines();
    }
    lastCheckpointSigRef.current = checkpointSig;
  }, [checkpointSig, refetchLines]);

  const handleCreateReview = async () => {
    setCreatingReview(true);
    try {
      const review = await createQuoteReview(workspaceId, {
        rfqJobId,
        audience,
      });
      onToast(`Opened collaborative quote review (r${review.revision}) with ${review.lines.length} line(s)`);
      onReviewCreated?.(review.id);
    } catch (err) {
      onToast(describeApiError(err, "Could not create quote review from this RFQ"));
    } finally {
      setCreatingReview(false);
    }
  };

  const handleToggleInclude = async (lineId: string, currentlyExcluded: boolean) => {
    setTogglingLineId(lineId);
    try {
      await patchRfqLine(workspaceId, rfqJobId, lineId, {
        audience,
        exclude: !currentlyExcluded,
      });
      onToast(currentlyExcluded ? "Line re-included for quotation" : "Line excluded from quotation");
      void jobQuery.refetch();
      void linesQuery.refetch();
    } catch (err) {
      onToast(describeApiError(err, "Could not update line selection"));
    } finally {
      setTogglingLineId(null);
    }
  };

  const handleRetry = async () => {
    setRetrying(true);
    try {
      const onlyFailed = Boolean(job && job.failedCount > 0);
      const res = await retryRfqJob(workspaceId, rfqJobId, { includeUnmatched: !onlyFailed });
      onToast(
        res.retriedLines > 0
          ? `Re-queued ${res.retriedLines} ${onlyFailed ? "failed " : ""}line(s)`
          : "No failed lines to retry",
      );
      void jobQuery.refetch();
      void linesQuery.refetch();
    } catch (err) {
      onToast(describeApiError(err, "Could not retry RFQ lines"));
    } finally {
      setRetrying(false);
    }
  };

  const totalPages = lines ? Math.max(1, Math.ceil(lines.total / lines.pageSize)) : 1;
  const rangeStart = lines && lines.total > 0 ? (page - 1) * lines.pageSize + 1 : 0;
  const rangeEnd = lines ? Math.min(lines.total, page * lines.pageSize) : 0;

  return (
    <div
      style={{
        marginTop: "10px",
        borderRadius: "14px",
        border: "1px solid var(--border-default, #e2e8f0)",
        background: "var(--surface-card, #fff)",
        padding: "14px",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        fontSize: "0.8rem",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <FileSpreadsheet size={16} color="var(--selected-violet-accent)" aria-hidden="true" />
          <strong>RFQ Batch Ledger</strong>
          {job ? (
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: 700,
                padding: "2px 8px",
                borderRadius: "999px",
                background:
                  job.status === "completed"
                    ? "var(--quote-approved-bg)"
                    : job.status === "failed"
                      ? "var(--quote-conflict-bg)"
                      : "var(--selected-violet-bg)",
                color:
                  job.status === "completed"
                    ? "var(--quote-approved-fg)"
                    : job.status === "failed"
                      ? "var(--quote-conflict-fg)"
                      : "var(--selected-violet-fg)",
              }}
            >
              {job.status} · {job.processedLines}/{job.totalLines} lines
            </span>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          {job && job.totalLines > 0 ? (
            <button
              type="button"
              onClick={() => void handleCreateReview()}
              disabled={creatingReview}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "4px 10px",
                borderRadius: "8px",
                border: "1px solid var(--selected-violet-border)",
                background: "var(--selected-violet-bg)",
                color: "var(--selected-violet-fg)",
                fontSize: "0.74rem",
                fontWeight: 600,
                cursor: creatingReview ? "wait" : "pointer",
              }}
            >
              <ClipboardCheck size={12} aria-hidden="true" />
              <span>{creatingReview ? "Opening Review…" : "Quote all included lines"}</span>
            </button>
          ) : null}
          {job && (job.failedCount > 0 || job.unmatchedCount > 0) ? (
            <button
              type="button"
              onClick={handleRetry}
              disabled={retrying}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "4px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-default, #cbd5e1)",
                background: "transparent",
                fontSize: "0.74rem",
                cursor: "pointer",
              }}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>
                {retrying
                  ? "Retrying…"
                  : job.failedCount > 0
                    ? `Retry Failed (${job.failedCount})`
                    : "Retry Unmatched"}
              </span>
            </button>
          ) : null}
          <a
            href={getRfqExportUrl(workspaceId, rfqJobId, audience)}
            download
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              padding: "4px 10px",
              borderRadius: "8px",
              background: "#4f46e5",
              color: "#fff",
              textDecoration: "none",
              fontSize: "0.74rem",
              fontWeight: 600,
            }}
          >
            <Download size={12} aria-hidden="true" />
            <span>Export CSV</span>
          </a>
        </div>
      </div>

      {job ? (
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", fontSize: "0.74rem", color: "var(--text-secondary)" }}>
          <span>Verified: <strong>{job.verifiedCount}</strong></span>
          <span>Clarification: <strong>{job.clarificationCount}</strong></span>
          <span>Unmatched: <strong>{job.unmatchedCount}</strong></span>
          {job.failedCount > 0 ? <span style={{ color: "var(--quote-conflict-fg)" }}>Failed: <strong>{job.failedCount}</strong></span> : null}
        </div>
      ) : null}

      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setStatusFilter(tab.id);
              setPage(1);
            }}
            style={{
              padding: "3px 9px",
              borderRadius: "999px",
              fontSize: "0.72rem",
              fontWeight: 600,
              cursor: "pointer",
              border: "1px solid var(--border-default)",
              background: statusFilter === tab.id ? "var(--accent-solid-bg)" : "transparent",
              color: statusFilter === tab.id ? "var(--accent-solid-fg)" : "var(--text-secondary)",
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.76rem" }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border-subtle, #e2e8f0)", color: "var(--text-tertiary)" }}>
              <th style={{ padding: "6px 4px", width: "32px" }}>Inc</th>
              <th style={{ padding: "6px 4px" }}>#</th>
              <th style={{ padding: "6px 4px" }}>Requested</th>
              <th style={{ padding: "6px 4px" }}>Qty</th>
              <th style={{ padding: "6px 4px" }}>Matched</th>
              <th style={{ padding: "6px 4px" }}>Price</th>
              <th style={{ padding: "6px 4px" }}>Status / Verdict</th>
            </tr>
          </thead>
          <tbody>
            {(lines?.items ?? []).map((item) => {
              const price = item.commercialSummary?.unitPrice;
              const cur = item.commercialSummary?.currency;
              const isExcluded = Boolean(item.commercialSummary?.excluded);
              const evId = item.evidenceRefs?.[0]?.evidenceId ?? null;
              return (
                <tr
                  key={item.lineId}
                  style={{
                    borderBottom: "1px solid var(--border-subtle, #f1f5f9)",
                    opacity: isExcluded ? 0.55 : 1,
                  }}
                >
                  <td style={{ padding: "6px 4px" }}>
                    <input
                      type="checkbox"
                      checked={!isExcluded}
                      disabled={togglingLineId === item.lineId}
                      aria-label={`${isExcluded ? "Include" : "Exclude"} line ${item.lineOrdinal}`}
                      onChange={() => void handleToggleInclude(item.lineId, isExcluded)}
                    />
                  </td>
                  <td style={{ padding: "6px 4px", color: "var(--text-tertiary)" }}>{item.lineOrdinal}</td>
                  <td style={{ padding: "6px 4px" }}>
                    <div style={{ fontWeight: 600 }}>{item.extractedCode || item.extractedDescription.slice(0, 60)}</div>
                    <div style={{ fontSize: "0.7rem", color: "var(--text-tertiary)" }}>{item.lineKey}</div>
                  </td>
                  <td style={{ padding: "6px 4px" }}>{item.quantity ?? "—"}</td>
                  <td style={{ padding: "6px 4px" }}>
                    {item.candidateCode ? (
                      <span>
                        <strong>{item.candidateCode}</strong>
                        {item.candidateTitle ? ` · ${item.candidateTitle.slice(0, 32)}` : ""}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td style={{ padding: "6px 4px" }}>
                    {price !== null && price !== undefined ? `${cur === "INR" ? "₹" : cur ? `${cur} ` : ""}${String(price)}` : "—"}
                  </td>
                  <td style={{ padding: "6px 4px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <span>{item.verdict.replace(/_/g, " ")}</span>
                      {evId ? (
                        <button
                          type="button"
                          onClick={() => onInspectEvidence(evId)}
                          style={{
                            border: "none",
                            background: "rgba(99,102,241,0.12)",
                            color: "#4f46e5",
                            borderRadius: "6px",
                            padding: "1px 6px",
                            fontSize: "0.68rem",
                            cursor: "pointer",
                          }}
                        >
                          Proof
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {lines && lines.total > lines.pageSize ? (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "0.74rem" }}>
          <span>
            Showing {rangeStart}–{rangeEnd} of {lines.total} lines · Page {page} of {totalPages}
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              style={{ display: "inline-flex", alignItems: "center", gap: "2px", padding: "3px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", cursor: page <= 1 ? "not-allowed" : "pointer" }}
            >
              <ChevronLeft size={13} /> Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              style={{ display: "inline-flex", alignItems: "center", gap: "2px", padding: "3px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", cursor: page >= totalPages ? "not-allowed" : "pointer" }}
            >
              Next <ChevronRight size={13} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
