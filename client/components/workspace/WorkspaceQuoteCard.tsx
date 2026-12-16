"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  ImagePlus,
  LayoutTemplate,
  Loader2,
  PackageCheck,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Audience } from "@/lib/conversations/api";
import {
  confirmQuoteDraft,
  formatCurrencyAmount,
  getQuoteDraftPdfUrl,
  getQuoteReviewPreview,
  getSellerLogo,
  listQuoteTemplates,
  patchQuoteReview,
  prepareQuoteConfirmation,
  removeSellerLogo,
  retryDraftPdf,
  uploadSellerLogo,
  type ConfirmDraftResponse,
  type PrepareConfirmationResponse,
  type SellerLogoResolution,
  type TemplateSelectionResponse,
} from "@/lib/commercial/api";
import { commercialQueryKeys, useQuoteReview } from "@/lib/commercial/hooks";
import { describeApiError } from "@/lib/api/errors";
import { useCan } from "./WorkspaceAccessContext";
import { StockDecisionCard } from "./StockDecisionCard";
import { ProxiPilotThinkingLoader } from "./ProxiPilotThinkingLoader";
import styles from "./WorkspaceDashboard.module.scss";

interface WorkspaceQuoteCardProps {
  userId: string;
  workspaceId: string;
  reviewId: string;
  audience: Audience;
  readOnly?: boolean;
  onInspectEvidence?: (evidenceId: string) => void;
  onDraftCreated?: (draft: ConfirmDraftResponse["draft"]) => void;
  onToast: (msg: string) => void;
}

function formatApprovalBadge(status: string): string {
  if (status === "not_required") return "Ready";
  if (status === "pending_approval") return "Pending Approval";
  return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function WorkspaceQuoteCard({
  userId,
  workspaceId,
  reviewId,
  audience,
  readOnly = false,
  onInspectEvidence,
  onDraftCreated,
  onToast,
}: WorkspaceQuoteCardProps) {
  const canGenerateDraft = useCan("quotes.generate_draft");
  const canUpdateWorkspace = useCan("workspace.update");
  const queryClient = useQueryClient();
  const reviewQuery = useQuoteReview(userId, workspaceId, reviewId, audience);
  const review = reviewQuery.data;

  const [editing, setEditing] = React.useState(false);
  const [buyerNameDraft, setBuyerNameDraft] = React.useState("");
  const [buyerContactDraft, setBuyerContactDraft] = React.useState("");
  const [buyerEmailDraft, setBuyerEmailDraft] = React.useState("");
  const [buyerPhoneDraft, setBuyerPhoneDraft] = React.useState("");
  const [buyerAddressDraft, setBuyerAddressDraft] = React.useState("");
  const [buyerCityStateDraft, setBuyerCityStateDraft] = React.useState("");
  const [buyerCountryDraft, setBuyerCountryDraft] = React.useState("");
  const [shipToNameDraft, setShipToNameDraft] = React.useState("");
  const [shipToAddressDraft, setShipToAddressDraft] = React.useState("");
  const [buyerTaxIdDraft, setBuyerTaxIdDraft] = React.useState("");
  const [paymentTermsDraft, setPaymentTermsDraft] = React.useState("");
  const [deliveryTermsDraft, setDeliveryTermsDraft] = React.useState("");
  const [validityDaysDraft, setValidityDaysDraft] = React.useState("");
  const [projectTitleDraft, setProjectTitleDraft] = React.useState("");
  const [referenceNumberDraft, setReferenceNumberDraft] = React.useState("");
  const [warrantyTermsDraft, setWarrantyTermsDraft] = React.useState("");
  const [notesDraft, setNotesDraft] = React.useState("");
  const [signatoryNameDraft, setSignatoryNameDraft] = React.useState("");
  const [signatoryTitleDraft, setSignatoryTitleDraft] = React.useState("");
  const [detailsExpanded, setDetailsExpanded] = React.useState(false);
  const [savingDetails, setSavingDetails] = React.useState(false);
  const [detailsSavedBadge, setDetailsSavedBadge] = React.useState(false);
  const [savingAction, setSavingAction] = React.useState<"line_edits" | "cancel" | "verify_check" | null>(null);
  const [lineEdits, setLineEdits] = React.useState<
    Record<string, { quotedQuantity: string; discountPct: number; excluded: boolean }>
  >({});
  const [saving, setSaving] = React.useState(false);
  const [stockEntityId, setStockEntityId] = React.useState<{ entityId: string; qty: string | null } | null>(null);

  // 20-Template Selector & Lightweight HTML Preview State
  const [templateCatalog, setTemplateCatalog] = React.useState<TemplateSelectionResponse | null>(null);
  const [galleryOpen, setGalleryOpen] = React.useState(false);
  const [previewHtml, setPreviewHtml] = React.useState<string | null>(null);
  const [previewMeta, setPreviewMeta] = React.useState<{ templateName: string; orientation: string } | null>(null);
  const [loadingPreview, setLoadingPreview] = React.useState(false);
  const [switchingTemplateId, setSwitchingTemplateId] = React.useState<string | null>(null);

  // Conditional Seller Logo State (present | absent | transient_error)
  const [sellerLogo, setSellerLogo] = React.useState<SellerLogoResolution | null>(null);
  const [logoBusy, setLogoBusy] = React.useState(false);
  const [logoError, setLogoError] = React.useState<string | null>(null);
  const [showLogoUploaderOverride, setShowLogoUploaderOverride] = React.useState(false);
  const logoInputRef = React.useRef<HTMLInputElement | null>(null);

  // Mandatory Explicit Confirmation Modal State (server challenge + digest)
  const [confirmationChallenge, setConfirmationChallenge] = React.useState<PrepareConfirmationResponse | null>(null);
  const [confirmChecked, setConfirmChecked] = React.useState(false);
  const [ackExclusions, setAckExclusions] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [confirmIdempotencyKey, setConfirmIdempotencyKey] = React.useState<string | null>(null);
  const [retryingPdfDraftId, setRetryingPdfDraftId] = React.useState<string | null>(null);

  const loadLogo = React.useCallback(async () => {
    try {
      const res = await getSellerLogo(workspaceId);
      setSellerLogo(res);
      setLogoError(null);
    } catch (err) {
      setSellerLogo({ status: "transient_error", message: describeApiError(err, "Could not check company logo.") });
    }
  }, [workspaceId]);

  React.useEffect(() => {
    let cancelled = false;
    listQuoteTemplates(workspaceId, audience, reviewId)
      .then((res) => {
        if (!cancelled) setTemplateCatalog(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [audience, review?.revision, reviewId, workspaceId]);

  React.useEffect(() => {
    let cancelled = false;
    getSellerLogo(workspaceId)
      .then((res) => {
        if (!cancelled) {
          setSellerLogo(res);
          setLogoError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSellerLogo({ status: "transient_error", message: describeApiError(err, "Could not check company logo.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const handleSelectTemplate = async (templateId: string) => {
    if (!review || switchingTemplateId) return;
    setSwitchingTemplateId(templateId);
    const tplName = templateCatalog?.gallery.find((t) => t.id === templateId)?.name ?? "selected";
    try {
      await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        templateId,
      });
      invalidateCommercial();
      await reviewQuery.refetch();
      onToast(`Selected PDF template: ${tplName}`);
    } catch (err) {
      onToast(describeApiError(err, "Could not select template."));
    } finally {
      setSwitchingTemplateId(null);
    }
  };

  const hasUnsavedDetails = React.useMemo(() => {
    if (!review) return false;
    const bd = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const tr = (review.terms ?? {}) as Record<string, string | number | null | undefined>;
    return (
      buyerNameDraft.trim() !== (review.buyerName ?? "").trim() ||
      buyerContactDraft.trim() !== String(bd.contactName ?? "").trim() ||
      buyerEmailDraft.trim() !== String(bd.email ?? "").trim() ||
      buyerPhoneDraft.trim() !== String(bd.phone ?? "").trim() ||
      buyerAddressDraft.trim() !== String(bd.address ?? "").trim() ||
      buyerCityStateDraft.trim() !== String(bd.cityStateZip ?? "").trim() ||
      buyerCountryDraft.trim() !== String(bd.country ?? "").trim() ||
      shipToNameDraft.trim() !== String(bd.shipToName ?? "").trim() ||
      shipToAddressDraft.trim() !== String(bd.shipToAddress ?? "").trim() ||
      buyerTaxIdDraft.trim() !== String(bd.taxId ?? "").trim() ||
      paymentTermsDraft.trim() !== String(tr.paymentTerms ?? "").trim() ||
      deliveryTermsDraft.trim() !== String(tr.deliveryTerms ?? "").trim() ||
      validityDaysDraft.trim() !== (tr.validityDays ? String(tr.validityDays) : "") ||
      projectTitleDraft.trim() !== String(bd.projectTitle ?? "").trim() ||
      referenceNumberDraft.trim() !== String(bd.referenceNumber ?? "").trim() ||
      signatoryNameDraft.trim() !== String(bd.signatoryName ?? "").trim() ||
      signatoryTitleDraft.trim() !== String(bd.signatoryTitle ?? "").trim() ||
      warrantyTermsDraft.trim() !== String(tr.warrantyTerms ?? "").trim() ||
      notesDraft.trim() !== String(tr.notes ?? "").trim()
    );
  }, [
    buyerAddressDraft,
    buyerCityStateDraft,
    buyerContactDraft,
    buyerCountryDraft,
    buyerEmailDraft,
    buyerNameDraft,
    buyerPhoneDraft,
    buyerTaxIdDraft,
    deliveryTermsDraft,
    notesDraft,
    paymentTermsDraft,
    projectTitleDraft,
    referenceNumberDraft,
    review,
    shipToAddressDraft,
    shipToNameDraft,
    signatoryNameDraft,
    signatoryTitleDraft,
    validityDaysDraft,
    warrantyTermsDraft,
  ]);

  /** Fields that would make the final quotation PDF incomplete if left empty. */
  const missingFields = React.useMemo(() => {
    const out: string[] = [];
    if (!buyerNameDraft.trim()) out.push("Buyer name");
    if (!buyerContactDraft.trim()) out.push("Contact person");
    if (!buyerEmailDraft.trim() && !buyerPhoneDraft.trim()) out.push("Buyer email or phone");
    if (!buyerAddressDraft.trim()) out.push("Buyer address");
    if (!validityDaysDraft.trim()) out.push("Validity");
    if (!paymentTermsDraft.trim()) out.push("Payment terms");
    if (!deliveryTermsDraft.trim()) out.push("Delivery terms");
    if (!signatoryNameDraft.trim()) out.push("Signatory name");
    return out;
  }, [
    buyerAddressDraft,
    buyerContactDraft,
    buyerEmailDraft,
    buyerNameDraft,
    buyerPhoneDraft,
    deliveryTermsDraft,
    paymentTermsDraft,
    signatoryNameDraft,
    validityDaysDraft,
  ]);

  const missingSellerFields = React.useMemo(() => {
    const sp = review?.sellerProfile;
    if (!sp) return [];
    const out: string[] = [];
    if (!sp.address?.trim()) out.push("Company address");
    if (!sp.phone?.trim()) out.push("Company phone");
    if (!sp.email?.trim()) out.push("Company email");
    if (!sp.taxId?.trim()) out.push("Company GSTIN / Tax ID");
    return out;
  }, [review?.sellerProfile]);

  const persistBuyerAndTermsDetails = async (silent = false): Promise<number | null> => {
    if (!review) return null;
    setSavingDetails(true);
    setDetailsSavedBadge(false);
    try {
      const parsedValidity = validityDaysDraft.trim() ? Number(validityDaysDraft.trim()) : undefined;
      const updated = await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        buyerName: buyerNameDraft.trim() || null,
        buyerDetails: {
          contactName: buyerContactDraft.trim() || null,
          email: buyerEmailDraft.trim() || null,
          phone: buyerPhoneDraft.trim() || null,
          address: buyerAddressDraft.trim() || null,
          cityStateZip: buyerCityStateDraft.trim() || null,
          country: buyerCountryDraft.trim() || null,
          shipToName: shipToNameDraft.trim() || null,
          shipToAddress: shipToAddressDraft.trim() || null,
          taxId: buyerTaxIdDraft.trim() || null,
          projectTitle: projectTitleDraft.trim() || null,
          referenceNumber: referenceNumberDraft.trim() || null,
          signatoryName: signatoryNameDraft.trim() || null,
          signatoryTitle: signatoryTitleDraft.trim() || null,
        },
        terms: {
          ...(parsedValidity && Number.isFinite(parsedValidity) && parsedValidity >= 1 && parsedValidity <= 365
            ? { validityDays: Math.round(parsedValidity) }
            : {}),
          ...(paymentTermsDraft.trim() ? { paymentTerms: paymentTermsDraft.trim() } : {}),
          ...(deliveryTermsDraft.trim() ? { deliveryTerms: deliveryTermsDraft.trim() } : {}),
          ...(warrantyTermsDraft.trim() ? { warrantyTerms: warrantyTermsDraft.trim() } : {}),
          ...(notesDraft.trim() ? { notes: notesDraft.trim() } : {}),
        },
      });
      invalidateCommercial();
      await reviewQuery.refetch();
      if (!silent) {
        onToast("Saved buyer & quotation details.");
        setDetailsSavedBadge(true);
      }
      return updated.revision;
    } catch (err) {
      onToast(describeApiError(err, "Could not save buyer & quotation details."));
      return null;
    } finally {
      setSavingDetails(false);
    }
  };

  // Close Preview / Confirmation Portal modals on Escape key
  React.useEffect(() => {
    if (!previewHtml && !confirmationChallenge) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewHtml) setPreviewHtml(null);
        else if (confirmationChallenge && !confirming) setConfirmationChallenge(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmationChallenge, confirming, previewHtml]);

  const handleOpenPreview = async () => {
    if (!review || loadingPreview) return;
    setLoadingPreview(true);
    try {
      if (hasUnsavedDetails) {
        await persistBuyerAndTermsDetails(true);
      }
      const activeId = review.templateId ?? templateCatalog?.selectedId;
      const res = await getQuoteReviewPreview(workspaceId, review.id, audience, activeId);
      setPreviewHtml(res.html);
      setPreviewMeta({ templateName: res.templateName, orientation: res.orientation });
    } catch (err) {
      onToast(describeApiError(err, "Could not render template preview."));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleUploadLogoFile = async (file: File) => {
    setLogoBusy(true);
    setLogoError(null);
    try {
      await uploadSellerLogo(workspaceId, file);
      await loadLogo();
      setShowLogoUploaderOverride(false);
      if (review && review.sellerLogoSkipped) {
        await patchQuoteReview(workspaceId, review.id, {
          expectedRevision: review.revision,
          audience,
          sellerLogoSkipped: false,
        });
        invalidateCommercial();
      }
      onToast("Company logo saved and will appear on your quotation PDF.");
    } catch (err) {
      const msg = describeApiError(err, "Logo upload failed. Use PNG, JPEG, or WebP up to 2 MB.");
      setLogoError(msg);
      onToast(msg);
    } finally {
      setLogoBusy(false);
    }
  };

  const handleRemoveLogo = async () => {
    setLogoBusy(true);
    setLogoError(null);
    try {
      await removeSellerLogo(workspaceId);
      await loadLogo();
      onToast("Company logo removed.");
    } catch (err) {
      onToast(describeApiError(err, "Could not remove company logo."));
    } finally {
      setLogoBusy(false);
    }
  };

  const handleSkipLogo = async () => {
    if (!review) return;
    setLogoBusy(true);
    try {
      await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        sellerLogoSkipped: true,
      });
      invalidateCommercial();
      onToast("Continuing without seller logo — using clean typographic header.");
    } catch (err) {
      onToast(describeApiError(err, "Could not save logo preference."));
    } finally {
      setLogoBusy(false);
    }
  };

  const handleRetryDraftPdf = async (draftId: string) => {
    setRetryingPdfDraftId(draftId);
    try {
      await retryDraftPdf(workspaceId, draftId, audience);
      invalidateCommercial();
      onToast("Regenerated quotation PDF successfully.");
    } catch (err) {
      onToast(describeApiError(err, "PDF retry failed."));
    } finally {
      setRetryingPdfDraftId(null);
    }
  };

  const [syncedReviewRev, setSyncedReviewRev] = React.useState<string | null>(null);
  const reviewSyncKey = review ? `${review.id}:${review.revision}` : null;
  if (review && reviewSyncKey !== syncedReviewRev) {
    const isInitialSyncForReview = !syncedReviewRev || !syncedReviewRev.startsWith(`${review.id}:`);
    setSyncedReviewRev(reviewSyncKey);
    const bd = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
    const tr = (review.terms ?? {}) as Record<string, string | number | null | undefined>;
    setBuyerNameDraft(review.buyerName ?? "");
    setBuyerContactDraft(String(bd.contactName ?? ""));
    setBuyerEmailDraft(String(bd.email ?? ""));
    setBuyerPhoneDraft(String(bd.phone ?? ""));
    setBuyerAddressDraft(String(bd.address ?? ""));
    setBuyerCityStateDraft(String(bd.cityStateZip ?? ""));
    setBuyerCountryDraft(String(bd.country ?? ""));
    setShipToNameDraft(String(bd.shipToName ?? ""));
    setShipToAddressDraft(String(bd.shipToAddress ?? ""));
    setBuyerTaxIdDraft(String(bd.taxId ?? ""));
    setPaymentTermsDraft(String(tr.paymentTerms ?? ""));
    setDeliveryTermsDraft(String(tr.deliveryTerms ?? ""));
    setValidityDaysDraft(tr.validityDays ? String(tr.validityDays) : "");
    setProjectTitleDraft(String(bd.projectTitle ?? ""));
    setReferenceNumberDraft(String(bd.referenceNumber ?? ""));
    setSignatoryNameDraft(String(bd.signatoryName ?? ""));
    setSignatoryTitleDraft(String(bd.signatoryTitle ?? ""));
    setWarrantyTermsDraft(String(tr.warrantyTerms ?? ""));
    setNotesDraft(String(tr.notes ?? ""));
    const hasCoreMissing =
      !review.buyerName?.trim() ||
      !String(bd.contactName ?? "").trim() ||
      (!String(bd.email ?? "").trim() && !String(bd.phone ?? "").trim()) ||
      !String(bd.address ?? "").trim() ||
      !String(tr.paymentTerms ?? "").trim();
    if (isInitialSyncForReview && hasCoreMissing && review.drafts.length === 0) {
      setDetailsExpanded(true);
    }
    const next: Record<string, { quotedQuantity: string; discountPct: number; excluded: boolean }> = {};
    for (const l of review.lines) {
      next[l.id] = {
        quotedQuantity: l.quotedQuantity ?? l.requestedQuantity ?? "",
        discountPct: Number(l.discountPct ?? 0),
        excluded: l.excluded,
      };
    }
    setLineEdits(next);
  }

  const invalidateCommercial = React.useCallback(() => {
    const keys = commercialQueryKeys(userId, workspaceId);
    void queryClient.invalidateQueries({ queryKey: keys.review(reviewId, audience) });
    void queryClient.invalidateQueries({ queryKey: keys.reviews(audience) });
    void queryClient.invalidateQueries({ queryKey: keys.drafts(audience) });
    void queryClient.invalidateQueries({ queryKey: keys.approvals() });
  }, [audience, queryClient, reviewId, userId, workspaceId]);

  const handleSaveEdits = async () => {
    if (!review) return;
    setSaving(true);
    setSavingAction("line_edits");
    try {
      const updates = review.lines.map((l) => {
        const ed = lineEdits[l.id];
        return {
          lineId: l.id,
          quotedQuantity: ed?.quotedQuantity?.trim() ? ed.quotedQuantity.trim() : null,
          discountPct: ed?.discountPct ?? Number(l.discountPct),
          excluded: ed?.excluded ?? l.excluded,
          excludedAcknowledged: Boolean(ed?.excluded),
        };
      });
      await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        buyerName: buyerNameDraft.trim() || null,
        lineUpdates: updates,
      });
      setEditing(false);
      invalidateCommercial();
      await reviewQuery.refetch();
      onToast("Saved quote review edits. Recomputed totals from authoritative prices.");
    } catch (err) {
      onToast(describeApiError(err, "Could not save quote review changes."));
      void reviewQuery.refetch();
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  const handleCancelReview = async () => {
    if (!review) return;
    setSaving(true);
    setSavingAction("cancel");
    try {
      await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        cancel: true,
      });
      invalidateCommercial();
      await reviewQuery.refetch();
      onToast("Quote review cancelled.");
    } catch (err) {
      onToast(describeApiError(err, "Could not cancel quote review."));
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  const handleOpenVerificationModal = async () => {
    if (!review) return;
    setSaving(true);
    setSavingAction("verify_check");
    try {
      let targetRevision = review.revision;
      if (hasUnsavedDetails) {
        const nextRev = await persistBuyerAndTermsDetails(true);
        if (nextRev !== null) targetRevision = nextRev;
      }
      const prep = await prepareQuoteConfirmation(workspaceId, review.id, {
        expectedRevision: targetRevision,
        audience,
        acknowledgeUnresolvedExclusions: ackExclusions || review.lines.every((l) => !l.excluded || l.excludedAcknowledged),
      });
      setConfirmationChallenge(prep);
      setConfirmChecked(false);
      setConfirmIdempotencyKey(`qdraft_${prep.challengeId}`);
    } catch (err) {
      onToast(describeApiError(err, "Cannot prepare confirmation yet — review blocking items or refreshed prices."));
      void reviewQuery.refetch();
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  const handleConfirmGenerateDraft = async () => {
    if (!confirmationChallenge || !confirmChecked || !confirmIdempotencyKey) return;
    setConfirming(true);
    const challenge = confirmationChallenge;
    try {
      const res = await confirmQuoteDraft(workspaceId, challenge.reviewId, {
        challengeId: challenge.challengeId,
        expectedRevision: challenge.expectedRevision,
        snapshotDigest: challenge.snapshotDigest,
        idempotencyKey: confirmIdempotencyKey,
        audience,
      });
      setConfirmationChallenge(null);
      setConfirmChecked(false);
      invalidateCommercial();
      await reviewQuery.refetch();
      onDraftCreated?.(res.draft);
      onToast(
        res.draft.pdfStatus === "failed"
          ? `Quotation ${res.draft.draftCode} saved, but PDF rendering failed — click Retry PDF.`
          : res.draft.approvalStatus === "pending_approval"
            ? `Quotation ${res.draft.draftCode} PDF ready and sent to the Manager Approval queue.`
            : `Quotation ${res.draft.draftCode} PDF generated and ready to download.`
      );
    } catch (err) {
      setConfirmationChallenge(null);
      onToast(describeApiError(err, "Confirmation rejected — review updated values before retrying."));
      void reviewQuery.refetch();
    } finally {
      setConfirming(false);
    }
  };

  if (reviewQuery.isLoading) {
    return (
      <div className={styles.subViewCard} style={{ fontSize: "0.82rem" }}>
        Loading collaborative quote review worksheet…
      </div>
    );
  }

  if (!review) {
    return (
      <div className={styles.subViewCard} style={{ fontSize: "0.82rem", color: "var(--quote-conflict-fg)" }}>
        Quote review could not be loaded or is outside your authorized scope.
      </div>
    );
  }

  const blockingCount = review.unresolvedDecisions.filter((u) => u.severity === "blocking").length;
  const hasExcluded = review.lines.some((l) => l.excluded);
  const totals = review.totals;
  const cur = totals.currency ?? review.currency;

  return (
    <motion.div
      className={styles.quoteShowcaseOuter}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28 }}
    >
      <div className={styles.quoteShowcaseCard} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        {/* Header strip — working review has NO quote number until explicitly confirmed */}
        <div className={styles.quoteCardTopStrip}>
          <div className={styles.quoteIdGroup}>
            <span className={styles.quoteIdBadge}>
              Review · r{review.revision}
            </span>
            <span
              className={
                review.status === "DRAFT_CREATED"
                  ? styles.statusPillApproved
                  : styles.statusPillPending
              }
            >
              {review.status.replace(/_/g, " ")}
            </span>
            <span style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
              {review.effectiveAudience === "internal" ? "Internal Scope" : "Buyer-Safe"}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            {editing ? (
              <input
                type="text"
                value={buyerNameDraft}
                onChange={(e) => setBuyerNameDraft(e.target.value)}
                placeholder="Buyer / Company name"
                style={{
                  padding: "4px 8px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-default)",
                  background: "var(--surface-input)",
                  color: "var(--text-primary)",
                  fontSize: "0.76rem",
                }}
              />
            ) : (
              <span style={{ fontSize: "0.76rem", fontWeight: 600 }}>
                {review.buyerName || "Buyer not set"}
              </span>
            )}
          </div>
        </div>

        {/* Unresolved / warning callout */}
        {review.unresolvedDecisions.length > 0 ? (
          <div
            style={{
              borderRadius: "10px",
              padding: "10px 12px",
              background: blockingCount > 0 ? "var(--quote-conflict-bg)" : "var(--decision-amber-bg)",
              border: `1px solid ${blockingCount > 0 ? "var(--quote-conflict-border)" : "var(--decision-amber-border)"}`,
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              fontSize: "0.76rem",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700, color: blockingCount > 0 ? "var(--quote-conflict-fg)" : "var(--decision-amber-fg)" }}>
              <AlertTriangle size={14} color={blockingCount > 0 ? "var(--quote-conflict-fg)" : "var(--decision-amber-accent)"} aria-hidden="true" />
              <span>
                {blockingCount > 0
                  ? `${blockingCount} blocking decision(s) must be resolved or excluded before generating the quotation`
                  : `${review.unresolvedDecisions.length} commercial condition(s) to verify`}
              </span>
            </div>
            {review.unresolvedDecisions.slice(0, 6).map((item, idx) => (
              <div key={`${item.lineId}-${idx}`} style={{ color: "var(--text-secondary)" }}>
                • {item.message}
              </div>
            ))}
          </div>
        ) : null}

        {/* Line items table */}
        <div className={styles.quoteItemsTableWrap}>
          {review.lines.map((line) => {
            const ed = lineEdits[line.id] ?? {
              quotedQuantity: line.quotedQuantity ?? "",
              discountPct: Number(line.discountPct ?? 0),
              excluded: line.excluded,
            };
            return (
              <div
                key={line.id}
                className={styles.quoteLineRow}
                style={{ opacity: ed.excluded ? 0.55 : 1 }}
              >
                <div className={styles.quoteLineMain}>
                  <span className={styles.quoteLineName}>
                    #{line.ordinal} {line.itemTitle || line.requirementText}
                  </span>
                  <span className={styles.quoteLineSource}>
                    {line.itemCode ? `${line.itemCode} · ` : ""}
                    {line.unitPrice
                      ? `${formatCurrencyAmount(line.unitPrice, line.currency)} (${(line.billingBasis ?? "per unit").replace(/_/g, " ")})`
                      : "Price unverified"}
                    {" · "}Stock: {line.stockStatus.replace(/_/g, " ")}
                  </span>
                  {line.gapReason ? (
                    <span style={{ fontSize: "0.71rem", color: "var(--decision-amber-fg)" }}>{line.gapReason}</span>
                  ) : null}
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "8px", flexWrap: "wrap", flexShrink: 0, maxWidth: "100%" }}>
                  {editing ? (
                    <>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Quantity for line ${line.ordinal}`}
                        value={ed.quotedQuantity}
                        onChange={(e) =>
                          setLineEdits((prev) => ({
                            ...prev,
                            [line.id]: { ...ed, quotedQuantity: e.target.value },
                          }))
                        }
                        style={{
                          width: "66px",
                          padding: "3px 6px",
                          borderRadius: "6px",
                          border: "1px solid var(--border-default)",
                          background: "var(--surface-input)",
                          color: "var(--text-primary)",
                          fontFamily: "var(--font-mono)",
                          fontSize: "0.76rem",
                        }}
                      />
                      <label style={{ display: "inline-flex", alignItems: "center", gap: "3px", fontSize: "0.72rem" }}>
                        Disc%
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={0.5}
                          value={ed.discountPct}
                          onChange={(e) =>
                            setLineEdits((prev) => ({
                              ...prev,
                              [line.id]: { ...ed, discountPct: Number(e.target.value) || 0 },
                            }))
                          }
                          style={{
                            width: "52px",
                            padding: "3px 5px",
                            borderRadius: "6px",
                            border: "1px solid var(--border-default)",
                            background: "var(--surface-input)",
                            color: "var(--text-primary)",
                            fontSize: "0.74rem",
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setLineEdits((prev) => ({
                            ...prev,
                            [line.id]: { ...ed, excluded: !ed.excluded },
                          }))
                        }
                        style={{
                          padding: "3px 8px",
                          borderRadius: "6px",
                          border: "1px solid var(--border-default)",
                          background: ed.excluded ? "var(--quote-conflict-bg)" : "transparent",
                          color: ed.excluded ? "var(--quote-conflict-fg)" : "var(--text-primary)",
                          fontSize: "0.71rem",
                          cursor: "pointer",
                        }}
                      >
                        {ed.excluded ? "Excluded" : "Exclude"}
                      </button>
                    </>
                  ) : (
                    <span className={styles.qtyValueMono}>
                      {line.excluded ? "Excluded" : `×${line.quotedQuantity ?? "—"}`}
                    </span>
                  )}

                  {line.entityId && !line.excluded ? (
                    <button
                      type="button"
                      onClick={() =>
                        setStockEntityId({
                          entityId: line.entityId!,
                          qty: line.quotedQuantity ?? line.requestedQuantity,
                        })
                      }
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "3px",
                        padding: "3px 7px",
                        borderRadius: "6px",
                        border: "1px solid var(--border-subtle)",
                        background: "transparent",
                        fontSize: "0.7rem",
                        cursor: "pointer",
                      }}
                    >
                      <PackageCheck size={11} aria-hidden="true" />
                      <span>Stock</span>
                    </button>
                  ) : null}

                  {line.priceEvidenceId && onInspectEvidence ? (
                    <button
                      type="button"
                      onClick={() => onInspectEvidence(line.priceEvidenceId!)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "3px",
                        padding: "3px 7px",
                        borderRadius: "6px",
                        border: "none",
                        background: "var(--evidence-bg)",
                        color: "var(--evidence-fg)",
                        fontSize: "0.7rem",
                        cursor: "pointer",
                      }}
                    >
                      <FileCheck2 size={11} aria-hidden="true" />
                      <span>Proof</span>
                    </button>
                  ) : null}

                  <span className={styles.lineTotalValue} style={{ minWidth: "96px" }}>
                    {line.excluded ? "—" : formatCurrencyAmount(line.lineSubtotal, line.currency)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Inline Reusable Stock Decision Card */}
        {stockEntityId ? (
          <StockDecisionCard
            userId={userId}
            workspaceId={workspaceId}
            entityId={stockEntityId.entityId}
            requestedQuantity={stockEntityId.qty}
            audience={audience}
            threadId={review.threadId}
            onUpdated={() => invalidateCommercial()}
            onShortfallAction={(opt) => onToast(`Noted shortfall choice: ${opt}`)}
            onClose={() => setStockEntityId(null)}
            onToast={onToast}
          />
        ) : null}

        {/* Inline Buyer & Quotation Details Form (prompts cleanly for missing buyer/terms info right in chatbox) */}
        {review.status !== "CANCELLED" ? (
          <div
            data-testid="quote-missing-details-panel"
            style={{
              width: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              borderRadius: "12px",
              border: !review.buyerName?.trim()
                ? "1px solid var(--selected-violet-border)"
                : "1px solid var(--border-default)",
              background: "var(--surface-sheet-muted)",
              padding: "12px 14px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              fontSize: "0.74rem",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
              <div>
                <div style={{ fontWeight: 700, color: "var(--text-primary)" }}>
                  {review.buyerName?.trim()
                    ? `Buyer: ${review.buyerName.trim()}${buyerContactDraft.trim() ? ` · Attn: ${buyerContactDraft.trim()}` : ""}`
                    : "Add Buyer & Quotation Details (for clean PDF header)"}
                </div>
                {!review.buyerName?.trim() ? (
                  <div style={{ fontSize: "0.69rem", color: "var(--text-tertiary)" }}>
                    Fill in buyer name, contact, address, or commercial terms so your quotation PDF is complete. Leave optional fields blank to omit them cleanly.
                  </div>
                ) : null}
                {missingFields.length > 0 ? (
                  <div
                    data-testid="quote-missing-fields-summary"
                    style={{ marginTop: "4px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px" }}
                  >
                    <span style={{ fontSize: "0.68rem", fontWeight: 600, color: "var(--decision-amber-fg)" }}>
                      Missing for a complete PDF:
                    </span>
                    {missingFields.map((f) => (
                      <span
                        key={f}
                        style={{
                          fontSize: "0.66rem",
                          padding: "1px 7px",
                          borderRadius: "999px",
                          background: "var(--decision-amber-bg)",
                          color: "var(--decision-amber-fg)",
                          border: "1px solid var(--decision-amber-border)",
                        }}
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div style={{ marginTop: "4px", fontSize: "0.68rem", color: "var(--quote-approved-fg)", fontWeight: 600 }}>
                    All key buyer &amp; quotation details are filled in.
                  </div>
                )}
                {missingSellerFields.length > 0 ? (
                  <div style={{ marginTop: "4px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px" }}>
                    <span style={{ fontSize: "0.68rem", fontWeight: 600, color: "var(--selected-violet-fg)" }}>
                      Missing in Company Info:
                    </span>
                    {missingSellerFields.map((sf) => (
                      <span
                        key={sf}
                        style={{
                          fontSize: "0.66rem",
                          padding: "1px 7px",
                          borderRadius: "999px",
                          background: "var(--selected-violet-bg)",
                          color: "var(--selected-violet-fg)",
                          border: "1px solid var(--selected-violet-border)",
                        }}
                      >
                        {sf}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setDetailsExpanded((v) => !v)}
                className={styles.composerToolBtn}
                style={{ fontSize: "0.7rem", padding: "3px 9px" }}
              >
                <span>{detailsExpanded ? "Hide fields" : "Edit buyer & terms"}</span>
                {detailsExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            </div>

            {savingDetails && !loadingPreview && savingAction !== "verify_check" ? (
              <ProxiPilotThinkingLoader
                variant="compact"
                label="Saving buyer & quotation details…"
                sublabel="Updating buyer, shipping, terms & signatory fields"
              />
            ) : detailsSavedBadge && !hasUnsavedDetails ? (
              <div style={{ fontSize: "0.69rem", color: "var(--quote-approved-fg)", fontWeight: 600 }}>
                ✓ Quotation details saved to this review.
              </div>
            ) : null}

            {detailsExpanded ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "2px", minWidth: 0, width: "100%", boxSizing: "border-box" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: "10px", minWidth: 0, width: "100%" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Buyer / Company Name</span>
                    <input
                      type="text"
                      value={buyerNameDraft}
                      onChange={(e) => setBuyerNameDraft(e.target.value)}
                      placeholder="e.g. Bharat Hospitality Pvt. Ltd."
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Contact Person (Attn)</span>
                    <input
                      type="text"
                      value={buyerContactDraft}
                      onChange={(e) => setBuyerContactDraft(e.target.value)}
                      placeholder="e.g. Rajesh Sharma"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Buyer Email</span>
                    <input
                      type="email"
                      value={buyerEmailDraft}
                      onChange={(e) => setBuyerEmailDraft(e.target.value)}
                      placeholder="procurement@buyer.com"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Buyer Phone</span>
                    <input
                      type="tel"
                      value={buyerPhoneDraft}
                      onChange={(e) => setBuyerPhoneDraft(e.target.value)}
                      placeholder="+91 98200 11223"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Buyer Tax ID / GSTIN (Optional)</span>
                    <input
                      type="text"
                      value={buyerTaxIdDraft}
                      onChange={(e) => setBuyerTaxIdDraft(e.target.value)}
                      placeholder="e.g. 27AABCB9012M1Z5"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Validity (Days)</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={validityDaysDraft}
                      onChange={(e) => setValidityDaysDraft(e.target.value)}
                      placeholder="15"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: "10px", minWidth: 0, width: "100%" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Buyer Address</span>
                    <input
                      type="text"
                      value={buyerAddressDraft}
                      onChange={(e) => setBuyerAddressDraft(e.target.value)}
                      placeholder="Street / Suite / Floor"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>City, State &amp; ZIP / PIN</span>
                    <input
                      type="text"
                      value={buyerCityStateDraft}
                      onChange={(e) => setBuyerCityStateDraft(e.target.value)}
                      placeholder="e.g. Mumbai, MH 400051"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Country (Optional)</span>
                    <input
                      type="text"
                      value={buyerCountryDraft}
                      onChange={(e) => setBuyerCountryDraft(e.target.value)}
                      placeholder="e.g. India"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: "10px", minWidth: 0, width: "100%" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Ship-To / Delivery Recipient (If different)</span>
                    <input
                      type="text"
                      value={shipToNameDraft}
                      onChange={(e) => setShipToNameDraft(e.target.value)}
                      placeholder="e.g. Chakan Plant Warehouse"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Ship-To Address (If different)</span>
                    <input
                      type="text"
                      value={shipToAddressDraft}
                      onChange={(e) => setShipToAddressDraft(e.target.value)}
                      placeholder="Plot / Gate / Delivery address"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: "10px", minWidth: 0, width: "100%" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Payment Terms (Optional)</span>
                    <input
                      type="text"
                      value={paymentTermsDraft}
                      onChange={(e) => setPaymentTermsDraft(e.target.value)}
                      placeholder="e.g. 50% advance, 50% prior to dispatch"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                    <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Delivery Terms (Optional)</span>
                    <input
                      type="text"
                      value={deliveryTermsDraft}
                      onChange={(e) => setDeliveryTermsDraft(e.target.value)}
                      placeholder="e.g. 7–10 business days"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                        height: "34px",
                        padding: "0 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--border-default)",
                        background: "var(--surface-input)",
                        color: "var(--text-primary)",
                        fontSize: "0.75rem",
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: "10px", minWidth: 0, width: "100%" }}>
                  {(
                    [
                      { label: "Project / Subject (Optional)", value: projectTitleDraft, set: setProjectTitleDraft, placeholder: "e.g. Washroom fit-out – Tower B" },
                      { label: "Buyer Reference / RFQ No. (Optional)", value: referenceNumberDraft, set: setReferenceNumberDraft, placeholder: "e.g. PO-RFQ-2026-118" },
                      { label: "Warranty / SLA (Optional)", value: warrantyTermsDraft, set: setWarrantyTermsDraft, placeholder: "e.g. 12 months manufacturing warranty" },
                      { label: "Signatory Name", value: signatoryNameDraft, set: setSignatoryNameDraft, placeholder: "e.g. Anmol Ratan Sinha" },
                      { label: "Signatory Title (Optional)", value: signatoryTitleDraft, set: setSignatoryTitleDraft, placeholder: "e.g. Sales Manager" },
                    ] as const
                  ).map((f) => (
                    <label key={f.label} style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                      <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>{f.label}</span>
                      <input
                        type="text"
                        value={f.value}
                        onChange={(e) => f.set(e.target.value)}
                        placeholder={f.placeholder}
                        style={{
                          width: "100%",
                          minWidth: 0,
                          boxSizing: "border-box",
                          height: "34px",
                          padding: "0 10px",
                          borderRadius: "8px",
                          border: "1px solid var(--border-default)",
                          background: "var(--surface-input)",
                          color: "var(--text-primary)",
                          fontSize: "0.75rem",
                        }}
                      />
                    </label>
                  ))}
                </div>

                <label style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, width: "100%" }}>
                  <span style={{ fontSize: "0.69rem", fontWeight: 600, color: "var(--text-secondary)" }}>Additional Notes (Optional)</span>
                  <textarea
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    placeholder="e.g. Prices exclude installation. Freight extra at actuals."
                    rows={2}
                    style={{
                      width: "100%",
                      minWidth: 0,
                      boxSizing: "border-box",
                      padding: "8px 10px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-default)",
                      background: "var(--surface-input)",
                      color: "var(--text-primary)",
                      fontSize: "0.75rem",
                      resize: "vertical",
                    }}
                  />
                </label>

                {hasUnsavedDetails ? (
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      disabled={savingDetails}
                      onClick={() => void persistBuyerAndTermsDetails(false)}
                      className={styles.sendActionBtn}
                      style={{ fontSize: "0.72rem", padding: "5px 12px" }}
                    >
                      {savingDetails ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} aria-hidden="true" />}
                      <span>{savingDetails ? "Saving…" : "Save details"}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Conditional Seller Logo Strip (Section 6: only prompt when absent & not skipped) */}
        {sellerLogo ? (
          <div
            data-testid="seller-logo-section"
            style={{
              width: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              borderRadius: "12px",
              border: "1px solid var(--border-subtle)",
              background: "var(--surface-sheet-muted, #f8fafc)",
              padding: "12px 14px",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              fontSize: "0.74rem",
            }}
          >
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleUploadLogoFile(f);
              }}
            />
            {sellerLogo.status === "present" && sellerLogo.logo ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={sellerLogo.logo.dataUri}
                    alt="Workspace seller logo"
                    style={{ maxHeight: "28px", maxWidth: "96px", objectFit: "contain", borderRadius: "4px", background: "#fff", padding: "2px 4px", border: "1px solid var(--border-subtle)" }}
                  />
                  <div>
                    <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>Company logo on file</div>
                    <div style={{ fontSize: "0.69rem", color: "var(--text-tertiary)" }}>
                      Will appear automatically on your quotation PDF ({sellerLogo.logo.widthPx}×{sellerLogo.logo.heightPx}px)
                    </div>
                  </div>
                </div>
                {canUpdateWorkspace ? (
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <button
                      type="button"
                      disabled={logoBusy}
                      onClick={() => logoInputRef.current?.click()}
                      className={styles.composerToolBtn}
                      style={{ fontSize: "0.7rem", padding: "3px 8px" }}
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      disabled={logoBusy}
                      onClick={() => void handleRemoveLogo()}
                      className={styles.composerToolBtn}
                      style={{ fontSize: "0.7rem", padding: "3px 8px", color: "var(--quote-conflict-fg)" }}
                    >
                      <Trash2 size={11} aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : sellerLogo.status === "absent" && (!review.sellerLogoSkipped || showLogoUploaderOverride) ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>Add company logo for your quotation PDF (optional)</div>
                  <div style={{ fontSize: "0.7rem", color: "var(--text-tertiary)" }}>
                    PNG, JPEG, or WebP up to 2 MB · stored privately for your workspace.
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  {canUpdateWorkspace ? (
                    <button
                      type="button"
                      disabled={logoBusy}
                      onClick={() => logoInputRef.current?.click()}
                      data-testid="upload-seller-logo-btn"
                      className={styles.sendActionBtn}
                      style={{ fontSize: "0.72rem", padding: "5px 10px" }}
                    >
                      {logoBusy ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={12} aria-hidden="true" />}
                      <span>Upload logo</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={logoBusy}
                    onClick={() => void handleSkipLogo()}
                    data-testid="skip-seller-logo-btn"
                    className={styles.composerToolBtn}
                    style={{ fontSize: "0.72rem", padding: "5px 10px" }}
                  >
                    Continue without logo
                  </button>
                </div>
              </div>
            ) : sellerLogo.status === "absent" && review.sellerLogoSkipped ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                <span style={{ color: "var(--text-secondary)" }}>
                  Seller logo skipped — PDF will use a clean typographic company header.
                </span>
                {canUpdateWorkspace ? (
                  <button
                    type="button"
                    onClick={() => setShowLogoUploaderOverride(true)}
                    className={styles.composerToolBtn}
                    style={{ fontSize: "0.7rem", padding: "2px 8px" }}
                  >
                    Add logo instead
                  </button>
                ) : null}
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", color: "var(--decision-amber-fg)" }}>
                <span>Could not check company logo right now ({sellerLogo.message || "temporary storage issue"}). PDF can still generate with a typographic header.</span>
                <button
                  type="button"
                  onClick={() => void loadLogo()}
                  className={styles.composerToolBtn}
                  style={{ fontSize: "0.7rem", padding: "3px 8px" }}
                >
                  <RefreshCw size={11} aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            )}
            {logoError ? <div style={{ color: "var(--quote-conflict-fg)", fontSize: "0.71rem" }}>{logoError}</div> : null}
          </div>
        ) : null}

        {/* 20-Template Selector & Lightweight HTML Preview (Section 8) */}
        {templateCatalog ? (
          <div
            data-testid="quote-template-selector"
            style={{
              width: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              borderRadius: "12px",
              border: "1px solid var(--border-subtle)",
              background: "var(--surface-sheet-muted, #f8fafc)",
              padding: "12px 14px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              fontSize: "0.74rem",
            }}
          >
            {(() => {
              const activeTemplateId = review.templateId ?? templateCatalog.selectedId;
              const activeDef =
                templateCatalog.gallery.find((t) => t.id === activeTemplateId) ??
                templateCatalog.gallery[0];
              const altDefs = templateCatalog.alternatives
                .map((id) => templateCatalog.gallery.find((t) => t.id === id))
                .filter((t): t is NonNullable<typeof t> => Boolean(t && t.id !== activeTemplateId));
              return (
                <>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" }}>
                      <LayoutTemplate size={14} color="var(--selected-violet-accent)" aria-hidden="true" />
                      <span style={{ fontWeight: 700, color: "var(--text-primary)" }}>
                        PDF Layout: {activeDef?.name ?? activeTemplateId}
                      </span>
                      <span
                        style={{
                          fontSize: "0.67rem",
                          padding: "1px 6px",
                          borderRadius: "999px",
                          background: "var(--selected-violet-bg)",
                          color: "var(--selected-violet-fg)",
                          fontWeight: 600,
                        }}
                      >
                        {activeDef?.orientation === "landscape" ? "A4 Landscape" : "A4 Portrait"}
                      </span>
                      {activeTemplateId === templateCatalog.selectedId ? (
                        <span style={{ fontSize: "0.68rem", color: "var(--quote-approved-fg)", fontWeight: 600 }}>Recommended</span>
                      ) : null}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <button
                        type="button"
                        disabled={loadingPreview}
                        onClick={() => void handleOpenPreview()}
                        data-testid="quote-template-preview-btn"
                        className={styles.composerToolBtn}
                        style={{ fontSize: "0.71rem", padding: "3px 9px" }}
                      >
                        {loadingPreview ? <Loader2 size={11} className="animate-spin" /> : <Eye size={11} aria-hidden="true" />}
                        <span>Preview</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setGalleryOpen((o) => !o)}
                        data-testid="quote-template-gallery-toggle"
                        className={styles.composerToolBtn}
                        style={{ fontSize: "0.71rem", padding: "3px 9px" }}
                      >
                        <span>All {templateCatalog.gallery.length} templates</span>
                        {galleryOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    </div>
                  </div>

                  {templateCatalog.reason ? (
                    <div style={{ fontSize: "0.7rem", color: "var(--text-tertiary)" }}>
                      {templateCatalog.reason}
                    </div>
                  ) : null}

                  {altDefs.length > 0 ? (
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "0.69rem", color: "var(--text-tertiary)" }}>Quick alternatives:</span>
                      {altDefs.slice(0, 2).map((alt) => (
                        <button
                          key={alt.id}
                          type="button"
                          disabled={!alt.compatible || switchingTemplateId !== null}
                          onClick={() => void handleSelectTemplate(alt.id)}
                          className={styles.composerToolBtn}
                          style={{ fontSize: "0.7rem", padding: "2px 8px" }}
                        >
                          {switchingTemplateId === alt.id ? "Applying…" : alt.name}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {switchingTemplateId ? (
                    <ProxiPilotThinkingLoader
                      variant="compact"
                      label={`Applying ${templateCatalog.gallery.find((t) => t.id === switchingTemplateId)?.name ?? "selected"} layout…`}
                      sublabel="Updating layout & quotation template"
                    />
                  ) : loadingPreview ? (
                    <ProxiPilotThinkingLoader
                      variant="compact"
                      label="Preparing live quotation preview…"
                      sublabel="Rendering layout with your latest saved details"
                    />
                  ) : null}

                  {galleryOpen ? (
                    <div
                      data-testid="quote-template-gallery"
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 215px), 1fr))",
                        gap: "8px",
                        marginTop: "4px",
                        maxHeight: "300px",
                        overflowY: "auto",
                        paddingRight: "2px",
                        minWidth: 0,
                        width: "100%",
                        boxSizing: "border-box",
                      }}
                    >
                      {templateCatalog.gallery.map((tpl) => {
                        const isSelected = tpl.id === activeTemplateId;
                        const isSwitchingThis = switchingTemplateId === tpl.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            disabled={!tpl.compatible || switchingTemplateId !== null}
                            onClick={() => void handleSelectTemplate(tpl.id)}
                            title={tpl.compatible ? `${tpl.bestFit} — ${tpl.composition}` : tpl.incompatibilityReason || "Not compatible with this quote"}
                            style={{
                              minWidth: 0,
                              width: "100%",
                              boxSizing: "border-box",
                              textAlign: "left",
                              padding: "9px 10px",
                              borderRadius: "9px",
                              border: isSwitchingThis || isSelected ? "1.5px solid var(--selected-violet-accent)" : "1px solid var(--border-default)",
                              background: isSwitchingThis || isSelected ? "var(--selected-violet-bg)" : "var(--surface-tile)",
                              opacity: tpl.compatible ? 1 : 0.48,
                              cursor: tpl.compatible ? "pointer" : "not-allowed",
                              display: "flex",
                              flexDirection: "column",
                              gap: "3px",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", minWidth: 0 }}>
                              <span style={{ fontWeight: 700, fontSize: "0.72rem", color: "var(--text-primary)", minWidth: 0 }}>
                                {tpl.name}
                              </span>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: "3px", flexShrink: 0, fontSize: "0.62rem", color: isSwitchingThis ? "var(--selected-violet-fg)" : "var(--text-tertiary)", textTransform: "uppercase" }}>
                                {isSwitchingThis ? <Loader2 size={10} className="animate-spin" aria-hidden="true" /> : null}
                                {isSwitchingThis ? "Applying" : tpl.orientation === "landscape" ? "Land" : "Port"}
                              </span>
                            </div>
                            <span style={{ fontSize: "0.67rem", color: "var(--text-secondary)", lineHeight: 1.3 }}>
                              {tpl.compatible ? tpl.bestFit : tpl.incompatibilityReason || "Requires additional fields"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              );
            })()}
          </div>
        ) : null}

        {/* Server-Computed Totals (Never invented tax or currency; shows Gross, Discount, Net Subtotal, Tax) */}
        <div className={styles.quoteSummaryFooter}>
          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
            <span className={styles.taxNoteMeta}>
              {totals.discountTotal && Number(totals.discountTotal) > 0 && totals.grossSubtotal
                ? `Gross ${formatCurrencyAmount(totals.grossSubtotal, cur)} − Discount ${formatCurrencyAmount(totals.discountTotal, cur)} = Net ${formatCurrencyAmount(totals.subtotal, cur)}`
                : `Subtotal ${formatCurrencyAmount(totals.subtotal, cur)}`}
              {" · "}
              {totals.taxConfirmed
                ? `${totals.taxLabel} (${formatCurrencyAmount(totals.taxAmount, cur)})`
                : `${totals.taxLabel || "Tax unconfirmed"} — configure in Tax & GST`}
            </span>
            {hasExcluded ? (
              <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                <input
                  type="checkbox"
                  checked={ackExclusions}
                  onChange={(e) => setAckExclusions(e.target.checked)}
                />
                Acknowledge excluded line(s) are omitted from quotation totals
              </label>
            ) : null}
          </div>

          <div className={styles.grandTotalBlock}>
            <span className={styles.grandTotalLabel}>
              {totals.taxConfirmed ? "Total" : "Subtotal (Tax unconfirmed)"}
            </span>
            <span className={styles.grandTotalNumber}>
              {formatCurrencyAmount(totals.grandTotal ?? totals.subtotal, cur)}
            </span>
          </div>
        </div>

        {/* Action Toolbar — NO auto-generation, explicit human verification step */}
        {review.status !== "CANCELLED" ? (
          <div style={{ width: "100%", minWidth: 0, boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "8px", paddingTop: "8px", borderTop: "1px solid var(--border-subtle)" }}>
            {savingAction === "verify_check" ? (
              <ProxiPilotThinkingLoader
                variant="compact"
                label="Verifying latest prices, stock & tax rules…"
                sublabel="Preparing snapshot for final confirmation"
              />
            ) : savingAction === "line_edits" ? (
              <ProxiPilotThinkingLoader
                variant="compact"
                label="Updating quotation items…"
                sublabel="Recalculating totals from verified pricing"
              />
            ) : null}
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "8px" }}>
              {readOnly ? (
                <span style={{ fontSize: "0.72rem", color: "var(--text-tertiary)", fontWeight: 500 }}>
                  Read-only teammate review — only the creator can edit or generate this quotation.
                </span>
              ) : (
              <>
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {editing ? (
                  <>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveEdits()}
                      className={styles.sendActionBtn}
                    >
                      {savingAction === "line_edits" ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Save size={13} aria-hidden="true" />}
                      <span>{savingAction === "line_edits" ? "Saving…" : "Save Changes"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setEditing(false)}
                      className={styles.composerToolBtn}
                    >
                      <span>Discard</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className={styles.composerToolBtn}
                    >
                      <Edit3 size={13} aria-hidden="true" />
                      <span>Edit Review</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleCancelReview()}
                      className={styles.composerToolBtn}
                    >
                      {savingAction === "cancel" ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <X size={13} aria-hidden="true" />}
                      <span>{savingAction === "cancel" ? "Cancelling…" : "Cancel Review"}</span>
                    </button>
                  </>
                )}
              </div>

              {canGenerateDraft && !editing ? (
                <button
                  type="button"
                  disabled={saving || blockingCount > 0}
                  onClick={() => void handleOpenVerificationModal()}
                  className={styles.sendActionBtn}
                  style={blockingCount > 0 ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
                >
                  {savingAction === "verify_check" ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <ShieldCheck size={14} aria-hidden="true" />}
                  <span>{savingAction === "verify_check" ? "Verifying Snapshot…" : "Verify & Generate Quote PDF"}</span>
                </button>
              ) : null}
              </>
              )}
            </div>
          </div>
        ) : null}

        {/* Committed Immutable Draft Versions (with permission-checked DRAFT PDF download) */}
        {review.drafts.length > 0 ? (
          <div style={{ width: "100%", minWidth: 0, boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "6px", paddingTop: "8px", borderTop: "1px solid var(--border-subtle)" }}>
            <span style={{ fontSize: "0.74rem", fontWeight: 700, color: "var(--text-secondary)" }}>
              Generated Quotations ({review.drafts.length})
            </span>
            {review.drafts.map((draft) => (
              <div
                key={draft.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "8px",
                  padding: "8px 10px",
                  borderRadius: "10px",
                  background: "var(--surface-sheet-muted, #f8fafc)",
                  fontSize: "0.76rem",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className={styles.quoteIdBadge}>{draft.draftCode}</span>
                  <span
                    className={
                      draft.approvalStatus === "approved" || draft.approvalStatus === "not_required"
                        ? styles.statusPillApproved
                        : styles.statusPillPending
                    }
                  >
                    {formatApprovalBadge(draft.approvalStatus)}
                  </span>
                  <span style={{ color: "var(--text-tertiary)", fontFamily: "var(--font-mono)", fontSize: "0.7rem" }}>
                    sha:{draft.snapshotDigest.slice(0, 10)}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  {draft.pdfStatus === "failed" ? (
                    <button
                      type="button"
                      disabled={retryingPdfDraftId === draft.id}
                      onClick={() => void handleRetryDraftPdf(draft.id)}
                      className={styles.composerToolBtn}
                      style={{ fontSize: "0.72rem", color: "var(--quote-conflict-fg)" }}
                    >
                      <RefreshCw size={12} className={retryingPdfDraftId === draft.id ? "animate-spin" : ""} aria-hidden="true" />
                      <span>{retryingPdfDraftId === draft.id ? "Retrying…" : "Retry PDF"}</span>
                    </button>
                  ) : (
                    <a
                      href={getQuoteDraftPdfUrl(workspaceId, draft.id, audience)}
                      download
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "5px 12px",
                        borderRadius: "8px",
                        background: "var(--surface-btn-primary)",
                        color: "var(--surface-btn-primary-fg)",
                        border: "1px solid var(--border-strong)",
                        textDecoration: "none",
                        fontSize: "0.74rem",
                        fontWeight: 600,
                      }}
                    >
                      <Download size={12} aria-hidden="true" />
                      <span>Download Quotation PDF</span>
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Mandatory Explicit Human Verification Modal (Portal to document.body so header & sidebars are blurred/dimmed behind backdrop) */}
      {confirmationChallenge && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Verify and Generate Quotation"
              onClick={(e) => {
                if (e.target === e.currentTarget && !confirming) {
                  setConfirmationChallenge(null);
                }
              }}
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 9999,
                background: "rgba(15, 23, 42, 0.68)",
                backdropFilter: "blur(6px)",
                WebkitBackdropFilter: "blur(6px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "16px",
              }}
            >
              <div
                style={{
                  width: "100%",
                  maxWidth: "560px",
                  maxHeight: "90vh",
                  overflowY: "auto",
                  borderRadius: "18px",
                  background: "var(--surface-card-elevated)",
                  border: "1px solid var(--border-default)",
                  boxShadow: "0 24px 64px rgba(15, 23, 42, 0.35)",
                  padding: "20px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                  fontSize: "0.82rem",
                  color: "var(--text-primary)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700, fontSize: "0.96rem" }}>
                    <ShieldAlert size={18} color="var(--selected-violet-accent)" aria-hidden="true" />
                    <span>Verify &amp; Confirm Quotation</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmationChallenge(null)}
                    aria-label="Close confirmation dialog"
                    style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", borderRadius: "6px" }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <div style={{ fontSize: "0.76rem", color: "var(--text-secondary)" }}>
                  Review this server snapshot before generating the final quotation PDF. Generating the quotation does{" "}
                  <strong>not</strong> send it to a buyer, reserve stock, or place an order.
                </div>

                <div
                  style={{
                    borderRadius: "10px",
                    background: "var(--surface-sheet-muted, #f8fafc)",
                    padding: "10px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                    fontSize: "0.76rem",
                  }}
                >
                  <div>
                    <strong>Buyer:</strong> {confirmationChallenge.snapshot.buyerName || "Not set (omitted from PDF)"} ·{" "}
                    <strong>Scope:</strong> {confirmationChallenge.snapshot.effectiveAudience}
                  </div>
                  <div>
                    <strong>Included Lines:</strong> {confirmationChallenge.snapshot.includedLines.length} ·{" "}
                    <strong>Excluded Lines:</strong> {confirmationChallenge.snapshot.excludedLines.length}
                  </div>
                  <div>
                    <strong>Subtotal:</strong>{" "}
                    {formatCurrencyAmount(
                      confirmationChallenge.snapshot.totals.subtotal,
                      confirmationChallenge.snapshot.currency
                    )}{" "}
                    · <strong>Tax:</strong>{" "}
                    {confirmationChallenge.snapshot.totals.taxConfirmed
                      ? `${confirmationChallenge.snapshot.totals.taxLabel} (${formatCurrencyAmount(
                          confirmationChallenge.snapshot.totals.taxAmount,
                          confirmationChallenge.snapshot.currency
                        )})`
                      : "Tax unconfirmed"}
                  </div>
                  <div>
                    <strong>Grand Total:</strong>{" "}
                    {formatCurrencyAmount(
                      confirmationChallenge.snapshot.totals.grandTotal ?? confirmationChallenge.snapshot.totals.subtotal,
                      confirmationChallenge.snapshot.currency
                    )}
                  </div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--text-tertiary)" }}>
                    Revision r{confirmationChallenge.expectedRevision} · Digest {confirmationChallenge.snapshotDigest.slice(0, 16)}
                  </div>
                </div>

                {missingFields.length > 0 ? (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "var(--decision-amber-bg)",
                      border: "1px solid var(--decision-amber-border)",
                      color: "var(--decision-amber-fg)",
                      fontSize: "0.73rem",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                    }}
                  >
                    <span>
                      <strong>Optional PDF fields left blank:</strong> {missingFields.join(", ")}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmationChallenge(null);
                        setDetailsExpanded(true);
                      }}
                      className={styles.composerToolBtn}
                      style={{ fontSize: "0.7rem", padding: "2px 8px" }}
                    >
                      Fill missing info
                    </button>
                  </div>
                ) : null}

                {confirmationChallenge.approvalPolicy.required ? (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "var(--selected-violet-bg)",
                      border: "1px solid var(--selected-violet-border)",
                      color: "var(--selected-violet-fg)",
                      fontSize: "0.75rem",
                    }}
                  >
                    <strong>Manager Approval Required:</strong> {confirmationChallenge.approvalPolicy.reason}
                  </div>
                ) : null}

                {/* Deliberate unchecked confirmation — never preselected */}
                <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer", fontSize: "0.78rem" }}>
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked(e.target.checked)}
                    style={{ marginTop: "3px" }}
                  />
                  <span>
                    I have verified the items, quantities, prices, stock statuses, tax status, and omissions above, and I confirm generating the final quotation PDF.
                  </span>
                </label>

                {confirming ? (
                  <ProxiPilotThinkingLoader
                    variant="compact"
                    label="Generating your final Quotation PDF…"
                    sublabel="Locking verified snapshot & rendering clean A4 layout"
                  />
                ) : null}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", paddingTop: "6px" }}>
                  <button
                    type="button"
                    disabled={confirming}
                    onClick={() => {
                      setConfirmationChallenge(null);
                      setEditing(true);
                    }}
                    className={styles.composerToolBtn}
                  >
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    disabled={confirming}
                    onClick={() => setConfirmationChallenge(null)}
                    className={styles.composerToolBtn}
                  >
                    <span>Cancel</span>
                  </button>
                  <button
                    type="button"
                    disabled={!confirmChecked || confirming}
                    onClick={() => void handleConfirmGenerateDraft()}
                    className={styles.sendActionBtn}
                    style={!confirmChecked || confirming ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
                  >
                    {confirming ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
                    <span>{confirming ? "Generating Quote PDF…" : "Verify & Generate Quote PDF"}</span>
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* Lightweight Sandboxed HTML Template Preview Modal (Portal to document.body — dims header, left & right panels, click backdrop to close) */}
      {previewHtml && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Template Preview"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setPreviewHtml(null);
                }
              }}
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 9999,
                background: "rgba(15, 23, 42, 0.72)",
                backdropFilter: "blur(6px)",
                WebkitBackdropFilter: "blur(6px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "20px",
              }}
            >
              <div
                style={{
                  width: "100%",
                  maxWidth: previewMeta?.orientation === "landscape" ? "1080px" : "860px",
                  height: "90vh",
                  borderRadius: "16px",
                  background: "var(--surface-card-elevated)",
                  border: "1px solid var(--border-default)",
                  boxShadow: "0 24px 72px rgba(2, 6, 23, 0.45)",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  color: "var(--text-primary)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--border-subtle)",
                    fontSize: "0.82rem",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong>{previewMeta?.templateName || "Template Preview"}</strong>
                    <span style={{ fontSize: "0.7rem", padding: "2px 8px", borderRadius: "999px", background: "var(--decision-amber-bg)", color: "var(--decision-amber-fg)", border: "1px solid var(--decision-amber-border)", fontWeight: 600 }}>
                      Preview Only · No Quote Number
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewHtml(null)}
                    aria-label="Close template preview"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: "28px",
                      height: "28px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-default)",
                      background: "var(--surface-tile)",
                      color: "var(--text-primary)",
                      cursor: "pointer",
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>
                <iframe
                  title="Quotation Template Preview"
                  sandbox=""
                  srcDoc={previewHtml}
                  style={{ flex: 1, width: "100%", border: "none", background: "#f1f5f9" }}
                />
              </div>
            </div>,
            document.body
          )
        : null}
    </motion.div>
  );
}
