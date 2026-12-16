"use client";

import * as React from "react";
import { motion } from "motion/react";
import { CheckCircle2, Download, Plus, RotateCcw, XCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Audience } from "@/lib/conversations/api";
import {
  decideQuoteApproval,
  formatCurrencyAmount,
  getQuoteDraftPdfUrl,
} from "@/lib/commercial/api";
import {
  commercialQueryKeys,
  useQuoteApprovals,
  useQuoteDrafts,
  useQuoteReviews,
} from "@/lib/commercial/hooks";
import { describeApiError } from "@/lib/api/errors";
import { useCan } from "./WorkspaceAccessContext";
import { WorkspaceQuoteCard } from "./WorkspaceQuoteCard";
import styles from "./WorkspaceDashboard.module.scss";

interface ProjectsCommercialPanelProps {
  userId: string;
  workspaceId: string;
  audience: Audience;
  selectedReviewId: string | null;
  onSelectReview: (reviewId: string | null) => void;
  onInspectEvidence: (evidenceId: string) => void;
  onBackToChat: () => void;
  onToast: (msg: string) => void;
}

export function ProjectsCommercialPanel({
  userId,
  workspaceId,
  audience,
  selectedReviewId,
  onSelectReview,
  onInspectEvidence,
  onBackToChat,
  onToast,
}: ProjectsCommercialPanelProps) {
  const canApprove = useCan("quotes.approve");
  const queryClient = useQueryClient();
  const reviewsQuery = useQuoteReviews(userId, workspaceId, audience);
  const draftsQuery = useQuoteDrafts(userId, workspaceId, audience);
  const approvalsQuery = useQuoteApprovals(userId, workspaceId);

  const [tab, setTab] = React.useState<"reviews" | "drafts" | "approvals">("reviews");
  const [decidingId, setDecidingId] = React.useState<string | null>(null);
  const [decisionNote, setDecisionNote] = React.useState<Record<string, string>>({});

  const reviews = reviewsQuery.data ?? [];
  const drafts = draftsQuery.data ?? [];
  const approvals = approvalsQuery.data ?? [];
  const pendingApprovalCount = approvals.filter((a) => a.status === "pending").length;

  const handleDecision = async (approvalId: string, decision: "approved" | "rejected" | "revision_requested") => {
    setDecidingId(approvalId);
    try {
      await decideQuoteApproval(workspaceId, approvalId, {
        decision,
        note: decisionNote[approvalId]?.trim() || undefined,
      });
      const keys = commercialQueryKeys(userId, workspaceId);
      void queryClient.invalidateQueries({ queryKey: keys.approvals() });
      void queryClient.invalidateQueries({ queryKey: keys.drafts(audience) });
      void queryClient.invalidateQueries({ queryKey: keys.reviews(audience) });
      onToast(`Recorded manager decision: ${decision.replace(/_/g, " ")}`);
    } catch (err) {
      onToast(describeApiError(err, "Could not record approval decision."));
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      aria-label="Collaborative Quote Reviews, Drafts and Approvals"
      style={{ display: "flex", flexDirection: "column", gap: "14px" }}
    >
      <div className={styles.subViewHeaderRow}>
        <div>
          <h2 className={styles.subViewTitle} style={{ fontSize: "1.05rem" }}>
            Quote Reviews, Draft Versions &amp; Manager Approvals
          </h2>
          <p className={styles.subViewMeta}>
            Every quotation draft requires explicit human verification of the current review snapshot. No draft is ever generated automatically.
          </p>
        </div>
        <button type="button" onClick={onBackToChat} className={styles.composerToolBtn}>
          <Plus size={14} aria-hidden="true" />
          <span>Back to Chat</span>
        </button>
      </div>

      {/* Sub-navigation tabs */}
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        {[
          { id: "reviews" as const, label: `Quote Reviews (${reviews.length})` },
          { id: "drafts" as const, label: `Committed Drafts (${drafts.length})` },
          { id: "approvals" as const, label: `Approval Queue (${pendingApprovalCount} pending)` },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={tab === item.id ? styles.sendActionBtn : styles.composerToolBtn}
          >
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* Selected Collaborative Review Worksheet */}
      {selectedReviewId ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: "0.84rem" }}>Active Collaborative Review</strong>
            <button
              type="button"
              onClick={() => onSelectReview(null)}
              className={styles.composerToolBtn}
            >
              <span>Close Worksheet</span>
            </button>
          </div>
          <WorkspaceQuoteCard
            userId={userId}
            workspaceId={workspaceId}
            reviewId={selectedReviewId}
            audience={audience}
            onInspectEvidence={onInspectEvidence}
            onToast={onToast}
          />
        </div>
      ) : null}

      {tab === "reviews" ? (
        reviews.length === 0 ? (
          <div className={styles.subViewCard} style={{ textAlign: "center" }}>
            <p className={styles.subViewTitle}>No quote reviews yet</p>
            <p className={styles.subViewMeta}>
              Upload an RFQ in chat and click &ldquo;Open Quote Review&rdquo; to inspect items, verify stock, and explicitly confirm a draft.
            </p>
          </div>
        ) : (
          <div className={styles.panelViewGrid}>
            {reviews.map((rev) => (
              <div key={rev.id} className={styles.subViewCard}>
                <div className={styles.subViewHeaderRow}>
                  <span className={styles.quoteIdBadge}>Review · r{rev.revision}</span>
                  <span
                    className={
                      rev.status === "DRAFT_CREATED"
                        ? styles.statusPillApproved
                        : styles.statusPillPending
                    }
                  >
                    {rev.status.replace(/_/g, " ")}
                  </span>
                </div>
                <span className={styles.subViewTitle}>
                  {rev.buyer_name || "Buyer not specified"}
                </span>
                <p className={styles.subViewMeta}>
                  {rev.line_count} line(s) · {rev.draft_count} draft version(s) · {rev.effective_audience} scope
                </p>
                <div className={styles.subViewHeaderRow}>
                  <strong style={{ fontSize: "0.92rem" }}>
                    {formatCurrencyAmount(
                      rev.totals_json?.grandTotal ?? rev.totals_json?.subtotal,
                      rev.currency ?? rev.totals_json?.currency
                    )}
                  </strong>
                  <button
                    type="button"
                    onClick={() => onSelectReview(rev.id)}
                    className={styles.sourceProofTrigger}
                  >
                    Open Review
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : tab === "drafts" ? (
        drafts.length === 0 ? (
          <div className={styles.subViewCard} style={{ textAlign: "center" }}>
            <p className={styles.subViewTitle}>No committed draft quotations yet</p>
            <p className={styles.subViewMeta}>
              Draft versions appear here only after an authorized user completes explicit verification and confirmation.
            </p>
          </div>
        ) : (
          <div className={styles.panelViewGrid}>
            {drafts.map((draft) => (
              <div key={draft.id} className={styles.subViewCard}>
                <div className={styles.subViewHeaderRow}>
                  <span className={styles.quoteIdBadge}>{draft.draft_code}</span>
                  <span
                    className={
                      draft.approval_status === "approved" || draft.approval_status === "not_required"
                        ? styles.statusPillApproved
                        : styles.statusPillPending
                    }
                  >
                    {draft.approval_status.replace(/_/g, " ")}
                  </span>
                </div>
                <span className={styles.subViewTitle}>
                  {draft.buyer_name || "Buyer not specified"} · v{draft.version_number}
                </span>
                <p className={styles.subViewMeta}>
                  Digest {draft.snapshot_digest.slice(0, 12)} · {new Date(draft.created_at).toLocaleString("en-IN")}
                </p>
                <div className={styles.subViewHeaderRow}>
                  <strong style={{ fontSize: "0.92rem" }}>
                    {formatCurrencyAmount(
                      draft.totals_json?.grandTotal ?? draft.totals_json?.subtotal,
                      draft.currency ?? draft.totals_json?.currency
                    )}
                  </strong>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      onClick={() => onSelectReview(draft.review_id)}
                      className={styles.sourceProofTrigger}
                    >
                      Inspect Review
                    </button>
                    <a
                      href={getQuoteDraftPdfUrl(workspaceId, draft.id, audience)}
                      download
                      className={styles.sourceProofTrigger}
                      style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "4px" }}
                    >
                      <Download size={12} aria-hidden="true" />
                      <span>DRAFT PDF</span>
                    </a>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : approvals.length === 0 ? (
        <div className={styles.subViewCard} style={{ textAlign: "center" }}>
          <p className={styles.subViewTitle}>No manager approval requests</p>
          <p className={styles.subViewMeta}>
            Configure workspace approval policy (always require approval or amount threshold) under Tax &amp; Commercial Policy.
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {approvals.map((ap) => {
            const isSelfRequest = ap.requested_by === userId;
            return (
              <div key={ap.id} className={styles.subViewCard} style={{ gap: "8px" }}>
                <div className={styles.subViewHeaderRow}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span className={styles.quoteIdBadge}>{ap.draft_code}</span>
                    <span
                      className={
                        ap.status === "approved"
                          ? styles.statusPillApproved
                          : styles.statusPillPending
                      }
                    >
                      {ap.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <strong>
                    {formatCurrencyAmount(
                      ap.totals_json?.grandTotal ?? ap.totals_json?.subtotal,
                      ap.currency ?? ap.totals_json?.currency
                    )}
                  </strong>
                </div>
                <div style={{ fontSize: "0.8rem", fontWeight: 600 }}>
                  {ap.buyer_name || "Unspecified Buyer"} · Requested by {ap.requester_name || ap.requester_email || "Staff"}
                </div>
                <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                  Policy trigger: {ap.policy_reason}
                </div>
                {ap.status === "pending" && canApprove ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", paddingTop: "6px", borderTop: "1px solid var(--border-subtle)" }}>
                    {isSelfRequest ? (
                      <span style={{ fontSize: "0.73rem", color: "#b45309" }}>
                        Separation of duties: if enabled in workspace policy, another authorized reviewer must approve drafts you created.
                      </span>
                    ) : null}
                    <input
                      type="text"
                      value={decisionNote[ap.id] ?? ""}
                      onChange={(e) =>
                        setDecisionNote((prev) => ({ ...prev, [ap.id]: e.target.value }))
                      }
                      placeholder="Optional reviewer note / reason"
                      style={{
                        padding: "6px 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        fontSize: "0.76rem",
                      }}
                    />
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        disabled={decidingId === ap.id}
                        onClick={() => void handleDecision(ap.id, "approved")}
                        className={styles.sendActionBtn}
                      >
                        <CheckCircle2 size={13} aria-hidden="true" />
                        <span>Approve Draft</span>
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === ap.id}
                        onClick={() => void handleDecision(ap.id, "revision_requested")}
                        className={styles.composerToolBtn}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Request Revision</span>
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === ap.id}
                        onClick={() => void handleDecision(ap.id, "rejected")}
                        className={styles.composerToolBtn}
                      >
                        <XCircle size={13} aria-hidden="true" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                ) : ap.decision_note ? (
                  <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                    Reviewer note ({ap.reviewer_name || ap.reviewer_email || "Reviewer"}): {ap.decision_note}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </motion.section>
  );
}
