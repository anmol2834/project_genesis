"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileCheck2,
  Loader2,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import type {
  Audience,
  LegacyRecoveryPreview,
  SettledActionReceiptView,
  WorkflowInteractionContract,
} from "@/lib/conversations/api";
import {
  commitWorkflowAction,
  getDraftPdfStatus,
  getQuoteDraftPdfUrl,
  retryDraftPdf,
  startQuoteFromSelection,
  type DraftPdfStatusView,
  type QuoteReviewDetail,
} from "@/lib/commercial/api";
import { describeApiError } from "@/lib/api/errors";
import { useCan } from "./WorkspaceAccessContext";
import { WorkspaceQuoteCard } from "./WorkspaceQuoteCard";

interface WorkflowActionPanelProps {
  userId: string;
  workspaceId: string;
  threadId: string;
  audience: Audience;
  readOnly?: boolean;
  workflow: WorkflowInteractionContract | null;
  settledReceipts: readonly SettledActionReceiptView[];
  legacyRecoveryPreview: LegacyRecoveryPreview | null;
  onWorkflowUpdated: (next: WorkflowInteractionContract | null, review?: QuoteReviewDetail) => void;
  onDismissLegacyRecovery: () => void;
  onInspectEvidence?: (evidenceId: string) => void;
  onToast: (msg: string) => void;
  /** Shows the chat-level step-transition loader and scrolls to where the next step appears */
  onPendingAction?: (status: { label: string; sublabel?: string } | null) => void;
}

/**
 * Backend-driven conditional interaction panel (Sections 3, 4 & 7).
 *
 * Mounts ONLY what `workflow.nextAction` explicitly asks for:
 *  - `select_items`      -> choose recent options & optional quantities -> startQuoteFromSelection
 *  - `enter_quantities`  -> fill missing quantities / resolve unit conflict -> Continue to review
 *  - `verify_stock`      -> preloaded bulk stock (0 extra GETs!) -> Save stock / Skip for now
 *  - `resolve_shortfall` -> shortfall choices (partial / other_location / alternative / lead_time / defer)
 *  - `review_quote`      -> inline editable WorkspaceQuoteCard with 20 templates, conditional logo & Verify & Generate Quote PDF
 *  - `download_draft_pdf`-> automatic in-chat DRAFT PDF status, Download PDF & Retry rendering
 */
export function WorkflowActionPanel({
  userId,
  workspaceId,
  threadId,
  audience,
  readOnly = false,
  workflow,
  settledReceipts,
  legacyRecoveryPreview,
  onWorkflowUpdated,
  onDismissLegacyRecovery,
  onInspectEvidence,
  onToast,
  onPendingAction,
}: WorkflowActionPanelProps) {
  const canVerifyStock = useCan("stock.verify");
  const action = workflow?.nextAction ?? null;

  const [busy, setBusy] = React.useState(false);
  const isMutatingLocked = busy || readOnly;
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Per-action local form state (reset whenever action.id changes using render-time key tracking)
  const [trackedActionId, setTrackedActionId] = React.useState<string | null>(null);
  const [selectedMap, setSelectedMap] = React.useState<Record<string, { selected: boolean; qty: string }>>({});
  const [qtyEdits, setQtyEdits] = React.useState<Record<string, { qty: string; unit: string; excluded: boolean }>>({});
  const [stockEdits, setStockEdits] = React.useState<Record<string, string>>({});
  const [shortfallChoiceMap, setShortfallChoiceMap] = React.useState<
    Record<string, { choice: "partial" | "alternative" | "other_location" | "lead_time" | "defer"; partialQty: string; location: string }>
  >({});
  const [clientNameInput, setClientNameInput] = React.useState("");
  const [clientPhoneInput, setClientPhoneInput] = React.useState("");
  const [pdfStatus, setPdfStatus] = React.useState<DraftPdfStatusView | null>(null);

  const currentActionKey = action ? `${action.id}:${workflow?.revision ?? 0}` : null;
  if (currentActionKey !== trackedActionId) {
    setTrackedActionId(currentActionKey);
    setErrorMsg(null);
    if (action) {
      if (action.kind === "select_items") {
        const items =
          (action.payload.items as Array<{
            entityId: string;
            defaultQuantity?: string | null;
            unit?: string | null;
          }>) ?? [];
        const distMode =
          action.payload.quantityDistribution === "each_selected" ? "each_selected" : "single_model";
        const defaultQty =
          typeof action.payload.requestedQuantity === "string" && action.payload.requestedQuantity.trim()
            ? action.payload.requestedQuantity.trim()
            : "";
        const init: Record<string, { selected: boolean; qty: string }> = {};
        for (const it of items) {
          const itemQty =
            typeof it.defaultQuantity === "string" && it.defaultQuantity.trim()
              ? it.defaultQuantity.trim()
              : distMode === "each_selected"
                ? defaultQty
                : "";
          init[it.entityId] = {
            selected: false,
            qty: distMode === "each_selected" || items.length === 1 ? itemQty : "",
          };
        }
        setSelectedMap(init);
      } else if (action.kind === "enter_quantities") {
        const lines = (action.payload.lines as Array<{ lineId: string; quotedQuantity?: string | null; unit?: string | null }>) ?? [];
        const init: Record<string, { qty: string; unit: string; excluded: boolean }> = {};
        for (const l of lines) init[l.lineId] = { qty: l.quotedQuantity ?? "", unit: l.unit ?? "", excluded: false };
        setQtyEdits(init);
      } else if (action.kind === "verify_stock") {
        const lines = (action.payload.lines as Array<{ entityId: string; availableQuantity?: string | null }>) ?? [];
        const init: Record<string, string> = {};
        for (const l of lines) {
          init[l.entityId] = l.availableQuantity !== null && l.availableQuantity !== undefined ? String(l.availableQuantity).replace(/\.0+$/, "") : "";
        }
        setStockEdits(init);
      } else if (action.kind === "resolve_shortfall") {
        const lines = (action.payload.lines as Array<{ lineId: string; quotedQuantity?: string | null }>) ?? [];
        const init: Record<string, { choice: "partial" | "alternative" | "other_location" | "lead_time" | "defer"; partialQty: string; location: string }> = {};
        for (const l of lines) init[l.lineId] = { choice: "partial", partialQty: l.quotedQuantity ?? "", location: "" };
        setShortfallChoiceMap(init);
      } else if (action.kind === "provide_quote_details") {
        setClientNameInput(String(action.payload.buyerName ?? ""));
        setClientPhoneInput(String(action.payload.buyerPhone ?? ""));
      } else if (action.kind === "download_draft_pdf") {
        const draftId = String(action.payload.draftId ?? "");
        if (draftId) {
          setPdfStatus({
            draftId,
            draftCode: String(action.payload.draftCode ?? "QUOTATION"),
            versionNumber: Number(action.payload.versionNumber ?? 1),
            templateId: String(action.payload.templateId ?? "01-executive-letter"),
            approvalStatus: String(action.payload.approvalStatus ?? "not_required"),
            pdfStatus: (action.payload.pdfStatus as DraftPdfStatusView["pdfStatus"]) ?? "queued",
            pageCount: (action.payload.pdfPageCount as number | null) ?? null,
            sizeBytes: (action.payload.pdfSizeBytes as number | null) ?? null,
            renderMs: null,
            error: (action.payload.pdfError as string | null) ?? null,
            attempts: 1,
            renderedAt: null,
            fileName: `${String(action.payload.draftCode ?? "quotation").toLowerCase()}.pdf`,
          });
        }
      }
    }
  }

  const panelRootRef = React.useRef<HTMLDivElement | null>(null);
  const prevActionIdRef = React.useRef<string | null>(action?.id ?? null);

  // Smoothly scroll the newly revealed workflow step into view when transitioning steps
  React.useEffect(() => {
    const nextId = action?.id ?? null;
    if (nextId && prevActionIdRef.current && nextId !== prevActionIdRef.current) {
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          panelRootRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }),
      );
    }
    prevActionIdRef.current = nextId;
  }, [action?.id]);

  // Poll active PDF render ONLY when queued/rendering, with automatic stop when ready/failed
  React.useEffect(() => {
    if (!pdfStatus || (pdfStatus.pdfStatus !== "queued" && pdfStatus.pdfStatus !== "rendering")) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void getDraftPdfStatus(workspaceId, pdfStatus.draftId, audience)
        .then((fresh) => {
          if (!cancelled) setPdfStatus(fresh);
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [audience, pdfStatus, workspaceId]);

  const handleSkip = async () => {
    if (!workflow || !action || busy) return;
    setBusy(true);
    setErrorMsg(null);
    onPendingAction?.({ label: "Moving to the next step…", sublabel: "Keeping existing records unchanged" });
    try {
      const res = await commitWorkflowAction(workspaceId, threadId, action.id, {
        expectedRevision: workflow.revision,
        audience,
        decision: "skip",
      });
      onWorkflowUpdated(res.workflow);
      onToast(res.receipt?.summary || "Step skipped — previous records preserved.");
    } catch (err) {
      const msg = describeApiError(err, "Could not skip this step.");
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setBusy(false);
      onPendingAction?.(null);
    }
  };

  const handleRestoreLegacy = async () => {
    if (!legacyRecoveryPreview || busy) return;
    setBusy(true);
    setErrorMsg(null);
    onPendingAction?.({ label: "Restoring earlier selection…", sublabel: "Rebuilding all items into quotation review" });
    try {
      const res = await commitWorkflowAction(workspaceId, threadId, legacyRecoveryPreview.turnId, {
        expectedRevision: 1,
        audience,
        decision: "restore_legacy_selection",
        legacyTurnId: legacyRecoveryPreview.turnId,
      });
      onDismissLegacyRecovery();
      onWorkflowUpdated(res.workflow, res.review);
      onToast(res.receipt?.summary || "Restored all historical lines into quote review.");
    } catch (err) {
      const msg = describeApiError(err, "Could not restore legacy selection.");
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setBusy(false);
      onPendingAction?.(null);
    }
  };

  if (!action && settledReceipts.length === 0 && !legacyRecoveryPreview) return null;

  return (
    <div ref={panelRootRef} className="mt-3 flex w-full min-w-0 max-w-full flex-col gap-2.5" data-testid="workflow-action-panel">
      {readOnly ? (
        <div
          data-testid="workflow-readonly-banner"
          className="flex items-center gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-[11.5px] font-medium text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/35 dark:text-indigo-200"
        >
          <span>
            Read-only audit view — you can inspect this teammate&apos;s workflow and download existing PDFs, but only the thread creator can submit steps or modify this quote.
          </span>
        </div>
      ) : null}
      {/* Compact Read-Only Receipts for Settled Steps (never reopens old forms!) */}
      {settledReceipts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {settledReceipts.slice(0, 4).map((rec) => (
            <span
              key={rec.actionId}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-2.5 py-1 text-[10.5px] text-[var(--text-secondary)]"
            >
              <CheckCircle2 size={11} className="text-emerald-600" aria-hidden="true" />
              <span>{rec.summary}</span>
            </span>
          ))}
        </div>
      ) : null}

      {/* Read-Only Legacy Six-Line Recovery Preview (explicit opt-in only) */}
      {legacyRecoveryPreview && !action ? (
        <div
          data-testid="legacy-recovery-preview"
          className="rounded-2xl border border-amber-300/70 bg-amber-50/70 p-3.5 text-xs dark:border-amber-700/60 dark:bg-amber-950/30"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-semibold text-amber-900 dark:text-amber-200">
                Earlier {legacyRecoveryPreview.parsedLines.length}-line selection detected in this thread
              </div>
              <p className="mt-1 text-[11px] text-amber-800/90 dark:text-amber-300/90">
                {legacyRecoveryPreview.laterSelectionNote ||
                  "Restore all lines cleanly into an editable quotation review without re-running search:"}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {legacyRecoveryPreview.parsedLines.map((pl, idx) => (
                  <span
                    key={`${pl.sku}-${idx}`}
                    className="rounded-md border border-amber-300/60 bg-white/80 px-2 py-0.5 font-mono text-[10.5px] text-slate-800 dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)] dark:text-[var(--text-primary)]"
                  >
                    {pl.sku} · Qty {pl.quantity ?? "?"}
                    {pl.unit ? ` ${pl.unit}` : ""}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isMutatingLocked}
              onClick={() => void handleRestoreLegacy()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
              <span>Restore {legacyRecoveryPreview.parsedLines.length} lines to quote review</span>
            </button>
            <button
              type="button"
              onClick={onDismissLegacyRecovery}
              className="rounded-xl border border-amber-300/80 px-3 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-200"
            >
              Keep as read-only
            </button>
          </div>
        </div>
      ) : null}

      {/* 1) SELECT ITEMS FOR QUOTE */}
      {action?.kind === "select_items" ? (
        <section
          data-testid="workflow-select-items"
          className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Select items &amp; quantities for your quote
            </span>
            <div className="flex items-center gap-2">
              {((action.payload.items as Array<{ entityId: string }>) ?? []).length > 1 ? (
                <button
                  type="button"
                  disabled={isMutatingLocked}
                  onClick={() => {
                    const items =
                      (action.payload.items as Array<{
                        entityId: string;
                        defaultQuantity?: string | null;
                      }>) ?? [];
                    const distMode =
                      action.payload.quantityDistribution === "each_selected" ? "each_selected" : "single_model";
                    const reqQty =
                      typeof action.payload.requestedQuantity === "string" && action.payload.requestedQuantity.trim()
                        ? action.payload.requestedQuantity.trim()
                        : "";
                    const allChecked = items.every((i) => selectedMap[i.entityId]?.selected);
                    setSelectedMap((prev) => {
                      const next = { ...prev };
                      for (const it of items) {
                        const prevRow = next[it.entityId] ?? { selected: false, qty: "" };
                        const fallbackQty =
                          distMode === "each_selected" || items.length === 1
                            ? (it.defaultQuantity ?? reqQty) || "1"
                            : "1";
                        next[it.entityId] = allChecked
                          ? { selected: false, qty: prevRow.qty }
                          : { selected: true, qty: prevRow.qty || fallbackQty };
                      }
                      return next;
                    });
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-indigo-400 hover:text-[var(--text-primary)]"
                >
                  {((action.payload.items as Array<{ entityId: string }>) ?? []).every(
                    (i) => selectedMap[i.entityId]?.selected,
                  )
                    ? "Deselect all"
                    : "Select all"}
                </button>
              ) : null}
              {action.canSkip ? (
                <button
                  type="button"
                  disabled={isMutatingLocked}
                  onClick={() => void handleSkip()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <SkipForward size={12} />
                  <span>Skip for now</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {((action.payload.items as Array<{ entityId: string; code: string; title: string; priceAmount?: string | null; currency?: string | null; defaultQuantity?: string | null; unit?: string | null }>) ?? []).map(
              (item) => {
                const st = selectedMap[item.entityId] ?? { selected: false, qty: "" };
                const reqQty =
                  typeof action.payload.requestedQuantity === "string" && action.payload.requestedQuantity.trim()
                    ? action.payload.requestedQuantity.trim()
                    : "";
                const distMode =
                  action.payload.quantityDistribution === "each_selected" ? "each_selected" : "single_model";
                const toggleRow = () =>
                  setSelectedMap((prev) => {
                    const nextSelected = !st.selected;
                    let defaultForRow = st.qty;
                    if (nextSelected && !defaultForRow) {
                      const selectedCount = Object.values(prev).filter((v) => v.selected).length;
                      if (distMode === "each_selected" || selectedCount === 0) {
                        defaultForRow = item.defaultQuantity?.trim() || reqQty || "1";
                      } else {
                        defaultForRow = "1";
                      }
                    }
                    return {
                      ...prev,
                      [item.entityId]: { selected: nextSelected, qty: defaultForRow },
                    };
                  });
                return (
                  <div
                    key={item.entityId}
                    onClick={toggleRow}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                      st.selected ? "bg-indigo-500/[0.06]" : "hover:bg-[var(--surface-card-subtle)]"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleRow();
                        }}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          st.selected
                            ? "border-indigo-500 bg-indigo-600 text-white"
                            : "border-[var(--border-strong)] bg-[var(--surface-input)] text-transparent"
                        }`}
                      >
                        <Check size={10} strokeWidth={3} />
                      </button>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[var(--text-primary)]">{item.title}</div>
                        <div className="font-mono text-[10px] text-[var(--text-tertiary)]">
                          {item.code}
                          {item.priceAmount ? ` · ${item.currency === "INR" ? "₹" : `${item.currency ?? ""} `}${item.priceAmount}` : ""}
                        </div>
                      </div>
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="Qty"
                      value={st.qty}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const v = e.target.value;
                        setSelectedMap((prev) => ({
                          ...prev,
                          [item.entityId]: { selected: v.trim() !== "" && Number(v) > 0, qty: v },
                        }));
                      }}
                      className="h-8 w-20 rounded-lg border border-[var(--border-default)] bg-[var(--surface-input)] px-2 text-center font-mono text-xs text-[var(--text-primary)]"
                    />
                  </div>
                );
              },
            )}
          </div>
          {errorMsg ? <div className="px-3.5 py-2 text-xs text-red-600">{errorMsg}</div> : null}
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <button
              type="button"
              disabled={isMutatingLocked || !Object.values(selectedMap).some((s) => s.selected)}
              onClick={async () => {
                const rawItems =
                  (action.payload.items as Array<{ entityId: string; code: string; title: string; unit?: string | null }>) ??
                  [];
                const requestedUnit =
                  typeof action.payload.requestedUnit === "string" && action.payload.requestedUnit.trim()
                    ? action.payload.requestedUnit.trim()
                    : null;
                const picked = rawItems
                  .filter((i) => selectedMap[i.entityId]?.selected)
                  .map((i) => ({
                    entityId: i.entityId,
                    code: i.code,
                    title: i.title,
                    quantity: selectedMap[i.entityId]?.qty.trim() || null,
                    unit: i.unit ?? requestedUnit ?? null,
                  }));
                if (picked.length === 0) return;
                setBusy(true);
                setErrorMsg(null);
                onPendingAction?.({ label: "Setting up your quotation…", sublabel: "Validating prices & stock availability" });
                try {
                  const res = await startQuoteFromSelection(workspaceId, threadId, {
                    audience,
                    actionId: action.id,
                    expectedRevision: workflow?.revision,
                    items: picked,
                  });
                  onWorkflowUpdated(res.workflow, res.review);
                } catch (err) {
                  const msg = describeApiError(err, "Could not start quotation review.");
                  setErrorMsg(msg);
                  onToast(msg);
                } finally {
                  setBusy(false);
                  onPendingAction?.(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--text-primary,#111827)] px-3.5 py-1.5 text-xs font-semibold text-[var(--surface-card,#ffffff)] disabled:opacity-40"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : null}
              <span>Continue to review</span>
              <ArrowRight size={12} />
            </button>
          </div>
        </section>
      ) : null}

      {/* 2) ENTER QUANTITIES / RESOLVE UNIT CONFLICTS */}
      {action?.kind === "enter_quantities" && workflow ? (
        <section
          data-testid="workflow-enter-quantities"
          className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
        >
          <div className="border-b border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">Enter requested quantities</div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              Specify the customer order quantity (and unit where flagged) for the selected lines below.
            </div>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {((action.payload.lines as Array<{ lineId: string; itemCode?: string; itemTitle: string; unit?: string | null; unitConflictReason?: string | null }>) ?? []).map(
              (line) => {
                const ed = qtyEdits[line.lineId] ?? { qty: "", unit: line.unit ?? "", excluded: false };
                return (
                  <div key={line.lineId} className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-[var(--text-primary)]">{line.itemTitle}</div>
                      {line.itemCode ? <div className="font-mono text-[10px] text-[var(--text-tertiary)]">{line.itemCode}</div> : null}
                      {line.unitConflictReason ? (
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <AlertTriangle size={11} />
                          <span>{line.unitConflictReason}</span>
                        </div>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Quantity for ${line.itemCode || line.itemTitle}`}
                        placeholder="Qty"
                        value={ed.qty}
                        onChange={(e) =>
                          setQtyEdits((prev) => ({
                            ...prev,
                            [line.lineId]: { ...ed, qty: e.target.value },
                          }))
                        }
                        className="h-8 w-20 rounded-lg border border-[var(--border-default)] bg-[var(--surface-input)] px-2 text-center font-mono text-xs text-[var(--text-primary)]"
                      />
                      {line.unitConflictReason ? (
                        <input
                          type="text"
                          aria-label={`Billing unit for ${line.itemCode || line.itemTitle}`}
                          placeholder="Unit (e.g. RFT)"
                          value={ed.unit}
                          onChange={(e) =>
                            setQtyEdits((prev) => ({
                              ...prev,
                              [line.lineId]: { ...ed, unit: e.target.value },
                            }))
                          }
                          className="h-8 w-24 rounded-lg border border-amber-400 bg-[var(--surface-card)] px-2 text-xs"
                        />
                      ) : null}
                    </div>
                  </div>
                );
              },
            )}
          </div>
          {errorMsg ? <div className="px-3.5 py-2 text-xs text-red-600">{errorMsg}</div> : null}
          <div className="flex justify-end border-t border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <button
              type="button"
              disabled={isMutatingLocked || !Object.values(qtyEdits).some((e) => /^\d+(\.\d+)?$/.test(e.qty.trim()) && Number(e.qty) > 0)}
              onClick={async () => {
                const payload = Object.entries(qtyEdits)
                  .filter(([, v]) => v.qty.trim() !== "")
                  .map(([lineId, v]) => ({
                    lineId,
                    quotedQuantity: v.qty.trim(),
                    unit: v.unit.trim() || null,
                    excluded: v.excluded,
                  }));
                if (payload.length === 0) return;
                setBusy(true);
                setErrorMsg(null);
                onPendingAction?.({ label: "Saving quantities & checking stock…", sublabel: "Calculating line totals from verified prices" });
                try {
                  const res = await commitWorkflowAction(workspaceId, threadId, action.id, {
                    expectedRevision: workflow.revision,
                    audience,
                    decision: "submit_quantities",
                    lineQuantities: payload,
                  });
                  onWorkflowUpdated(res.workflow);
                  onToast(res.receipt?.summary || "Quantities saved.");
                } catch (err) {
                  const msg = describeApiError(err, "Could not save quantities.");
                  setErrorMsg(msg);
                  onToast(msg);
                } finally {
                  setBusy(false);
                  onPendingAction?.(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--text-primary,#111827)] px-3.5 py-1.5 text-xs font-semibold text-[var(--surface-card,#ffffff)] disabled:opacity-40"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : null}
              <span>Continue to review</span>
              <ArrowRight size={12} />
            </button>
          </div>
        </section>
      ) : null}

      {/* 3) VERIFY STOCK (ONLY for selected quote lines needing verification — 0 extra GETs!) */}
      {action?.kind === "verify_stock" && workflow ? (
        <section
          data-testid="workflow-verify-stock"
          className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <PackageCheck size={14} className="text-indigo-600" />
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Verify sellable stock for selected quote lines
              </span>
            </div>
            <button
              type="button"
              disabled={isMutatingLocked}
              onClick={() => void handleSkip()}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <SkipForward size={12} />
              <span>Skip for now</span>
            </button>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {((action.payload.lines as Array<{
              entityId: string;
              itemCode?: string;
              itemTitle: string;
              quotedQuantity?: string;
              unit?: string;
              location?: string;
              stockStatus: string;
              availableQuantity?: string | null;
              stockRevision?: number;
              basis?: "available_to_sell" | "physical_on_hand" | "service_capacity";
            }>) ?? []).map((line) => (
              <div key={line.entityId} className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[var(--text-primary)]">{line.itemTitle}</div>
                  <div className="text-[10.5px] text-[var(--text-tertiary)]">
                    <span className="font-mono">{line.itemCode}</span> · Requested: {line.quotedQuantity ?? "—"} {line.unit ?? "units"} · Status:{" "}
                    <strong>{line.stockStatus.replace(/_/g, " ")}</strong>
                  </div>
                </div>
                {canVerifyStock ? (
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`Available stock for ${line.itemCode || line.itemTitle}`}
                    placeholder="Available qty"
                    value={stockEdits[line.entityId] ?? ""}
                    onChange={(e) => setStockEdits((prev) => ({ ...prev, [line.entityId]: e.target.value }))}
                    className="h-8 w-28 rounded-lg border border-[var(--border-default,#cbd5e1)] bg-[var(--surface-card)] px-2.5 font-mono text-xs"
                  />
                ) : (
                  <span className="rounded-full bg-[var(--surface-sheet-muted)] px-2.5 py-1 text-[10.5px] text-[var(--text-secondary)]">
                    Requires staff stock verification
                  </span>
                )}
              </div>
            ))}
          </div>
          {errorMsg ? <div className="px-3.5 py-2 text-xs text-red-600">{errorMsg}</div> : null}
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <button
              type="button"
              disabled={isMutatingLocked}
              onClick={() => void handleSkip()}
              className="rounded-xl border border-[var(--border-default,#cbd5e1)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
            >
              Skip for now
            </button>
            {canVerifyStock ? (
              <button
                type="button"
                disabled={isMutatingLocked || !Object.values(stockEdits).some((v) => /^\d+(\.\d+)?$/.test(v.trim()))}
                onClick={async () => {
                  const lines = (action.payload.lines as Array<{
                    entityId: string;
                    location?: string;
                    unit?: string;
                    basis?: "available_to_sell" | "physical_on_hand" | "service_capacity";
                    stockRevision?: number;
                  }>) ?? [];
                  const updates = lines
                    .filter((l) => /^\d+(\.\d+)?$/.test((stockEdits[l.entityId] ?? "").trim()))
                    .map((l) => ({
                      entityId: l.entityId,
                      quantity: stockEdits[l.entityId].trim(),
                      location: l.location ?? "default",
                      basis: l.basis ?? "available_to_sell",
                      unit: l.unit ?? "units",
                      expectedRevision: l.stockRevision,
                    }));
                  if (updates.length === 0) return;
                  setBusy(true);
                  setErrorMsg(null);
                  onPendingAction?.({ label: "Saving verified stock…", sublabel: "Preparing your quotation review" });
                  try {
                    const res = await commitWorkflowAction(workspaceId, threadId, action.id, {
                      expectedRevision: workflow.revision,
                      audience,
                      decision: "verify_stock",
                      stockUpdates: updates,
                    });
                    onWorkflowUpdated(res.workflow);
                    onToast(res.receipt?.summary || "Stock verified.");
                  } catch (err) {
                    const msg = describeApiError(err, "Could not save stock verification.");
                    setErrorMsg(msg);
                    onToast(msg);
                  } finally {
                    setBusy(false);
                    onPendingAction?.(null);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--text-primary,#111827)] px-3.5 py-1.5 text-xs font-semibold text-[var(--surface-card,#ffffff)] disabled:opacity-40"
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : null}
                <span>Save stock</span>
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 4) RESOLVE SHORTFALL ("3 requested, 1 available, 2 short") */}
      {action?.kind === "resolve_shortfall" && workflow ? (
        <section
          data-testid="workflow-resolve-shortfall"
          className="overflow-hidden rounded-2xl border border-amber-300/80 bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
        >
          <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50/70 px-3.5 py-2.5 dark:border-amber-900/50 dark:bg-amber-950/30">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
              <AlertTriangle size={14} />
              <span>Resolve stock shortfall before quoting</span>
            </div>
            <button
              type="button"
              disabled={isMutatingLocked}
              onClick={() => void handleSkip()}
              className="text-[11px] font-medium text-amber-800 hover:underline dark:text-amber-300"
            >
              Skip for now
            </button>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {((action.payload.lines as Array<{ lineId: string; itemCode?: string; itemTitle: string; quotedQuantity?: string; gapReason?: string | null }>) ?? []).map(
              (line) => {
                const cur = shortfallChoiceMap[line.lineId] ?? { choice: "partial" as const, partialQty: line.quotedQuantity ?? "", location: "" };
                return (
                  <div key={line.lineId} className="flex flex-col gap-2 px-3.5 py-3">
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {line.itemTitle} {line.itemCode ? <span className="font-mono text-[10px] text-[var(--text-tertiary)]">({line.itemCode})</span> : null}
                      </div>
                      <div className="text-[11px] text-amber-700 dark:text-amber-400">
                        {line.gapReason || `Requested quantity (${line.quotedQuantity ?? "—"}) exceeds verified available stock.`}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(["partial", "other_location", "alternative", "lead_time", "defer"] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() =>
                            setShortfallChoiceMap((prev) => ({
                              ...prev,
                              [line.lineId]: { ...cur, choice: opt },
                            }))
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                            cur.choice === opt
                              ? "border-indigo-600 bg-indigo-600 text-white"
                              : "border-[var(--border-default,#cbd5e1)] bg-[var(--surface-card)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {opt === "partial"
                            ? "Quote partial qty"
                            : opt === "other_location"
                              ? "Other warehouse"
                              : opt === "alternative"
                                ? "Explore alternative"
                                : opt === "lead_time"
                                  ? "Confirm lead time"
                                  : "Defer"}
                        </button>
                      ))}
                      {cur.choice === "partial" ? (
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="Partial qty"
                          value={cur.partialQty}
                          onChange={(e) =>
                            setShortfallChoiceMap((prev) => ({
                              ...prev,
                              [line.lineId]: { ...cur, partialQty: e.target.value },
                            }))
                          }
                          className="h-7 w-20 rounded-lg border border-[var(--border-default,#cbd5e1)] px-2 text-center font-mono text-xs"
                        />
                      ) : cur.choice === "other_location" ? (
                        <input
                          type="text"
                          placeholder="Warehouse / city name"
                          value={cur.location}
                          onChange={(e) =>
                            setShortfallChoiceMap((prev) => ({
                              ...prev,
                              [line.lineId]: { ...cur, location: e.target.value },
                            }))
                          }
                          className="h-7 w-40 rounded-lg border border-[var(--border-default,#cbd5e1)] px-2 text-xs"
                        />
                      ) : null}
                    </div>
                  </div>
                );
              },
            )}
          </div>
          {errorMsg ? <div className="px-3.5 py-2 text-xs text-red-600">{errorMsg}</div> : null}
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
            <button
              type="button"
              disabled={isMutatingLocked}
              onClick={async () => {
                const choices = Object.entries(shortfallChoiceMap).map(([lineId, v]) => ({
                  lineId,
                  choice: v.choice,
                  quotedQuantity: v.choice === "partial" && /^\d+(\.\d+)?$/.test(v.partialQty.trim()) ? v.partialQty.trim() : undefined,
                  location: v.choice === "other_location" && v.location.trim() ? v.location.trim() : undefined,
                }));
                setBusy(true);
                setErrorMsg(null);
                onPendingAction?.({ label: "Applying shortfall choices…", sublabel: "Updating quotation summary" });
                try {
                  const res = await commitWorkflowAction(workspaceId, threadId, action.id, {
                    expectedRevision: workflow.revision,
                    audience,
                    decision: "resolve_shortfall",
                    shortfallChoices: choices,
                  });
                  onWorkflowUpdated(res.workflow);
                  onToast(res.receipt?.summary || "Shortfall decisions applied.");
                } catch (err) {
                  const msg = describeApiError(err, "Could not apply shortfall decision.");
                  setErrorMsg(msg);
                  onToast(msg);
                } finally {
                  setBusy(false);
                  onPendingAction?.(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--text-primary,#111827)] px-3.5 py-1.5 text-xs font-semibold text-[var(--surface-card,#ffffff)] disabled:opacity-40"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : null}
              <span>Resolve shortfall</span>
              <ArrowRight size={12} />
            </button>
          </div>
        </section>
      ) : null}

      {/* 4b) MINIMAL CLIENT DETAILS (1-field phone OR 2-field client name + phone) */}
      {action?.kind === "provide_quote_details" && workflow ? (
        (() => {
          const missingFields = (action.payload.missingFields as string[] | undefined) ?? ["buyerName", "phone"];
          const needsName = missingFields.includes("buyerName");
          const needsPhone = missingFields.includes("phone");
          const lines =
            (action.payload.lines as Array<{
              lineId: string;
              itemCode?: string | null;
              itemTitle?: string | null;
              quotedQuantity?: string | null;
              unit?: string | null;
              lineSubtotal?: string | null;
              currency?: string | null;
            }>) ?? [];
          const advisories =
            (action.payload.stockAdvisories as Array<{ lineId: string; itemCode?: string | null; note: string }>) ?? [];
          const totals = action.payload.totals as
            | {
                currency?: string | null;
                subtotal?: string | null;
                freightMode?: string | null;
                freightAmount?: string | null;
                grandTotal?: string | null;
                taxConfirmed?: boolean;
              }
            | undefined;
          const canSubmitDetails =
            (!needsName || clientNameInput.trim().length >= 2) &&
            (!needsPhone || clientPhoneInput.replace(/\D/g, "").length >= 7);

          const submitDetails = async (e: React.FormEvent) => {
            e.preventDefault();
            if (!canSubmitDetails || isMutatingLocked) return;
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await commitWorkflowAction(workspaceId, threadId, action.id, {
                expectedRevision: workflow.revision,
                audience,
                decision: "update_quote_details",
                quoteDetails: {
                  ...(needsName ? { buyerName: clientNameInput.trim() } : {}),
                  ...(needsPhone ? { phone: clientPhoneInput.trim() } : {}),
                },
              });
              onWorkflowUpdated(res.workflow);
              onToast("Client details saved — ready to generate quotation PDF.");
            } catch (err) {
              const msg = describeApiError(err, "Could not save client details.");
              setErrorMsg(msg);
              onToast(msg);
            } finally {
              setBusy(false);
            }
          };

          return (
            <form
              onSubmit={(e) => void submitDetails(e)}
              data-testid="workflow-provide-quote-details"
              className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {needsName && needsPhone
                    ? "Client details for your quotation"
                    : needsPhone
                      ? "Client phone number"
                      : "Client name"}
                </div>
                {totals?.grandTotal ? (
                  <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)]">
                    {totals.currency === "INR" ? "₹" : `${totals.currency ?? ""} `}
                    {Number(totals.grandTotal).toLocaleString(totals.currency === "INR" ? "en-IN" : "en-US")}
                    {totals.taxConfirmed ? "" : " before tax"}
                  </span>
                ) : null}
              </div>

              {lines.length > 0 ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-3.5 py-2 text-[11px] text-[var(--text-secondary)]">
                  {lines.slice(0, 3).map((l) => (
                    <span key={l.lineId}>
                      <strong className="text-[var(--text-primary)]">{l.quotedQuantity ?? "—"}</strong> ×{" "}
                      <span className="font-mono">{l.itemCode || l.itemTitle}</span>
                    </span>
                  ))}
                  {lines.length > 3 ? <span>+{lines.length - 3} more</span> : null}
                  {totals?.freightMode === "chargeable" && totals.freightAmount ? (
                    <span>
                      · Shipping: {totals.currency === "INR" ? "₹" : `${totals.currency ?? ""} `}
                      {totals.freightAmount}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-end gap-2.5 px-3.5 py-3">
                {needsName ? (
                  <label className="flex min-w-[180px] flex-1 flex-col gap-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">Client name</span>
                    <input
                      type="text"
                      required
                      disabled={isMutatingLocked}
                      value={clientNameInput}
                      onChange={(e) => setClientNameInput(e.target.value)}
                      placeholder="e.g. Acme Corporation"
                      data-testid="inline-client-name-input"
                      className="h-9 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-input)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-indigo-500"
                    />
                  </label>
                ) : null}

                {needsPhone ? (
                  <label className="flex min-w-[180px] flex-1 flex-col gap-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">Client phone</span>
                    <input
                      type="tel"
                      required
                      disabled={isMutatingLocked}
                      value={clientPhoneInput}
                      onChange={(e) => setClientPhoneInput(e.target.value)}
                      placeholder="e.g. +91 98765 43210"
                      data-testid="inline-client-phone-input"
                      className="h-9 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-input)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-indigo-500"
                    />
                  </label>
                ) : null}

                <button
                  type="submit"
                  disabled={isMutatingLocked || !canSubmitDetails}
                  data-testid="inline-client-details-submit"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--text-primary,#111827)] px-4 text-xs font-semibold text-[var(--surface-card,#ffffff)] disabled:opacity-40"
                >
                  {busy ? <Loader2 size={12} className="animate-spin" /> : null}
                  <span>Continue</span>
                  <ArrowRight size={12} />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-2.5 text-[10.5px] text-[var(--text-tertiary)]">
                <span>You can also reply directly in chat.</span>
                {advisories.length > 0 ? <span>Availability subject to confirmation.</span> : null}
              </div>

              {errorMsg ? <div className="px-3.5 pb-2.5 text-xs text-red-600">{errorMsg}</div> : null}
            </form>
          );
        })()
      ) : null}

      {/* 5) INLINE COLLABORATIVE QUOTE REVIEW (Compact Summary + 1-Click Generate Draft PDF) */}
      {action?.kind === "review_quote" && workflow?.reviewId ? (
        <WorkspaceQuoteCard
          userId={userId}
          workspaceId={workspaceId}
          reviewId={workflow.reviewId}
          audience={audience}
          readOnly={readOnly}
          onInspectEvidence={onInspectEvidence}
          onDraftCreated={(draft) => {
            onWorkflowUpdated({
              workflowId: workflow.workflowId,
              reviewId: workflow.reviewId,
              draftId: draft.id,
              revision: workflow.revision,
              state: "draft_ready",
              actionState: "proposed",
              nextAction: {
                id: `draft_${draft.id}`,
                kind: "download_draft_pdf",
                reason: "draft_pdf_generated",
                lineIds: [],
                allowedChoices: ["download_pdf", "retry_pdf"],
                canSkip: false,
                dependencyVersion: `draft:${draft.id}`,
                payload: {
                  draftId: draft.id,
                  draftCode: draft.draftCode,
                  versionNumber: draft.versionNumber,
                  templateId: draft.templateId,
                  approvalStatus: draft.approvalStatus,
                  pdfStatus: draft.pdfStatus ?? "ready",
                  pdfPageCount: draft.pdfPageCount ?? null,
                  pdfSizeBytes: draft.pdfSizeBytes ?? null,
                  pdfError: draft.pdfError ?? null,
                },
              },
            });
          }}
          onToast={onToast}
        />
      ) : null}

      {/* 6) AUTOMATIC IN-CHAT DRAFT PDF READY / RENDERING / FAILED CARD */}
      {action?.kind === "download_draft_pdf" && pdfStatus ? (
        <section
          data-testid="workflow-draft-pdf-card"
          className="rounded-2xl border border-emerald-300/80 bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] dark:border-emerald-800/60"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                {pdfStatus.pdfStatus === "rendering" || pdfStatus.pdfStatus === "queued" ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <FileCheck2 size={18} />
                )}
              </span>
              <div>
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  {pdfStatus.approvalStatus === "pending_approval" ? "Quotation PDF (Pending Approval)" : "Quotation PDF"} ·{" "}
                  <span className="font-mono">{pdfStatus.draftCode}</span> (v{pdfStatus.versionNumber})
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Template: <span className="font-mono">{pdfStatus.templateId}</span> · Approval:{" "}
                  <strong>
                    {pdfStatus.approvalStatus === "not_required"
                      ? "Ready"
                      : pdfStatus.approvalStatus.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                  </strong>
                  {pdfStatus.pageCount ? ` · ${pdfStatus.pageCount} page${pdfStatus.pageCount === 1 ? "" : "s"}` : ""}
                </div>
                {pdfStatus.pdfStatus === "failed" ? (
                  <div className="mt-1 text-[11px] text-red-600">
                    Rendering failed (your confirmed quotation is safely saved): {pdfStatus.error || "Unknown error"}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pdfStatus.pdfStatus === "ready" ? (
                <a
                  href={getQuoteDraftPdfUrl(workspaceId, pdfStatus.draftId, audience)}
                  target="_blank"
                  rel="noopener noreferrer"
                  download={pdfStatus.fileName}
                  data-testid="in-chat-download-pdf-btn"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Download Quotation PDF</span>
                </a>
              ) : pdfStatus.pdfStatus === "failed" ? (
                <button
                  type="button"
                  disabled={isMutatingLocked}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const retried = await retryDraftPdf(workspaceId, pdfStatus.draftId, audience);
                      setPdfStatus(retried);
                      onToast(retried.pdfStatus === "ready" ? "PDF rendered successfully." : "PDF render retry failed.");
                    } catch (err) {
                      onToast(describeApiError(err, "Could not retry PDF rendering."));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
                  <span>Retry rendering</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
                  <Loader2 size={12} className="animate-spin" />
                  <span>Creating PDF…</span>
                </span>
              )}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
