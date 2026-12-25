"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Loader2,
  PackageCheck,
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
  type DraftPdfStatusView,
  type QuoteReviewDetail,
} from "@/lib/commercial/api";
import { describeApiError } from "@/lib/api/errors";
import { useCan } from "./WorkspaceAccessContext";
import { WorkspaceQuoteCard } from "./WorkspaceQuoteCard";
import { QuoteDraftPreviewCard } from "./QuoteDraftPreviewCard";
import { TurnArtifactCard } from "./TurnArtifactCard";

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
 * Backend-driven conditional interaction panel (conversational-only flow).
 *
 * Manual product pickers, quantity forms, and client-detail forms are retired.
 * Renders read-only guidance for historical steps, stock/shortfall decisions
 * when explicitly required, inline quote review summary, and draft PDF cards.
 */
export function WorkflowActionPanel({
  userId,
  workspaceId,
  threadId,
  audience,
  readOnly = false,
  workflow,
  onWorkflowUpdated,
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
  const [stockEdits, setStockEdits] = React.useState<Record<string, string>>({});
  const [shortfallChoiceMap, setShortfallChoiceMap] = React.useState<
    Record<string, { choice: "partial" | "alternative" | "other_location" | "lead_time" | "defer"; partialQty: string; location: string }>
  >({});
  const [pdfStatus, setPdfStatus] = React.useState<DraftPdfStatusView | null>(null);

  const currentActionKey = action ? `${action.id}:${workflow?.revision ?? 0}` : null;
  if (currentActionKey !== trackedActionId) {
    setTrackedActionId(currentActionKey);
    setErrorMsg(null);
    if (action) {
      if (action.kind === "verify_stock") {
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

  if (!action) return null;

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

      {/* Legacy manual pickers & quantity forms are retired: show read-only chat guidance only */}
      {action && (action.kind === "select_items" || action.kind === "enter_quantities" || action.kind === "provide_quote_details") ? (
        <div
          data-testid="workflow-retired-notice"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
        >
          This earlier step is now read-only. Reply directly in chat with your quantities or updates to prepare your quotation draft.
        </div>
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

      {/* 5) CLEAN DRAFT PREVIEW CARD (Open Preview/Editor Modal + 1-Click Confirm) or Blocking Review Card */}
      {action?.kind === "review_quote" && workflow?.reviewId ? (
        Number(action.payload.blockingCount ?? 0) === 0 ? (
          <QuoteDraftPreviewCard
            workspaceId={workspaceId}
            reviewId={workflow.reviewId}
            audience={audience}
            revision={Number(action.payload.revision ?? workflow.revision ?? 1)}
            buyerName={(action.payload.buyerName as string | null | undefined) ?? null}
            lineCount={
              typeof action.payload.lineCount === "number"
                ? action.payload.lineCount
                : action.lineIds.length
            }
            totalUnits={typeof action.payload.totalUnits === "number" ? action.payload.totalUnits : undefined}
            currency={(action.payload.currency as string | null | undefined) ?? undefined}
            totalDisplay={
              ((action.payload.totals as { grandTotal?: string | null; subtotal?: string | null } | undefined)
                ?.grandTotal ??
                (action.payload.totals as { subtotal?: string | null } | undefined)?.subtotal) ??
              null
            }
            readOnly={readOnly}
            onReviewUpdated={(saved) => {
              onWorkflowUpdated(
                {
                  ...workflow,
                  revision: saved.revision,
                  nextAction: {
                    ...action,
                    payload: {
                      ...action.payload,
                      revision: saved.revision,
                      buyerName: saved.buyerName,
                      totals: saved.totals,
                    },
                  },
                },
                saved,
              );
            }}
            onDraftCreated={(draft) => {
              onWorkflowUpdated({
                workflowId: workflow.workflowId,
                ownerTurnId: workflow.ownerTurnId,
                caseId: workflow.caseId,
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
        ) : (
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
                ownerTurnId: workflow.ownerTurnId,
                caseId: workflow.caseId,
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
        )
      ) : null}

      {/* 6) ISOLATED SINGLE-COLUMN DRAFT PDF FILE CARD (Direct attachment download, zero internal template slug) */}
      {action?.kind === "download_draft_pdf" && pdfStatus ? (
        <TurnArtifactCard
          workspaceId={workspaceId}
          audience={audience}
          readOnly={readOnly}
          onToast={onToast}
          artifact={{
            id: pdfStatus.draftId,
            ownerTurnId: workflow?.ownerTurnId ?? "",
            caseId: workflow?.caseId ?? null,
            reviewId: workflow?.reviewId ?? "",
            draftVersionId: pdfStatus.draftId,
            draftCode: pdfStatus.draftCode,
            versionNumber: pdfStatus.versionNumber,
            fileName: pdfStatus.fileName || `${pdfStatus.draftCode}.pdf`,
            approvalStatus: pdfStatus.approvalStatus,
            pdfStatus: pdfStatus.pdfStatus,
            pdfPageCount: pdfStatus.pageCount ?? null,
            pdfSizeBytes: pdfStatus.sizeBytes ?? null,
            pdfError: pdfStatus.error ?? null,
            createdAt: pdfStatus.renderedAt ?? "",
          }}
        />
      ) : null}
    </div>
  );
}
