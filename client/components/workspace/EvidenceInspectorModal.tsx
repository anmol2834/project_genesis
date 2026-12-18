"use client";

import * as React from "react";
import { FileText, ShieldCheck, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { type Audience, getAuthorizedEvidence } from "@/lib/conversations/api";
import { humanizeFieldKey } from "@/lib/knowledge/field-schema";
import { describeApiError } from "@/lib/api/errors";

interface EvidenceInspectorModalProps {
  workspaceId: string;
  evidenceId: string | null;
  audience: Audience;
  onClose: () => void;
}

export function EvidenceInspectorModal({
  workspaceId,
  evidenceId,
  audience,
  onClose,
}: EvidenceInspectorModalProps) {
  const query = useQuery({
    queryKey: ["workspace", workspaceId, "evidence", evidenceId, audience],
    queryFn: () => getAuthorizedEvidence(workspaceId, evidenceId!, audience),
    enabled: Boolean(workspaceId && evidenceId),
    retry: false,
  });

  if (!evidenceId) return null;

  const loading = query.isLoading;
  const error = query.error ? describeApiError(query.error, "Could not load evidence record.") : null;
  const detail = query.data ?? null;

  const locator = detail
    ? detail.sheet_name
      ? `Sheet "${detail.sheet_name}"${detail.cell_address ? ` · Cell ${detail.cell_address}` : detail.row_ordinal ? ` · Row ${detail.row_ordinal}` : ""}`
      : detail.page
        ? `Page ${detail.page}${detail.paragraph ? ` · Paragraph ${detail.paragraph}` : ""}`
        : detail.locator_type
    : "";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Supporting Evidence Inspector"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10050,
        background: "rgba(15, 23, 42, 0.45)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "520px",
          borderRadius: "16px",
          background: "var(--surface-card, #fff)",
          border: "1px solid var(--border-default, #e2e8f0)",
          boxShadow: "0 20px 50px rgba(0,0,0,0.18)",
          padding: "20px",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <ShieldCheck size={18} color="#6366f1" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: "0.96rem", fontWeight: 700 }}>Source Evidence Record</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evidence inspector"
            style={{
              background: "transparent",
              border: "none",
              cursor: "pointer",
              padding: "4px",
              color: "var(--text-secondary)",
            }}
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)", margin: "8px 0" }}>
            Verifying access and loading source record…
          </p>
        ) : error ? (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "10px",
              background: "rgba(239,68,68,0.08)",
              color: "#dc2626",
              fontSize: "0.82rem",
            }}
          >
            {error}
          </div>
        ) : detail ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "0.82rem" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
                <FileText size={14} aria-hidden="true" />
                {detail.source_name}
              </span>
              <span
                style={{
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: "999px",
                  background: "rgba(99, 102, 241, 0.12)",
                  color: "#4f46e5",
                }}
              >
                {detail.visibility.replace(/_/g, " ")}
              </span>
            </div>

            <div style={{ color: "var(--text-secondary)" }}>
              <strong>Location:</strong> {locator}
              {detail.field_key ? ` · Field: ${humanizeFieldKey(detail.field_key)}` : ""}
            </div>

            {detail.header_path?.length > 0 ? (
              <div style={{ color: "var(--text-secondary)" }}>
                <strong>Column path:</strong> {detail.header_path.join(" › ")}
              </div>
            ) : null}

            <div
              style={{
                borderRadius: "10px",
                padding: "10px 12px",
                background: "var(--surface-sheet-muted, #f8fafc)",
                border: "1px solid var(--border-subtle, #e2e8f0)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <div>
                <div style={{ fontSize: "0.7rem", textTransform: "uppercase", color: "var(--text-tertiary)", fontWeight: 700 }}>
                  Original Source Value
                </div>
                <div style={{ fontFamily: "monospace", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                  {detail.display_value ?? detail.raw_value ?? "—"}
                </div>
              </div>
              {detail.normalized_value && detail.normalized_value !== detail.display_value ? (
                <div>
                  <div style={{ fontSize: "0.7rem", textTransform: "uppercase", color: "var(--text-tertiary)", fontWeight: 700 }}>
                    Normalized Value
                  </div>
                  <div>{detail.normalized_value}</div>
                </div>
              ) : null}
            </div>

            <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
              Evidence ID: <code>{detail.id}</code> · Reviewed: {new Date(detail.reviewed_at).toLocaleString()}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
