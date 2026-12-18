"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  Lock,
  Quote,
  UserCheck,
  X,
} from "lucide-react";
import type { EvidenceReference } from "@/lib/knowledge/contracts";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { humanizeFieldKey } from "@/lib/knowledge/field-schema";
import { VisibilityBadge } from "./knowledge-ui";

function formatReviewedAt(value: string | null | undefined): string {
  if (!value) return "Just now";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(dt);
}

function EvidenceBody({
  evidence,
  jumpHref,
  onClose,
}: {
  evidence: EvidenceReference;
  jumpHref?: string | null;
  onClose?: () => void;
}) {
  const { permissions } = useKnowledgeContext();
  const isRedacted =
    evidence.visibility === "internal_only" && !permissions.canViewInternalOnly;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {evidence.locatorType === "cell"
                ? "Spreadsheet Cell"
                : evidence.locatorType === "passage"
                  ? "Document Passage"
                  : "Form Entry"}
            </span>
            <VisibilityBadge scope={evidence.visibility} />
          </div>
          <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            {evidence.sourceName}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {evidence.versionLabel}
            {evidence.sheetName ? ` · Sheet "${evidence.sheetName}"` : ""}
            {evidence.cellRef ? ` · Cell ${evidence.cellRef}` : ""}
            {evidence.pageNumber !== undefined
              ? ` · Page ${evidence.pageNumber}`
              : ""}
            {evidence.fieldKey ? ` · ${humanizeFieldKey(evidence.fieldKey)}` : ""}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close source inspector"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {isRedacted ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Internal-only source restricted</p>
            <p className="mt-0.5">
              Only workspace admins or owners can inspect internal-only entries.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1">
                <Quote className="h-3 w-3" />
                Source Value
              </span>
              <span>Type: {evidence.rawCellType}</span>
            </div>
            <p className="break-words font-mono text-xs text-slate-900 dark:text-slate-100">
              {evidence.rawValueDisplay}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)]">
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Saved Value
            </p>
            <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
              {evidence.normalizedValueDisplay ?? "Not specified"}
            </p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)]">
        <p className="font-semibold text-slate-800 dark:text-slate-200">
          Details
        </p>
        <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
          {evidence.decisionNote}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-200 pt-2 text-[11px] text-slate-500 dark:border-[var(--border-subtle)] dark:text-[var(--text-tertiary)]">
          <span className="inline-flex items-center gap-1">
            <UserCheck className="h-3.5 w-3.5" />
            {evidence.reviewedBy ?? "Added by member"}
          </span>
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {formatReviewedAt(evidence.reviewedAt)}
          </span>
        </div>
      </div>

      {jumpHref && (
        <Link
          href={jumpHref}
          className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)] dark:hover:bg-[var(--surface-tile-hover)]"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" />
          Open Import Review
          <ExternalLink className="h-3 w-3" />
        </Link>
      )}
    </div>
  );
}

export function KnowledgeEvidenceDrawer({
  evidence,
  emptyTitle = "Click any item to view its original details from your file.",
  jumpHref,
  onClose,
  mobileOpen,
  onCloseMobile,
}: {
  evidence: EvidenceReference | null;
  emptyTitle?: string;
  jumpHref?: string | null;
  onClose?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}) {
  React.useEffect(() => {
    if (!mobileOpen || !evidence) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseMobile?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [evidence, mobileOpen, onCloseMobile]);

  return (
    <>
      <aside
        aria-label="Source Inspector"
        className="hidden rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-xs lg:sticky lg:top-6 lg:block dark:border-[var(--border-default)] dark:bg-[var(--surface-card)]"
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-[var(--text-tertiary)]">
            Item Details
          </span>
        </div>
        {evidence ? (
          <EvidenceBody evidence={evidence} jumpHref={jumpHref} onClose={onClose} />
        ) : (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:text-[var(--text-secondary)]">
            {emptyTitle}
          </div>
        )}
      </aside>

      {mobileOpen && evidence && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Source Inspector"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-3 backdrop-blur-xs lg:hidden"
        >
          <div className="max-h-[85vh] w-full overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-[var(--border-default)] dark:bg-[var(--surface-card-elevated)]">
            <EvidenceBody
              evidence={evidence}
              jumpHref={jumpHref}
              onClose={onCloseMobile}
            />
          </div>
        </div>
      )}
    </>
  );
}
