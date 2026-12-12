"use client";

import * as React from "react";
import { Download, RefreshCw, ChevronLeft, ChevronRight, FileSpreadsheet } from "lucide-react";
import {
  type Audience,
  getRfqExportUrl,
  retryRfqJob,
} from "@/lib/conversations/api";
import { useRfqJob, useRfqLines } from "@/lib/conversations/hooks";
import { describeApiError } from "@/lib/api/errors";

interface RfqLedgerCardProps {
  userId: string;
  workspaceId: string;
  rfqJobId: string;
  audience: Audience;
  onInspectEvidence: (evidenceId: string) => void;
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
  onToast,
}: RfqLedgerCardProps) {
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [page, setPage] = React.useState(1);
  const [retrying, setRetrying] = React.useState(false);

  const jobQuery = useRfqJob(userId, workspaceId, rfqJobId, audience);
  const linesQuery = useRfqLines(userId, workspaceId, rfqJobId, audience, statusFilter, page);
  const job = jobQuery.data;
  const lines = linesQuery.data;

  const handleRetry = async () => {
    setRetrying(true);
    try {
      const res = await retryRfqJob(workspaceId, rfqJobId);
      onToast(res.retriedLines > 0 ? `Re-queued ${res.retriedLines} line(s)` : "No failed lines to retry");
      void jobQuery.refetch();
      void linesQuery.refetch();
    } catch (err) {
      onToast(describeApiError(err, "Could not retry RFQ lines"));
    } finally {
      setRetrying(false);
    }
  };

  const totalPages = lines ? Math.max(1, Math.ceil(lines.total / lines.pageSize)) : 1;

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
          <FileSpreadsheet size={16} color="#6366f1" aria-hidden="true" />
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
                    ? "rgba(16,185,129,0.12)"
                    : job.status === "failed"
                      ? "rgba(239,68,68,0.12)"
                      : "rgba(99,102,241,0.12)",
                color: job.status === "completed" ? "#059669" : job.status === "failed" ? "#dc2626" : "#4f46e5",
              }}
            >
              {job.status} · {job.processedLines}/{job.totalLines} lines
            </span>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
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
              <span>{retrying ? "Retrying…" : "Retry Unresolved"}</span>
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
          {job.failedCount > 0 ? <span style={{ color: "#dc2626" }}>Failed: <strong>{job.failedCount}</strong></span> : null}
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
              border: "1px solid var(--border-subtle, #e2e8f0)",
              background: statusFilter === tab.id ? "#4f46e5" : "transparent",
              color: statusFilter === tab.id ? "#fff" : "var(--text-secondary)",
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
              const evId = item.evidenceRefs?.[0]?.evidenceId ?? null;
              return (
                <tr key={item.lineId} style={{ borderBottom: "1px solid var(--border-subtle, #f1f5f9)" }}>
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
            Page {page} of {totalPages} ({lines.total} lines)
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
