"use client";

import * as React from "react";
import { AlertTriangle, Check, Edit3, PackageCheck, SkipForward, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Audience } from "@/lib/conversations/api";
import { recordStockDecision, type StockCheckCardView } from "@/lib/commercial/api";
import { commercialQueryKeys, useStockSnapshot } from "@/lib/commercial/hooks";
import { describeApiError } from "@/lib/api/errors";
import { useCan } from "./WorkspaceAccessContext";

interface StockDecisionCardProps {
  userId: string;
  workspaceId: string;
  entityId: string;
  location?: string;
  requestedQuantity?: string | null;
  audience: Audience;
  threadId?: string | null;
  rfqLineId?: string | null;
  onUpdated?: (card: StockCheckCardView) => void;
  onShortfallAction?: (option: string, card: StockCheckCardView) => void;
  onClose?: () => void;
  onToast: (msg: string) => void;
}

export function StockDecisionCard({
  userId,
  workspaceId,
  entityId,
  location = "default",
  requestedQuantity = null,
  audience,
  threadId = null,
  rfqLineId = null,
  onUpdated,
  onShortfallAction,
  onClose,
  onToast,
}: StockDecisionCardProps) {
  const canVerifyStock = useCan("stock.verify");
  const queryClient = useQueryClient();
  const snapQuery = useStockSnapshot(userId, workspaceId, entityId, {
    location,
    requestedQuantity,
    projection: audience,
  });
  const card = snapQuery.data;

  const [editing, setEditing] = React.useState(false);
  const [draftQty, setDraftQty] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [validationError, setValidationError] = React.useState<string | null>(null);
  const [skippedLocally, setSkippedLocally] = React.useState(false);

  const [syncedStockKey, setSyncedStockKey] = React.useState<string | null>(null);
  const stockSyncKey = card && !editing ? `${card.entityId}:${card.availableQuantity ?? ""}` : null;
  if (stockSyncKey && stockSyncKey !== syncedStockKey) {
    setSyncedStockKey(stockSyncKey);
    setDraftQty(card?.availableQuantity ?? "");
  }

  const handleContinue = async () => {
    if (!card) return;
    const trimmed = draftQty.trim();
    if (!trimmed) {
      setValidationError("Enter an available quantity (0 is allowed) or click Skip for now.");
      return;
    }
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      setValidationError("Quantity must be a valid non-negative number (0 or greater).");
      return;
    }
    setValidationError(null);
    setSubmitting(true);
    try {
      const res = await recordStockDecision(workspaceId, {
        entityId: card.entityId,
        action: "continue",
        quantity: trimmed,
        requestedQuantity: requestedQuantity ?? card.requestedQuantity,
        location: card.location,
        basis: card.basis,
        unit: card.unit,
        expectedRevision: card.revision,
        threadId,
        rfqLineId,
        notes: notes.trim() || null,
      });
      setEditing(false);
      setSkippedLocally(false);
      void queryClient.invalidateQueries({
        queryKey: commercialQueryKeys(userId, workspaceId).stock(entityId, location),
      });
      onUpdated?.(res.snapshot);
      onToast(
        `Saved stock verification: ${res.snapshot.availableQuantity ?? trimmed} ${res.snapshot.unit} for ${res.snapshot.itemCode}`
      );
    } catch (err) {
      const msg = describeApiError(err, "Could not save stock verification.");
      setValidationError(msg);
      onToast(msg);
      void snapQuery.refetch();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkip = async () => {
    if (!card) return;
    setValidationError(null);
    setSubmitting(true);
    try {
      const res = await recordStockDecision(workspaceId, {
        entityId: card.entityId,
        action: "skip",
        requestedQuantity: requestedQuantity ?? card.requestedQuantity,
        location: card.location,
        basis: card.basis,
        unit: card.unit,
        threadId,
        rfqLineId,
      });
      setEditing(false);
      setSkippedLocally(true);
      onUpdated?.(res.snapshot);
      onToast("Skipped stock check for now. Previous observation and timestamp preserved.");
    } catch (err) {
      const msg = describeApiError(err, "Could not defer stock check.");
      setValidationError(msg);
      onToast(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (snapQuery.isLoading) {
    return (
      <div
        style={{
          borderRadius: "12px",
          border: "1px solid var(--border-default, #e2e8f0)",
          padding: "12px",
          fontSize: "0.8rem",
          background: "var(--surface-card, #fff)",
        }}
      >
        Loading current stock verification…
      </div>
    );
  }

  if (!card) {
    return (
      <div
        style={{
          borderRadius: "12px",
          border: "1px solid rgba(239,68,68,0.3)",
          padding: "12px",
          fontSize: "0.8rem",
          color: "var(--quote-conflict-fg)",
        }}
      >
        Stock details are unavailable for this item in the current scope.
      </div>
    );
  }

  const lastTime = card.verifiedAt
    ? new Date(card.verifiedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
    : null;

  return (
    <div
      data-testid="stock-decision-card"
      style={{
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
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
            <PackageCheck size={15} color="var(--selected-violet-accent)" aria-hidden="true" />
            <span>
              {card.itemCode} · {card.location}
            </span>
          </div>
          <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)", marginTop: "2px" }}>
            {card.itemTitle}
            {card.requestedQuantity ? ` · Requested ${card.requestedQuantity} ${card.unit}` : ""}
            {card.availableQuantity !== null
              ? ` · Last reported available ${card.availableQuantity} ${card.unit}`
              : " · No stock reported yet"}
            {lastTime ? ` · ${lastTime}` : ""}
            {card.verifiedByName ? ` (${card.verifiedByName})` : ""}
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close stock check"
            style={{ background: "none", border: "none", cursor: "pointer", padding: "2px" }}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>

      {card.erpConflictFlagged ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            padding: "8px 10px",
            borderRadius: "8px",
            background: "var(--decision-amber-bg)",
            color: "var(--decision-amber-fg)",
            border: "1px solid var(--decision-amber-border)",
            fontSize: "0.75rem",
          }}
        >
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            ERP stock ({card.erpAuthoritativeQuantity ?? "unknown"} {card.unit}) differs from manual count (
            {card.availableQuantity} {card.unit}). Reconcile before committing.
          </span>
        </div>
      ) : null}

      {card.isStale ? (
        <div style={{ fontSize: "0.73rem", color: "var(--decision-amber-fg)" }}>
          Last verification is older than {card.freshnessHours}h — confirm or update before quoting.
        </div>
      ) : null}

      {skippedLocally ? (
        <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
          Deferred for now. Previous observation ({card.availableQuantity ?? "unreported"}) and timestamp were preserved.
        </div>
      ) : null}

      {canVerifyStock ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <label style={{ fontSize: "0.76rem", fontWeight: 600 }}>
            {card.entityKind === "service_offering"
              ? `How many ${card.unit} of capacity are available?`
              : `How many ${card.unit} are available to sell now?`}
          </label>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Available quantity"
              value={draftQty}
              disabled={!editing && card.availableQuantity !== null}
              onChange={(e) => setDraftQty(e.target.value)}
              placeholder="0"
              style={{
                width: "92px",
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-default)",
                background: "var(--surface-input)",
                color: "var(--text-primary)",
                fontFamily: "var(--font-mono)",
                fontWeight: 600,
              }}
            />
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleContinue()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "6px 12px",
                borderRadius: "8px",
                border: "none",
                background: "var(--accent-solid-bg)",
                color: "var(--accent-solid-fg)",
                fontWeight: 600,
                fontSize: "0.76rem",
                cursor: submitting ? "wait" : "pointer",
              }}
            >
              <Check size={13} aria-hidden="true" />
              <span>{submitting ? "Saving…" : "Continue — save verification"}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setEditing((prev) => !prev)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-default)",
                background: "var(--surface-tile)",
                color: "var(--text-primary)",
                fontSize: "0.76rem",
                cursor: "pointer",
              }}
            >
              <Edit3 size={13} aria-hidden="true" />
              <span>{editing ? "Lock" : "Edit"}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSkip()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-default)",
                background: "var(--surface-sheet-muted)",
                fontSize: "0.76rem",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <SkipForward size={13} aria-hidden="true" />
              <span>Skip for now</span>
            </button>
          </div>
          {editing ? (
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional note (e.g. warehouse rack check, excludes reserved orders)"
              style={{
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-default)",
                background: "var(--surface-input)",
                color: "var(--text-primary)",
                fontSize: "0.75rem",
              }}
            />
          ) : null}
          <div style={{ fontSize: "0.71rem", color: "var(--text-tertiary)" }}>
            Saving records an auditable stock verification only; it does not reserve inventory or create a quote.
          </div>
        </div>
      ) : (
        <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
          Your role does not permit recording stock verifications. Ask an authorized staff member to verify availability.
        </div>
      )}

      {validationError ? (
        <div style={{ fontSize: "0.75rem", color: "var(--quote-conflict-fg)", fontWeight: 500 }}>{validationError}</div>
      ) : null}

      {card.shortfallQuantity && card.shortfallOptions.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px", paddingTop: "6px", borderTop: "1px solid var(--border-subtle)" }}>
          <span style={{ fontSize: "0.74rem", fontWeight: 600, color: "var(--decision-amber-fg)" }}>
            Shortfall of {card.shortfallQuantity} {card.unit} — choose how to proceed:
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {card.shortfallOptions.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => onShortfallAction?.(opt, card)}
                style={{
                  padding: "4px 10px",
                  borderRadius: "999px",
                  border: "1px solid var(--border-default)",
                  background: "var(--surface-tile)",
                  color: "var(--text-primary)",
                  fontSize: "0.73rem",
                  cursor: "pointer",
                }}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
