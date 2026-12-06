"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  CheckCircle2,
  Edit3,
  FileCheck2,
  Plus,
  ShieldCheck,
} from "lucide-react";
import {
  formatInr,
  type QuoteLineItem,
} from "./workspace-data";
import styles from "./WorkspaceDashboard.module.scss";

interface WorkspaceQuoteCardProps {
  lines: readonly QuoteLineItem[];
  taxRate: number;
  taxLabel: string;
  citationMode: string;
  approvalRule: string;
  isApproved: boolean;
  onUpdateQty: (lineId: string, delta: number) => void;
  onExportPdf: () => void;
  onRouteApproval: () => void;
}

export function WorkspaceQuoteCard({
  lines,
  taxRate,
  taxLabel,
  citationMode,
  approvalRule,
  isApproved,
  onUpdateQty,
  onExportPdf,
  onRouteApproval,
}: WorkspaceQuoteCardProps) {
  const [editRatesOpen, setEditRatesOpen] = React.useState(false);
  const [proofExpanded, setProofExpanded] = React.useState(false);

  const subtotal = lines.reduce((sum, item) => {
    const netUnit = item.unitPriceInr * (1 - item.discountPct / 100);
    return sum + netUnit * item.qty;
  }, 0);
  const taxAmount = subtotal * taxRate;
  const grandTotal = subtotal + taxAmount;
  const requiresApprovalGate =
    !isApproved &&
    (approvalRule.includes("Always") ||
      (approvalRule.includes("Draft First") && grandTotal > 30000) ||
      approvalRule.includes("Manager"));

  return (
    <motion.div
      className={styles.quoteShowcaseOuter}
      initial={{ opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className={styles.quoteShowcaseCard}>
        <div className={styles.quoteCardTopStrip}>
          <div className={styles.quoteIdGroup}>
            <span className={styles.quoteIdBadge}>
              {isApproved ? "QT-2026-1042" : "DRF-2026-1042"}
            </span>
            <span
              className={
                isApproved
                  ? styles.statusPillApproved
                  : styles.statusPillPending
              }
            >
              {isApproved
                ? "Final Quote Ready"
                : requiresApprovalGate
                  ? "Draft · Needs Human Approval"
                  : "Draft Ready for Sign-off"}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setProofExpanded((prev) => !prev)}
            className={styles.sourceProofTrigger}
          >
            <FileCheck2 size={12} aria-hidden="true" />
            <span>{citationMode}</span>
          </button>
        </div>

        <AnimatePresence initial={false}>
          {proofExpanded ? (
            <motion.div
              key="proof-box"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className={styles.citationTagPill}
              style={{ borderRadius: "10px", padding: "8px 11px" }}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              <span>
                Locked against Q4_Approved_Rate_Card.xlsx (Rows 14–22) · Older Q2 quote ignored automatically.
              </span>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <div className={styles.quoteItemsTableWrap}>
          {lines.map((line) => {
            const lineTotal =
              line.qty * line.unitPriceInr * (1 - line.discountPct / 100);
            return (
              <div key={line.id} className={styles.quoteLineRow}>
                <div className={styles.quoteLineMain}>
                  <span className={styles.quoteLineName}>{line.name}</span>
                  <span className={styles.quoteLineSource}>
                    {line.sourceRef}
                    {line.discountPct > 0
                      ? ` · ${line.discountPct}% partner disc.`
                      : ""}
                  </span>
                </div>

                {editRatesOpen ? (
                  <div className={styles.quoteQtyStepper}>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(line.id, -1)}
                      className={styles.qtyStepBtn}
                      aria-label={`Decrease quantity for ${line.name}`}
                    >
                      -
                    </button>
                    <span className={styles.qtyValueMono}>{line.qty}</span>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(line.id, 1)}
                      className={styles.qtyStepBtn}
                      aria-label={`Increase quantity for ${line.name}`}
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <span className={styles.qtyValueMono}>×{line.qty}</span>
                )}

                <span className={styles.lineTotalValue}>
                  {formatInr(lineTotal)}
                </span>
              </div>
            );
          })}
        </div>

        <div className={styles.quoteSummaryFooter}>
          <span className={styles.taxNoteMeta}>
            Subtotal {formatInr(subtotal)} + {taxLabel} ({formatInr(taxAmount)})
          </span>

          <div className={styles.grandTotalBlock}>
            <span className={styles.grandTotalLabel}>Total</span>
            <span className={styles.grandTotalNumber}>
              {formatInr(grandTotal)}
            </span>
          </div>
        </div>
      </div>

      {/* Centered Overlapping Bottom Floating Dock Pill */}
      <div
        className={styles.floatingBottomDock}
        role="toolbar"
        aria-label="Draft and quotation actions"
      >
        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={onExportPdf}
          className={styles.dockActionBtn}
        >
          <Plus size={13} strokeWidth={2.3} aria-hidden="true" />
          <span>{isApproved ? "Export Final Quote" : "Preview Draft"}</span>
        </motion.button>

        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={() => setEditRatesOpen((prev) => !prev)}
          className={`${styles.dockActionBtn} ${
            editRatesOpen ? styles.dockActionBtnActive : ""
          }`}
        >
          <Edit3 size={13} aria-hidden="true" />
          <span>{editRatesOpen ? "Done Editing" : "Edit Draft"}</span>
        </motion.button>

        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={onRouteApproval}
          className={`${styles.dockActionBtn} ${
            isApproved ? styles.dockActionBtnActive : ""
          }`}
        >
          <CheckCircle2 size={13} aria-hidden="true" />
          <span>{isApproved ? "Approved" : "Approve Draft"}</span>
        </motion.button>
      </div>
    </motion.div>
  );
}
