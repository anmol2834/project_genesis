"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileCheck2,
  FileText,
  GitBranch,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { describeApiError } from "@/lib/api/errors";
import {
  addQuoteLinkedDocument,
  addQuoteNote,
  applyQuoteCommand,
  formatCurrencyAmount,
  getQuoteDraftPdfUrl,
  getQuoteReview,
  getQuoteReviewPreview,
  issueQuoteDraft,
  listQuoteLinkedDocuments,
  listQuoteNotes,
  patchQuoteReview,
  reviseQuoteReview,
  type PrepareConfirmationResponse,
  type QuoteCommandDiff,
  type QuoteLinkedDocumentView,
  type QuoteNoteView,
  type QuoteReviewDetail,
  type QuoteTypedCommandPayload,
} from "@/lib/commercial/api";
import {
  extractVisibleSnapshot,
  generateDraftPdfSafely,
  type SnapshotDriftItem,
} from "@/lib/commercial/generate-draft-pdf";
import type { Audience } from "@/lib/conversations/api";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import styles from "./QuoteWorkspaceView.module.css";

interface AssistantEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  diff?: QuoteCommandDiff | null;
}

type DocTab = "preview" | "edit" | "notes" | "documents";

/** Parses concise natural edit commands in the quote-scoped assistant into typed commands. */
function parseQuoteAssistantPrompt(
  prompt: string,
  review: QuoteReviewDetail,
): QuoteTypedCommandPayload | null {
  const norm = prompt.trim();
  // 1) "Increase first product quantity to 15" / "Set line 2 quantity to 10"
  const qtyMatch =
    /\b(?:increase|decrease|set|update|change|make)\s+(?:the\s+)?(?:(1st|first|2nd|second|3rd|third|4th|fourth|5th|fifth)|line\s+(\d+))\s+(?:product\s+|item\s+)?(?:quantity|qty)?\s*(?:to|as|=)\s*(\d+(?:\.\d+)?)\b/i.exec(
      norm,
    );
  if (qtyMatch) {
    const ordMap: Record<string, number> = {
      "1st": 1,
      first: 1,
      "2nd": 2,
      second: 2,
      "3rd": 3,
      third: 3,
      "4th": 4,
      fourth: 4,
      "5th": 5,
      fifth: 5,
    };
    const ordinal = qtyMatch[1] ? ordMap[qtyMatch[1].toLowerCase()] : Number(qtyMatch[2]);
    return { kind: "update_quantity", ordinal, quotedQuantity: qtyMatch[3] };
  }

  // 2) "Give 5% discount" / "Apply 10% discount"
  const discMatch = /\b(?:give|apply|add|set)\s+(?:a\s+)?(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)\b/i.exec(norm);
  if (discMatch?.[1]) {
    return { kind: "apply_discount", discountPct: Number(discMatch[1]) };
  }

  // 3) "50% advance" / "Net 30 days"
  const payMatch = /\b(\d{1,3}\s*%\s*advance[^.\n;]*|net\s+\d+\s+days?)\b/i.exec(norm);
  if (payMatch?.[1]) {
    return { kind: "update_terms", paymentTerms: payMatch[1].trim() };
  }

  // 4) Freight: "Add ₹3,000 delivery charges" / "delivery included" / "waive freight"
  if (/\b(?:freight|shipping|delivery)\b/i.test(norm)) {
    if (/\b(?:included|free|inclusive)\b/i.test(norm)) {
      return {
        kind: "update_freight",
        freightCharge: { mode: "included", amount: "0", currency: review.currency ?? "INR" },
      };
    }
    if (/\bwaive/i.test(norm)) {
      return {
        kind: "update_freight",
        freightCharge: { mode: "waived", amount: "0", currency: review.currency ?? "INR" },
      };
    }
    const amt = /(?:₹|rs\.?|inr|usd|\$)?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(norm)?.[1]?.replace(/,/g, "");
    if (amt) {
      return {
        kind: "update_freight",
        freightCharge: {
          mode: "chargeable",
          amount: amt,
          currency: review.currency ?? "INR",
          taxable: true,
          payer: "buyer",
        },
      };
    }
  }

  return null;
}

export function QuoteWorkspaceView({ quoteId }: { quoteId: string }) {
  const router = useRouter();
  const { workspace } = useWorkspaceAccess();
  const canReadInternal = useCan("knowledge.read_internal");
  const canGenerateDraft = useCan("quotes.generate_draft");
  const canApprove = useCan("quotes.approve");

  const audience: Audience = canReadInternal ? "internal" : "buyer";

  const [review, setReview] = React.useState<QuoteReviewDetail | null>(null);
  const [previewHtml, setPreviewHtml] = React.useState<string>("");
  const [notes, setNotes] = React.useState<QuoteNoteView[]>([]);
  const [linkedDocs, setLinkedDocs] = React.useState<QuoteLinkedDocumentView[]>([]);

  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = React.useState<string | null>(null);
  const [docTab, setDocTab] = React.useState<DocTab>("preview");
  const [mobilePane, setMobilePane] = React.useState<"doc" | "assistant">("doc");
  const [zoom, setZoom] = React.useState<number>(100);

  // Manual form state (minimal core: client name + phone; optional details collapsible)
  const [buyerNameInput, setBuyerNameInput] = React.useState("");
  const [buyerPhoneInput, setBuyerPhoneInput] = React.useState("");
  const [buyerContactInput, setBuyerContactInput] = React.useState("");
  const [buyerEmailInput, setBuyerEmailInput] = React.useState("");
  const [buyerAddressInput, setBuyerAddressInput] = React.useState("");
  const [buyerTaxIdInput, setBuyerTaxIdInput] = React.useState("");
  const [optionalDetailsOpen, setOptionalDetailsOpen] = React.useState(false);
  const [paymentTermsInput, setPaymentTermsInput] = React.useState("");
  const [freightModeInput, setFreightModeInput] = React.useState<
    "included" | "chargeable" | "waived" | "inapplicable" | "unresolved"
  >("inapplicable");
  const [freightAmountInput, setFreightAmountInput] = React.useState("0");
  const [snapshotDrift, setSnapshotDrift] = React.useState<{
    diffs: SnapshotDriftItem[];
    challenge: PrepareConfirmationResponse;
  } | null>(null);
  const [noteInput, setNoteInput] = React.useState("");
  const [docTitleInput, setDocTitleInput] = React.useState("");
  const [docRoleInput, setDocRoleInput] = React.useState<
    "purchase_order" | "proforma" | "invoice" | "supporting"
  >("purchase_order");

  // Quote-scoped assistant state
  const [assistantPrompt, setAssistantPrompt] = React.useState("");
  const [assistantLog, setAssistantLog] = React.useState<AssistantEntry[]>([
    {
      id: "welcome",
      role: "assistant",
      text: 'Quote-scoped assistant ready. Every edit runs through the same server-validated command path with live revision checks. Try "Increase first product quantity to 15", "Give 5% discount", "50% advance", or "Add ₹3,000 delivery charges".',
    },
  ]);

  const fetchWorkspaceData = React.useCallback(async () => {
    const [rev, preview, docList, noteList] = await Promise.all([
      getQuoteReview(workspace.id, quoteId, audience),
      getQuoteReviewPreview(workspace.id, quoteId, audience),
      listQuoteLinkedDocuments(workspace.id, quoteId, audience).catch(() => []),
      canReadInternal ? listQuoteNotes(workspace.id, quoteId, audience).catch(() => []) : Promise.resolve([]),
    ]);
    return { rev, preview, docList, noteList };
  }, [workspace.id, quoteId, audience, canReadInternal]);

  const syncFormFromReview = React.useCallback((rev: QuoteReviewDetail) => {
    const bd = (rev.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const tr = (rev.terms ?? {}) as Record<string, unknown>;
    const fc = (tr.freightCharge ?? null) as { mode?: string; amount?: string | null } | null;
    setBuyerNameInput(rev.buyerName ?? "");
    setBuyerPhoneInput(String(bd.phone ?? ""));
    setBuyerContactInput(String(bd.contactName ?? ""));
    setBuyerEmailInput(String(bd.email ?? ""));
    setBuyerAddressInput(String(bd.address ?? ""));
    setBuyerTaxIdInput(String(bd.taxId ?? ""));
    setPaymentTermsInput(rev.terms?.paymentTerms ?? "");
    const fMode =
      fc?.mode === "included" ||
      fc?.mode === "chargeable" ||
      fc?.mode === "waived" ||
      fc?.mode === "inapplicable" ||
      fc?.mode === "unresolved"
        ? fc.mode
        : "inapplicable";
    setFreightModeInput(fMode);
    setFreightAmountInput(fc?.amount ? String(fc.amount) : "0");
  }, []);

  const loadWorkspace = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    setConflictMsg(null);
    try {
      const { rev, preview, docList, noteList } = await fetchWorkspaceData();
      setReview(rev);
      setPreviewHtml(preview.html);
      setLinkedDocs(docList);
      setNotes(noteList);
      syncFormFromReview(rev);
    } catch (err) {
      setError(describeApiError(err, "Unable to load quotation workspace."));
    } finally {
      setLoading(false);
    }
  }, [fetchWorkspaceData, syncFormFromReview]);

  React.useEffect(() => {
    let cancelled = false;
    void fetchWorkspaceData()
      .then(({ rev, preview, docList, noteList }) => {
        if (cancelled) return;
        setReview(rev);
        setPreviewHtml(preview.html);
        setLinkedDocs(docList);
        setNotes(noteList);
        syncFormFromReview(rev);
        setError(null);
        setConflictMsg(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(describeApiError(err, "Unable to load quotation workspace."));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchWorkspaceData, syncFormFromReview]);

  const runUnifiedCommand = React.useCallback(
    async (command: QuoteTypedCommandPayload, userSummary?: string) => {
      if (!review) return null;
      setBusy(true);
      setError(null);
      setConflictMsg(null);
      try {
        const res = await applyQuoteCommand(workspace.id, review.id, {
          expectedRevision: review.revision,
          audience,
          idempotencyKey: `qcmd:${review.id}:${review.revision}:${Date.now()}`,
          command,
        });
        setReview(res.review);
        syncFormFromReview(res.review);
        const updatedPreview = await getQuoteReviewPreview(workspace.id, review.id, audience);
        setPreviewHtml(updatedPreview.html);
        if (userSummary) {
          setAssistantLog((prev) => [
            ...prev,
            {
              id: `resp-${Date.now()}`,
              role: "assistant",
              text: `Applied change cleanly (r${res.diff.revisionFrom} → r${res.diff.revisionTo}).`,
              diff: res.diff,
            },
          ]);
        }
        return res;
      } catch (err) {
        const msg = describeApiError(err, "Could not apply quotation change.");
        if (/revision|conflict/i.test(msg)) {
          setConflictMsg(msg);
        } else {
          setError(msg);
        }
        if (userSummary) {
          setAssistantLog((prev) => [
            ...prev,
            { id: `err-${Date.now()}`, role: "assistant", text: msg },
          ]);
        }
        return null;
      } finally {
        setBusy(false);
      }
    },
    [review, workspace.id, audience, syncFormFromReview],
  );

  const hasDirtyHeader = React.useMemo(() => {
    if (!review) return false;
    const bd = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const tr = (review.terms ?? {}) as Record<string, unknown>;
    const fc = (tr.freightCharge ?? null) as { mode?: string; amount?: string | null } | null;
    const curMode = fc?.mode ?? "inapplicable";
    const curAmt = fc?.amount ? String(fc.amount) : "0";
    return (
      buyerNameInput.trim() !== (review.buyerName ?? "").trim() ||
      buyerPhoneInput.trim() !== String(bd.phone ?? "").trim() ||
      buyerContactInput.trim() !== String(bd.contactName ?? "").trim() ||
      buyerEmailInput.trim() !== String(bd.email ?? "").trim() ||
      buyerAddressInput.trim() !== String(bd.address ?? "").trim() ||
      buyerTaxIdInput.trim() !== String(bd.taxId ?? "").trim() ||
      paymentTermsInput.trim() !== String(review.terms?.paymentTerms ?? "").trim() ||
      freightModeInput !== curMode ||
      (freightModeInput === "chargeable" && freightAmountInput.trim() !== curAmt)
    );
  }, [
    buyerAddressInput,
    buyerContactInput,
    buyerEmailInput,
    buyerNameInput,
    buyerPhoneInput,
    buyerTaxIdInput,
    freightAmountInput,
    freightModeInput,
    paymentTermsInput,
    review,
  ]);

  /** Saves ONLY changed fields sparsely in a single atomic revision bump. */
  const saveChangedHeaderFields = React.useCallback(async (): Promise<number | null> => {
    if (!review) return null;
    const bd = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const tr = (review.terms ?? {}) as Record<string, unknown>;
    const fc = (tr.freightCharge ?? null) as { mode?: string; amount?: string | null } | null;
    const curMode = fc?.mode ?? "inapplicable";
    const curAmt = fc?.amount ? String(fc.amount) : "0";

    const nameChanged = buyerNameInput.trim() !== (review.buyerName ?? "").trim();
    const phoneChanged = buyerPhoneInput.trim() !== String(bd.phone ?? "").trim();
    const contactChanged = buyerContactInput.trim() !== String(bd.contactName ?? "").trim();
    const emailChanged = buyerEmailInput.trim() !== String(bd.email ?? "").trim();
    const addressChanged = buyerAddressInput.trim() !== String(bd.address ?? "").trim();
    const taxIdChanged = buyerTaxIdInput.trim() !== String(bd.taxId ?? "").trim();
    const termsChanged = paymentTermsInput.trim() !== String(review.terms?.paymentTerms ?? "").trim();
    const freightChanged =
      freightModeInput !== curMode || (freightModeInput === "chargeable" && freightAmountInput.trim() !== curAmt);

    if (
      !nameChanged &&
      !phoneChanged &&
      !contactChanged &&
      !emailChanged &&
      !addressChanged &&
      !taxIdChanged &&
      !termsChanged &&
      !freightChanged
    ) {
      return review.revision;
    }

    setBusy(true);
    setError(null);
    setConflictMsg(null);
    try {
      let latestRev = review;
      const sparseBuyerDetails: Record<string, string | null> = {};
      if (phoneChanged) sparseBuyerDetails.phone = buyerPhoneInput.trim() || null;
      if (contactChanged) sparseBuyerDetails.contactName = buyerContactInput.trim() || null;
      if (emailChanged) sparseBuyerDetails.email = buyerEmailInput.trim() || null;
      if (addressChanged) sparseBuyerDetails.address = buyerAddressInput.trim() || null;
      if (taxIdChanged) sparseBuyerDetails.taxId = buyerTaxIdInput.trim() || null;

      if (nameChanged || Object.keys(sparseBuyerDetails).length > 0 || termsChanged) {
        latestRev = await patchQuoteReview(workspace.id, latestRev.id, {
          expectedRevision: latestRev.revision,
          audience,
          ...(nameChanged ? { buyerName: buyerNameInput.trim() || null } : {}),
          ...(Object.keys(sparseBuyerDetails).length > 0 ? { buyerDetails: sparseBuyerDetails } : {}),
          ...(termsChanged ? { terms: { paymentTerms: paymentTermsInput.trim() || undefined } } : {}),
        });
      }
      if (freightChanged) {
        const cmdRes = await applyQuoteCommand(workspace.id, latestRev.id, {
          expectedRevision: latestRev.revision,
          audience,
          idempotencyKey: `qcmd:${latestRev.id}:${latestRev.revision}:${Date.now()}`,
          command: {
            kind: "update_freight",
            freightCharge: {
              mode: freightModeInput,
              amount: freightModeInput === "chargeable" ? freightAmountInput.trim() || "0" : "0",
              currency: latestRev.currency ?? "INR",
              taxable: true,
              payer: "buyer",
            },
          },
        });
        latestRev = cmdRes.review;
      }
      setReview(latestRev);
      syncFormFromReview(latestRev);
      const updatedPreview = await getQuoteReviewPreview(workspace.id, latestRev.id, audience);
      setPreviewHtml(updatedPreview.html);
      return latestRev.revision;
    } catch (err) {
      const msg = describeApiError(err, "Could not save quotation changes.");
      if (/revision|conflict/i.test(msg)) setConflictMsg(msg);
      else setError(msg);
      return null;
    } finally {
      setBusy(false);
    }
  }, [
    audience,
    buyerAddressInput,
    buyerContactInput,
    buyerEmailInput,
    buyerNameInput,
    buyerPhoneInput,
    buyerTaxIdInput,
    freightAmountInput,
    freightModeInput,
    paymentTermsInput,
    review,
    syncFormFromReview,
    workspace.id,
  ]);

  const handleConfirmDraft = async (acceptDrift = false) => {
    if (!review) return;
    setBusy(true);
    setError(null);
    try {
      const visible = extractVisibleSnapshot(review, {
        buyerName: buyerNameInput,
        buyerPhone: buyerPhoneInput,
      });
      const result = await generateDraftPdfSafely({
        workspaceId: workspace.id,
        review,
        audience,
        visibleSnapshot: visible,
        hasDirtyEdits: hasDirtyHeader,
        flushDirtyEdits: saveChangedHeaderFields,
        acceptPreparedDiff: acceptDrift,
        reusedChallenge: acceptDrift ? snapshotDrift?.challenge ?? null : null,
      });
      if (result.status === "snapshot_changed") {
        setSnapshotDrift({ diffs: result.diffs, challenge: result.challenge });
        return;
      }
      setSnapshotDrift(null);
      await loadWorkspace();
    } catch (err) {
      setError(describeApiError(err, "Could not generate draft PDF."));
    } finally {
      setBusy(false);
    }
  };

  const handleIssueDraft = async (draftId: string, approveAndIssue = false) => {
    setBusy(true);
    setError(null);
    try {
      await issueQuoteDraft(workspace.id, draftId, {
        audience,
        approveAndIssue,
        idempotencyKey: `issue:${draftId}:${Date.now()}`,
      });
      await loadWorkspace();
    } catch (err) {
      setError(describeApiError(err, "Could not issue final quotation."));
    } finally {
      setBusy(false);
    }
  };

  const handleRevise = async () => {
    if (!review) return;
    setBusy(true);
    setError(null);
    try {
      const forked = await reviseQuoteReview(workspace.id, review.id, {
        audience,
        reason: "New working revision forked from quotation workspace",
      });
      router.push(`/w/${encodeURIComponent(workspace.slug)}/quotes/${encodeURIComponent(forked.id)}`);
    } catch (err) {
      setError(describeApiError(err, "Could not create a new revision."));
    } finally {
      setBusy(false);
    }
  };

  const handleAssistantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!review || !assistantPrompt.trim() || busy) return;
    const text = assistantPrompt.trim();
    setAssistantPrompt("");
    setAssistantLog((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text }]);
    const parsed = parseQuoteAssistantPrompt(text, review);
    if (!parsed) {
      setAssistantLog((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: 'Use an explicit command such as "Increase first product quantity to 15", "Give 5% discount", "50% advance", or "Add ₹3,000 delivery charges" — or edit fields directly in the Manual Editor tab.',
        },
      ]);
      return;
    }
    await runUnifiedCommand(parsed, text);
  };

  if (loading) {
    return (
      <div className={styles.shell}>
        <div className={styles.topbar}>
          <span>Loading quotation workspace…</span>
        </div>
      </div>
    );
  }

  if (!review) {
    return (
      <div className={styles.shell}>
        <div className={styles.topbar}>
          <Link href={`/w/${encodeURIComponent(workspace.slug)}/rfqs`} className={styles.backLink}>
            <ArrowLeft size={14} /> Back to RFQ &amp; Quotes
          </Link>
        </div>
        <div className={styles.docScroll}>
          <div className={styles.editorCard}>
            <p>{error ?? "Quotation review not found."}</p>
            <button type="button" className={styles.btn} onClick={() => void loadWorkspace()}>
              <RefreshCw size={14} /> Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const latestDraft = review.drafts[0] ?? null;
  const latestLifecycle =
    (latestDraft as unknown as { lifecycleState?: string } | null)?.lifecycleState ??
    (latestDraft?.approvalStatus === "pending_approval" ? "pending_approval" : latestDraft ? "draft" : "working");
  const isIssued = latestLifecycle === "issued";

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.topbarLeft}>
          <Link href={`/w/${encodeURIComponent(workspace.slug)}/rfqs`} className={styles.backLink}>
            <ArrowLeft size={14} /> Vault
          </Link>
          <div className={styles.titleGroup}>
            <div className={styles.titleRow}>
              <h1 className={styles.title}>
                {latestDraft?.draftCode ?? `Working Quote r${review.revision}`}
              </h1>
              <span className={`${styles.badge} ${isIssued ? styles.badgeIssued : styles.badgeDraft}`}>
                {isIssued ? "Issued" : latestLifecycle === "pending_approval" ? "Draft · Pending Approval" : "Draft"}
              </span>
              <span className={styles.badge}>Rev r{review.revision}</span>
            </div>
            <div className={styles.subtitle}>
              {review.buyerName || "Buyer not set"} · {review.lines.filter((l) => !l.excluded).length} active line(s) · Total:{" "}
              <strong>
                {review.totals.grandTotal
                  ? formatCurrencyAmount(review.totals.grandTotal, review.totals.currency)
                  : "Pending verification"}
              </strong>
            </div>
          </div>
        </div>

        <div className={styles.topbarActions}>
          {canGenerateDraft && !isIssued && (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={busy || review.unresolvedDecisions.some((d) => d.severity === "blocking")}
              onClick={() => void handleConfirmDraft(false)}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <FileCheck2 size={14} />}
              Generate Quotation PDF
            </button>
          )}

          {latestDraft && !isIssued && (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSuccess}`}
              disabled={busy || (latestDraft.approvalStatus === "pending_approval" && !canApprove)}
              onClick={() => void handleIssueDraft(latestDraft.id, latestDraft.approvalStatus === "pending_approval" && canApprove)}
            >
              <CheckCircle2 size={14} />
              {latestDraft.approvalStatus === "pending_approval" ? "Approve & Issue Final" : "Issue Final Quotation"}
            </button>
          )}

          {latestDraft && (
            <a
              href={getQuoteDraftPdfUrl(workspace.id, latestDraft.id, audience)}
              target="_blank"
              rel="noreferrer"
              className={styles.btn}
            >
              <Download size={14} /> Download Quotation PDF
            </a>
          )}

          <button type="button" className={styles.btn} disabled={busy} onClick={() => void handleRevise()}>
            <GitBranch size={14} /> Fork Revision
          </button>
        </div>
      </header>

      {conflictMsg && (
        <div className={styles.conflictBanner} role="alert">
          <span>
            <AlertTriangle size={14} style={{ display: "inline", marginRight: 6 }} />
            {conflictMsg}
          </span>
          <button type="button" className={styles.btn} onClick={() => void loadWorkspace()}>
            Reload Latest Revision
          </button>
        </div>
      )}

      {snapshotDrift && (
        <div className={styles.conflictBanner} role="alert">
          <span>
            <AlertTriangle size={14} style={{ display: "inline", marginRight: 6 }} />
            Values changed on server:{" "}
            {snapshotDrift.diffs.map((d) => `${d.field} (${d.expected} → ${d.actual})`).join(" · ")}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy} onClick={() => void handleConfirmDraft(true)}>
              Accept &amp; Generate Quotation PDF
            </button>
            <button type="button" className={styles.btn} onClick={() => setSnapshotDrift(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className={styles.conflictBanner} role="alert">
          <span>{error}</span>
          <button type="button" className={styles.btn} onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className={styles.mobileTabs} role="tablist" aria-label="Workspace sections">
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === "doc"}
          className={`${styles.mobileTabBtn} ${mobilePane === "doc" ? styles.mobileTabBtnActive : ""}`}
          onClick={() => setMobilePane("doc")}
        >
          Document &amp; Editor
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === "assistant"}
          className={`${styles.mobileTabBtn} ${mobilePane === "assistant" ? styles.mobileTabBtnActive : ""}`}
          onClick={() => setMobilePane("assistant")}
        >
          Quote Assistant
        </button>
      </div>

      <div className={styles.split}>
        <section className={`${styles.docPane} ${mobilePane !== "doc" ? styles.hiddenMobile : ""}`}>
          <div className={styles.paneSubbar}>
            <div className={styles.subTabs}>
              {(["preview", "edit", "notes", "documents"] as DocTab[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={`${styles.subTab} ${docTab === tab ? styles.subTabActive : ""}`}
                  onClick={() => setDocTab(tab)}
                >
                  {tab === "preview"
                    ? "Live Preview"
                    : tab === "edit"
                      ? "Manual Editor"
                      : tab === "notes"
                        ? `Private Notes (${notes.length})`
                        : `Linked Docs (${linkedDocs.length})`}
                </button>
              ))}
            </div>

            {docTab === "preview" && (
              <div className={styles.zoomControls}>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => setZoom((z) => Math.max(75, z - 15))}
                  aria-label="Zoom out"
                >
                  <ZoomOut size={13} />
                </button>
                <span style={{ fontSize: 12, padding: "0 6px" }}>{zoom}%</span>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => setZoom((z) => Math.min(130, z + 15))}
                  aria-label="Zoom in"
                >
                  <ZoomIn size={13} />
                </button>
              </div>
            )}
          </div>

          <div className={styles.docScroll}>
            {docTab === "preview" && (
              <div
                className={styles.previewStage}
                style={{ width: `${zoom}%`, margin: "0 auto" }}
              >
                <iframe
                  title="Quotation Live Preview"
                  className={styles.previewFrame}
                  sandbox=""
                  srcDoc={previewHtml}
                />
              </div>
            )}

            {docTab === "edit" && (
              <>
                <div className={styles.editorCard}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10 }}>
                    <h2 className={styles.editorTitle} style={{ margin: 0 }}>Client Details</h2>
                    <span style={{ fontSize: 12, color: buyerNameInput.trim() && buyerPhoneInput.trim() ? "#047857" : "#b45309", fontWeight: 600 }}>
                      {buyerNameInput.trim() && buyerPhoneInput.trim()
                        ? "Ready to generate quotation PDF"
                        : `Missing: ${[!buyerNameInput.trim() ? "client name" : null, !buyerPhoneInput.trim() ? "phone" : null].filter(Boolean).join(" & ")}`}
                    </span>
                  </div>
                  <div className={styles.grid2}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>Client Name</span>
                      <input
                        className={styles.input}
                        value={buyerNameInput}
                        onChange={(e) => setBuyerNameInput(e.target.value)}
                        placeholder="e.g. Acme Corporation"
                      />
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>Client Phone</span>
                      <input
                        type="tel"
                        className={styles.input}
                        value={buyerPhoneInput}
                        onChange={(e) => setBuyerPhoneInput(e.target.value)}
                        placeholder="e.g. +91 98765 43210"
                      />
                    </label>
                  </div>

                  <div style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => setOptionalDetailsOpen((v) => !v)}
                    >
                      {optionalDetailsOpen
                        ? "Hide optional contact, address & terms"
                        : "Optional: Contact, Email, Address, Tax ID & Terms"}
                    </button>
                  </div>

                  {optionalDetailsOpen && (
                    <div className={styles.grid2} style={{ marginTop: 12 }}>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Contact Person</span>
                        <input
                          className={styles.input}
                          value={buyerContactInput}
                          onChange={(e) => setBuyerContactInput(e.target.value)}
                          placeholder="e.g. Aman Shah"
                        />
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Client Email</span>
                        <input
                          type="email"
                          className={styles.input}
                          value={buyerEmailInput}
                          onChange={(e) => setBuyerEmailInput(e.target.value)}
                          placeholder="e.g. aman@example.org"
                        />
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Billing / Delivery Address</span>
                        <input
                          className={styles.input}
                          value={buyerAddressInput}
                          onChange={(e) => setBuyerAddressInput(e.target.value)}
                          placeholder="Street, tower, city, postal code"
                        />
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Tax ID / GSTIN</span>
                        <input
                          className={styles.input}
                          value={buyerTaxIdInput}
                          onChange={(e) => setBuyerTaxIdInput(e.target.value)}
                          placeholder="Optional"
                        />
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Payment Terms</span>
                        <input
                          className={styles.input}
                          value={paymentTermsInput}
                          onChange={(e) => setPaymentTermsInput(e.target.value)}
                          placeholder="e.g. 50% advance, 50% prior to dispatch"
                        />
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Freight Treatment</span>
                        <select
                          className={styles.select}
                          value={freightModeInput}
                          onChange={(e) =>
                            setFreightModeInput(
                              e.target.value as "included" | "chargeable" | "waived" | "inapplicable" | "unresolved",
                            )
                          }
                        >
                          <option value="inapplicable">Not applicable</option>
                          <option value="included">Included in price</option>
                          <option value="chargeable">Chargeable</option>
                          <option value="waived">Waived</option>
                          <option value="unresolved">Unresolved (blocks total)</option>
                        </select>
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Freight Amount ({review.currency ?? "INR"})</span>
                        <input
                          className={styles.input}
                          value={freightAmountInput}
                          disabled={freightModeInput !== "chargeable"}
                          onChange={(e) => setFreightAmountInput(e.target.value)}
                        />
                      </label>
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={busy || !hasDirtyHeader}
                      onClick={() => void saveChangedHeaderFields()}
                    >
                      Save Changes
                    </button>
                  </div>
                </div>

                <div className={styles.editorCard}>
                  <h2 className={styles.editorTitle}>Line Items ({review.lines.length})</h2>
                  <table className={styles.lineTable}>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Item</th>
                        <th>Qty</th>
                        <th>Disc %</th>
                        <th>Subtotal</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {review.lines.map((line) => (
                        <tr key={line.id}>
                          <td>{line.ordinal}</td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{line.itemTitle || line.requirementText}</div>
                            <div style={{ fontSize: 11.5, color: "#64748b" }}>{line.itemCode ?? "Unmatched"}</div>
                          </td>
                          <td>
                            <input
                              className={styles.input}
                              style={{ width: 76 }}
                              defaultValue={line.quotedQuantity ?? ""}
                              onBlur={(e) => {
                                const val = e.target.value.trim();
                                if (val && val !== (line.quotedQuantity ?? "")) {
                                  void runUnifiedCommand({
                                    kind: "update_quantity",
                                    lineId: line.id,
                                    quotedQuantity: val,
                                  });
                                }
                              }}
                            />
                          </td>
                          <td>
                            <input
                              className={styles.input}
                              style={{ width: 64 }}
                              defaultValue={line.discountPct ?? "0"}
                              onBlur={(e) => {
                                const pct = Number(e.target.value);
                                if (Number.isFinite(pct) && pct >= 0 && pct <= 100 && String(pct) !== line.discountPct) {
                                  void runUnifiedCommand({
                                    kind: "apply_discount",
                                    lineId: line.id,
                                    discountPct: pct,
                                  });
                                }
                              }}
                            />
                          </td>
                          <td>{formatCurrencyAmount(line.lineSubtotal, line.currency)}</td>
                          <td>
                            <span className={styles.badge}>{line.status}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {docTab === "notes" && (
              <div className={styles.editorCard}>
                <h2 className={styles.editorTitle}>
                  <Lock size={14} style={{ display: "inline", marginRight: 6 }} />
                  Private Internal Notes (Excluded from Buyer Views &amp; PDFs)
                </h2>
                {!canReadInternal ? (
                  <p style={{ fontSize: 13, color: "#64748b" }}>Internal notes are restricted to internal workspace roles.</p>
                ) : (
                  <>
                    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                      <input
                        className={styles.input}
                        placeholder="Add private reviewer note…"
                        value={noteInput}
                        onChange={(e) => setNoteInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={busy || !noteInput.trim()}
                        onClick={() =>
                          void (async () => {
                            const created = await addQuoteNote(workspace.id, review.id, {
                              body: noteInput.trim(),
                              visibility: "internal_only",
                            });
                            setNotes((prev) => [created, ...prev]);
                            setNoteInput("");
                          })()
                        }
                      >
                        Add Note
                      </button>
                    </div>
                    {notes.length === 0 ? (
                      <p style={{ fontSize: 13, color: "#64748b" }}>No private notes yet.</p>
                    ) : (
                      notes.map((n) => (
                        <div key={n.id} className={styles.msgBubble} style={{ marginBottom: 8 }}>
                          <div>{n.body}</div>
                          <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>
                            {new Date(n.created_at).toLocaleString()} · {n.visibility}
                          </div>
                        </div>
                      ))
                    )}
                  </>
                )}
              </div>
            )}

            {docTab === "documents" && (
              <div className={styles.editorCard}>
                <h2 className={styles.editorTitle}>
                  <FileText size={14} style={{ display: "inline", marginRight: 6 }} />
                  Linked Document Register (RFQs, Drafts, Issued PDFs, POs, Proformas)
                </h2>
                <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
                  <select
                    className={styles.select}
                    style={{ width: 170 }}
                    value={docRoleInput}
                    onChange={(e) =>
                      setDocRoleInput(e.target.value as "purchase_order" | "proforma" | "invoice" | "supporting")
                    }
                  >
                    <option value="purchase_order">Purchase Order</option>
                    <option value="proforma">Proforma</option>
                    <option value="invoice">Invoice</option>
                    <option value="supporting">Supporting File</option>
                  </select>
                  <input
                    className={styles.input}
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="Document title / reference…"
                    value={docTitleInput}
                    onChange={(e) => setDocTitleInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={busy || !docTitleInput.trim()}
                    onClick={() =>
                      void (async () => {
                        const doc = await addQuoteLinkedDocument(workspace.id, review.id, {
                          documentRole: docRoleInput,
                          title: docTitleInput.trim(),
                          audience: "internal",
                        });
                        setLinkedDocs((prev) => [doc, ...prev]);
                        setDocTitleInput("");
                      })()
                    }
                  >
                    Link Document
                  </button>
                </div>
                {linkedDocs.length === 0 ? (
                  <p style={{ fontSize: 13, color: "#64748b" }}>No linked documents registered yet.</p>
                ) : (
                  linkedDocs.map((d) => (
                    <div key={d.id} className={styles.msgBubble} style={{ marginBottom: 8 }}>
                      <div style={{ fontWeight: 600 }}>
                        {d.title} <span className={styles.badge}>{d.document_role}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 4 }}>
                        {d.version_label ? `${d.version_label} · ` : ""}
                        {d.audience} · {new Date(d.created_at).toLocaleString()}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>

        <aside className={`${styles.assistantPane} ${mobilePane !== "assistant" ? styles.hiddenMobile : ""}`}>
          <div className={styles.assistantHeader}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 14 }}>
              <Sparkles size={15} /> Quote Assistant
            </span>
            <span className={styles.badge}>Unified Command Path</span>
          </div>

          <div className={styles.assistantLog}>
            {assistantLog.map((m) => (
              <div
                key={m.id}
                className={`${styles.msgBubble} ${m.role === "user" ? styles.msgUser : ""}`}
              >
                <div>{m.text}</div>
                {m.diff && m.diff.changes.length > 0 && (
                  <ul className={styles.diffList}>
                    {m.diff.changes.map((c, idx) => (
                      <li key={idx}>
                        <strong>{c.field}:</strong> {c.before ?? "—"} → <strong>{c.after ?? "—"}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          <form className={styles.assistantComposer} onSubmit={(e) => void handleAssistantSubmit(e)}>
            <div className={styles.quickChips}>
              {["Increase first product quantity to 15", "Give 5% discount", "50% advance", "Add ₹3,000 delivery charges"].map(
                (q) => (
                  <button
                    key={q}
                    type="button"
                    className={styles.chip}
                    onClick={() => setAssistantPrompt(q)}
                  >
                    {q}
                  </button>
                ),
              )}
            </div>
            <div className={styles.composerRow}>
              <input
                className={styles.input}
                placeholder="Edit this quotation (e.g. Give 5% discount)…"
                value={assistantPrompt}
                onChange={(e) => setAssistantPrompt(e.target.value)}
                disabled={busy}
              />
              <button
                type="submit"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={busy || !assistantPrompt.trim()}
                aria-label="Send quote edit command"
              >
                <Send size={14} />
              </button>
            </div>
          </form>
        </aside>
      </div>
    </div>
  );
}
