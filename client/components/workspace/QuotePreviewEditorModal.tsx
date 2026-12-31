"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import type { Audience } from "@/lib/conversations/api";
import {
  confirmQuoteDraft,
  getQuoteReview,
  getQuoteReviewPreview,
  getQuoteRevisionHistory,
  patchQuoteReview,
  prepareQuoteConfirmation,
  undoQuoteRevision,
  type ConfirmDraftResponse,
  type QuoteAdditionalCharge,
  type QuoteCustomField,
  type QuoteDocumentConfig,
  type QuoteHiddenSections,
  type QuoteReviewDetail,
  type QuoteRevisionHistoryEntry,
} from "@/lib/commercial/api";
import { describeApiError } from "@/lib/api/errors";

export interface QuotePreviewEditorModalProps {
  open: boolean;
  workspaceId: string;
  reviewId: string;
  audience: Audience;
  initialMode?: "preview" | "edit";
  readOnly?: boolean;
  onClose: () => void;
  onReviewSaved?: (review: QuoteReviewDetail) => void;
  onDraftConfirmed?: (draft: ConfirmDraftResponse["draft"]) => void;
  onToast?: (msg: string) => void;
}

interface EditableLine {
  key: string;
  lineId: string | null;
  entityId: string | null;
  itemKind: "product_variant" | "service_offering" | "custom_item";
  itemTitle: string;
  itemCode: string;
  description: string;
  quotedQuantity: string;
  unit: string;
  unitPrice: string;
  catalogUnitPrice: string | null;
  discountPct: string;
  hsnSacCode: string;
  stockStatus: string;
  deleted: boolean;
  isNew: boolean;
}

const STOCK_OPTIONS = [
  { value: "unknown", label: "—" },
  { value: "verified_sufficient", label: "In Stock" },
  { value: "insufficient", label: "Partial Stock" },
  { value: "on_hand_only", label: "On Hand" },
  { value: "stale", label: "Stock Re-check" },
];

const SECTION_ITEMS: Array<{ key: keyof QuoteHiddenSections; label: string }> = [
  { key: "sellerHeader", label: "Seller Header & Contact" },
  { key: "buyerBlock", label: "Buyer / Client Details" },
  { key: "shipTo", label: "Ship-To / Delivery Address" },
  { key: "greeting", label: "Greeting & Intro Letter" },
  { key: "skuCodes", label: "Product SKU / Item Codes" },
  { key: "stockColumn", label: "Stock Status Column" },
  { key: "discountColumn", label: "Per-Item Discount Column" },
  { key: "terms", label: "Terms & Conditions" },
  { key: "notes", label: "Additional Notes" },
  { key: "signatory", label: "Authorized Signatory" },
  { key: "footer", label: "Document Footer" },
];

function fmtCurrency(amount: number, currency: string): string {
  const code = (currency || "INR").toUpperCase();
  const formatted = new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  if (code === "INR") return `₹${formatted}`;
  if (code === "USD") return `$${formatted}`;
  if (code === "EUR") return `€${formatted}`;
  if (code === "GBP") return `£${formatted}`;
  return `${code} ${formatted}`;
}

function parseNum(v: string | number | null | undefined): number {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function formatDisplayDate(isoOrRaw: string | null | undefined): string {
  const raw = (isoOrRaw ?? "").trim();
  if (!raw) {
    return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date());
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(d);
}

/** Word-style transparent inline editable field that looks like document text until hovered/clicked. */
const inlineFieldCls =
  "bg-transparent border border-transparent rounded px-1 -mx-1 transition-colors " +
  "hover:border-dashed hover:border-indigo-300 hover:bg-indigo-50/40 " +
  "focus:outline-none focus:border-solid focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/15 " +
  "placeholder:text-slate-300 placeholder:italic";

function AutoGrowTextarea({
  value,
  onChange,
  placeholder,
  className = "",
  rows = 1,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  className?: string;
  rows?: number;
}) {
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={rows}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`${inlineFieldCls} resize-none overflow-hidden w-full ${className}`}
    />
  );
}

export function QuotePreviewEditorModal({
  open,
  workspaceId,
  reviewId,
  audience,
  initialMode = "preview",
  readOnly = false,
  onClose,
  onReviewSaved,
  onDraftConfirmed,
  onToast,
}: QuotePreviewEditorModalProps) {
  const [mode, setMode] = React.useState<"preview" | "edit">(initialMode);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sectionsMenuOpen, setSectionsMenuOpen] = React.useState(false);
  const [fieldMenuOpen, setFieldMenuOpen] = React.useState(false);
  const [iframeHeight, setIframeHeight] = React.useState<number>(980);
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);

  const [review, setReview] = React.useState<QuoteReviewDetail | null>(null);
  const [previewHtml, setPreviewHtml] = React.useState<string>("");
  const [templateName, setTemplateName] = React.useState<string>("");
  const [dirty, setDirty] = React.useState(false);

  // Editable document fields
  const [currency, setCurrency] = React.useState("INR");
  const [buyerName, setBuyerName] = React.useState("");
  const [buyerContactName, setBuyerContactName] = React.useState("");
  const [buyerPhone, setBuyerPhone] = React.useState("");
  const [buyerEmail, setBuyerEmail] = React.useState("");
  const [buyerTaxId, setBuyerTaxId] = React.useState("");
  const [buyerAddress, setBuyerAddress] = React.useState("");
  const [shipToName, setShipToName] = React.useState("");
  const [shipToAddress, setShipToAddress] = React.useState("");
  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [projectTitle, setProjectTitle] = React.useState("");
  const [signatoryName, setSignatoryName] = React.useState("");
  const [signatoryTitle, setSignatoryTitle] = React.useState("");

  // Seller overrides
  const [sellerName, setSellerName] = React.useState("");
  const [sellerAddress, setSellerAddress] = React.useState("");
  const [sellerEmail, setSellerEmail] = React.useState("");
  const [sellerPhone, setSellerPhone] = React.useState("");
  const [sellerWebsite, setSellerWebsite] = React.useState("");
  const [sellerTaxId, setSellerTaxId] = React.useState("");

  // Document config
  const [documentTitle, setDocumentTitle] = React.useState("COMMERCIAL QUOTATION SUMMARY");
  const [greetingText, setGreetingText] = React.useState("");
  const [quoteDate, setQuoteDate] = React.useState("");

  // Terms
  const [validityDays, setValidityDays] = React.useState("");
  const [paymentTerms, setPaymentTerms] = React.useState("");
  const [deliveryTerms, setDeliveryTerms] = React.useState("");
  const [warrantyTerms, setWarrantyTerms] = React.useState("");
  const [notes, setNotes] = React.useState("");

  // Pricing controls
  const [orderDiscountMode, setOrderDiscountMode] = React.useState<"none" | "percent" | "fixed">("none");
  const [orderDiscountValue, setOrderDiscountValue] = React.useState("0");
  const [freightMode, setFreightMode] = React.useState<"inapplicable" | "chargeable" | "included" | "waived">("inapplicable");
  const [freightAmount, setFreightAmount] = React.useState("0");
  const [freightLabel, setFreightLabel] = React.useState("Shipping / Freight");
  const [taxEnabled, setTaxEnabled] = React.useState(false);
  const [taxLabel, setTaxLabel] = React.useState("GST");
  const [taxRatePct, setTaxRatePct] = React.useState("18");
  const [taxInclusive, setTaxInclusive] = React.useState(false);

  // Lines, additional charges, custom fields, hidden sections, revision history
  const [lines, setLines] = React.useState<EditableLine[]>([]);
  const [additionalCharges, setAdditionalCharges] = React.useState<QuoteAdditionalCharge[]>([]);
  const [customFields, setCustomFields] = React.useState<QuoteCustomField[]>([]);
  const [hiddenSections, setHiddenSections] = React.useState<QuoteHiddenSections>({});
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [revisions, setRevisions] = React.useState<QuoteRevisionHistoryEntry[]>([]);
  const [undoing, setUndoing] = React.useState(false);
  const canManageAdminFields = review?.canManageAdminFields !== false;

  const hydrateFromReview = React.useCallback((rev: QuoteReviewDetail) => {
    setReview(rev);
    setCurrency(rev.totals?.currency || rev.currency || "INR");
    const bd = rev.buyerDetails ?? {};
    setBuyerName(rev.buyerName ?? "");
    setBuyerContactName(bd.contactName ?? "");
    setBuyerPhone(bd.phone ?? "");
    setBuyerEmail(bd.email ?? "");
    setBuyerTaxId(bd.taxId ?? "");
    setBuyerAddress(bd.address ?? "");
    setShipToName(bd.shipToName ?? "");
    setShipToAddress(bd.shipToAddress ?? "");
    setReferenceNumber(bd.referenceNumber ?? "");
    setProjectTitle(bd.projectTitle ?? "");
    setSignatoryName(bd.signatoryName ?? "");
    setSignatoryTitle(bd.signatoryTitle ?? "");

    const cfg: QuoteDocumentConfig = rev.terms?.documentConfig ?? {};
    const sOvr = cfg.sellerOverrides ?? {};
    setSellerName(sOvr.legalName ?? rev.sellerProfile?.legalName ?? "");
    setSellerAddress(sOvr.address ?? rev.sellerProfile?.address ?? "");
    setSellerEmail(sOvr.email ?? rev.sellerProfile?.email ?? "");
    setSellerPhone(sOvr.phone ?? rev.sellerProfile?.phone ?? "");
    setSellerWebsite(sOvr.website ?? rev.sellerProfile?.website ?? "");
    setSellerTaxId(sOvr.taxId ?? rev.sellerProfile?.taxId ?? "");

    setDocumentTitle(cfg.documentTitle || "COMMERCIAL QUOTATION SUMMARY");
    setGreetingText(
      cfg.greetingText ??
        `Thank you for your inquiry${bd.projectTitle ? ` regarding ${bd.projectTitle}` : ""}. We are pleased to submit our formal commercial quotation below.`,
    );
    setQuoteDate(cfg.quoteDate || formatDisplayDate(rev.createdAt));

    setValidityDays(rev.terms?.validityDays ? String(rev.terms.validityDays) : "");
    setPaymentTerms(rev.terms?.paymentTerms ?? "");
    setDeliveryTerms(rev.terms?.deliveryTerms ?? "");
    setWarrantyTerms(rev.terms?.warrantyTerms ?? "");
    setNotes(rev.terms?.notes ?? "");

    const od = rev.terms?.orderDiscount;
    setOrderDiscountMode(od?.mode ?? (rev.totals?.orderDiscountMode ?? "none"));
    setOrderDiscountValue(od?.value ?? rev.totals?.orderDiscountPct ?? "0");

    const fr = rev.terms?.freightCharge;
    const fm =
      fr?.mode ??
      (rev.totals?.freightMode as "inapplicable" | "chargeable" | "included" | "waived" | undefined) ??
      "inapplicable";
    setFreightMode(fm === "unresolved" ? "inapplicable" : fm);
    setFreightAmount(fr?.amount ?? rev.totals?.freightAmount ?? "0");
    setFreightLabel(fr?.label ?? rev.totals?.freightLabel ?? "Shipping / Freight");

    if (cfg.taxOverride) {
      setTaxEnabled(Boolean(cfg.taxOverride.enabled));
      setTaxLabel(cfg.taxOverride.label || "GST");
      setTaxRatePct(cfg.taxOverride.ratePct != null ? String(cfg.taxOverride.ratePct) : "18");
      setTaxInclusive(Boolean(cfg.taxOverride.inclusive));
    } else if (rev.totals?.taxConfirmed && rev.totals?.taxRate) {
      setTaxEnabled(true);
      setTaxLabel(rev.totals.taxLabel || "GST");
      const rawRateNum = parseNum(rev.totals.taxRate);
      setTaxRatePct(String(rawRateNum > 0 && rawRateNum <= 1 ? Math.round(rawRateNum * 10000) / 100 : rawRateNum));
      setTaxInclusive(Boolean(rev.totals.taxInclusive));
    } else {
      setTaxEnabled(false);
      setTaxLabel("GST");
      setTaxRatePct("18");
      setTaxInclusive(false);
    }

    setCustomFields(Array.isArray(cfg.customFields) ? cfg.customFields : []);
    setHiddenSections(cfg.hiddenSections ?? {});
    setAdditionalCharges(Array.isArray(rev.terms?.additionalCharges) ? rev.terms.additionalCharges : []);

    const activeLines = rev.lines.filter((l) => !l.excluded);
    setLines(
      activeLines.map((l) => {
        const meta = (l.metadata ?? {}) as Record<string, unknown>;
        return {
          key: l.id,
          lineId: l.id,
          entityId: l.entityId,
          itemKind:
            l.itemKind === "service_offering" || l.itemKind === "custom_item"
              ? l.itemKind
              : "product_variant",
          itemTitle: l.itemTitle || l.requirementText,
          itemCode: l.itemCode ?? "",
          description: typeof meta.manualDescription === "string" ? meta.manualDescription : "",
          quotedQuantity: (l.quotedQuantity ?? l.requestedQuantity ?? "1").replace(/\.0+$/, ""),
          unit: (l.unit || "units").replace(/^per[_\s]+/i, "").replace(/_/g, " "),
          unitPrice: l.unitPrice ? String(Number(l.unitPrice)) : "0",
          catalogUnitPrice: typeof meta.catalogUnitPrice === "string" ? meta.catalogUnitPrice : null,
          discountPct: l.discountPct ? String(Number(l.discountPct)) : "0",
          hsnSacCode: typeof meta.hsnSacCode === "string" ? meta.hsnSacCode : "",
          stockStatus: l.stockStatus || "unknown",
          deleted: false,
          isNew: false,
        };
      }),
    );
    setDirty(false);
  }, []);

  const loadRevisions = React.useCallback(async () => {
    try {
      const res = await getQuoteRevisionHistory(workspaceId, reviewId, audience);
      setRevisions(res.entries ?? []);
    } catch {
      // Non-blocking history fetch
    }
  }, [audience, reviewId, workspaceId]);

  const handleUndo = async () => {
    if (!review || readOnly || undoing) return;
    setUndoing(true);
    setError(null);
    try {
      const restored = await undoQuoteRevision(workspaceId, review.id, review.revision, audience);
      const refreshedPreview = await getQuoteReviewPreview(workspaceId, restored.id, audience);
      hydrateFromReview(restored);
      setPreviewHtml(refreshedPreview.html);
      setTemplateName(refreshedPreview.templateName);
      onReviewSaved?.(restored);
      void loadRevisions();
      onToast?.("Reverted last revision.");
    } catch (err) {
      setError(describeApiError(err, "Could not undo revision."));
    } finally {
      setUndoing(false);
    }
  };

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rev, prev] = await Promise.all([
        getQuoteReview(workspaceId, reviewId, audience),
        getQuoteReviewPreview(workspaceId, reviewId, audience),
      ]);
      hydrateFromReview(prev.totals ? { ...rev, totals: prev.totals } : rev);
      setPreviewHtml(prev.html);
      setTemplateName(prev.templateName);
    } catch (err) {
      setError(describeApiError(err, "Could not load quotation preview."));
    } finally {
      setLoading(false);
    }
  }, [audience, hydrateFromReview, reviewId, workspaceId]);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setMode(initialMode);
      setSectionsMenuOpen(false);
      setFieldMenuOpen(false);
      void loadData();
    });
    return () => {
      cancelled = true;
    };
  }, [initialMode, loadData, open]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (sectionsMenuOpen || fieldMenuOpen) {
          setSectionsMenuOpen(false);
          setFieldMenuOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fieldMenuOpen, onClose, open, sectionsMenuOpen]);

  const measureIframeHeight = React.useCallback(() => {
    const measure = () => {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return;
      const h = Math.max(
        doc.documentElement?.scrollHeight ?? 0,
        doc.body?.scrollHeight ?? 0,
        780,
      );
      setIframeHeight(h + 24);
    };
    measure();
    window.setTimeout(measure, 140);
  }, []);

  // Real-time auto-calculation mirroring backend computeCommercialTotals
  const liveTotals = React.useMemo(() => {
    const active = lines.filter((l) => !l.deleted);
    let gross = 0;
    let lineDiscTotal = 0;
    let totalUnits = 0;
    const perLineNet: Record<string, number> = {};

    for (const l of active) {
      const q = Math.max(0, parseNum(l.quotedQuantity));
      const p = Math.max(0, parseNum(l.unitPrice));
      const d = Math.min(100, Math.max(0, parseNum(l.discountPct)));
      const lineGross = q * p;
      const lineDisc = orderDiscountMode === "none" ? (lineGross * d) / 100 : 0;
      const net = Math.max(0, lineGross - lineDisc);
      perLineNet[l.key] = net;
      gross += lineGross;
      lineDiscTotal += lineDisc;
      totalUnits += q;
    }

    let orderDisc = 0;
    const afterLineDisc = Math.max(0, gross - lineDiscTotal);
    if (orderDiscountMode === "percent") {
      const pct = Math.min(100, Math.max(0, parseNum(orderDiscountValue)));
      orderDisc = (afterLineDisc * pct) / 100;
    } else if (orderDiscountMode === "fixed") {
      orderDisc = Math.min(afterLineDisc, Math.max(0, parseNum(orderDiscountValue)));
    }

    const totalDiscount = lineDiscTotal + orderDisc;
    const netSubtotal = Math.max(0, gross - totalDiscount);
    const shipping = freightMode === "chargeable" ? Math.max(0, parseNum(freightAmount)) : 0;
    const extraChargesTotal = additionalCharges.reduce((sum, ch) => sum + Math.max(0, parseNum(ch.amount)), 0);
    const taxableExtraCharges = additionalCharges.reduce(
      (sum, ch) => sum + (ch.taxable !== false ? Math.max(0, parseNum(ch.amount)) : 0),
      0,
    );
    const nonTaxableExtraCharges = Math.max(0, extraChargesTotal - taxableExtraCharges);
    const taxableBase = netSubtotal + shipping + taxableExtraCharges;

    let taxAmount = 0;
    let grandTotal = taxableBase + nonTaxableExtraCharges;
    if (taxEnabled) {
      const rate = Math.min(100, Math.max(0, parseNum(taxRatePct)));
      if (taxInclusive && rate > 0) {
        taxAmount = taxableBase - taxableBase / (1 + rate / 100);
        grandTotal = taxableBase + nonTaxableExtraCharges;
      } else {
        taxAmount = (taxableBase * rate) / 100;
        grandTotal = taxableBase + taxAmount + nonTaxableExtraCharges;
      }
    }

    return {
      activeCount: active.length,
      totalUnits,
      gross,
      totalDiscount,
      netSubtotal,
      shipping,
      extraChargesTotal,
      taxAmount,
      grandTotal,
      perLineNet,
    };
  }, [additionalCharges, freightAmount, freightMode, lines, orderDiscountMode, orderDiscountValue, taxEnabled, taxInclusive, taxRatePct]);

  const updateLine = (key: string, patch: Partial<EditableLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
  };

  const moveLine = (idx: number, dir: -1 | 1) => {
    setLines((prev) => {
      const visible = prev.filter((l) => !l.deleted);
      const deleted = prev.filter((l) => l.deleted);
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= visible.length) return prev;
      const copy = [...visible];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return [...copy, ...deleted];
    });
    setDirty(true);
  };

  const addNewLine = () => {
    const k = `new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setLines((prev) => [
      ...prev,
      {
        key: k,
        lineId: null,
        entityId: null,
        itemKind: "custom_item",
        itemTitle: "",
        itemCode: "",
        description: "",
        quotedQuantity: "1",
        unit: "units",
        unitPrice: "0",
        catalogUnitPrice: null,
        discountPct: "0",
        hsnSacCode: "",
        stockStatus: "unknown",
        deleted: false,
        isNew: true,
      },
    ]);
    setDirty(true);
  };

  const addCustomField = (placement: QuoteCustomField["placement"]) => {
    setCustomFields((prev) => [
      ...prev,
      {
        id: `cf_${Date.now()}_${prev.length + 1}`,
        label: "Field Label",
        value: "",
        placement,
      },
    ]);
    setDirty(true);
    setFieldMenuOpen(false);
  };

  const updateCustomField = (id: string, patch: Partial<QuoteCustomField>) => {
    setCustomFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
    setDirty(true);
  };

  const removeCustomField = (id: string) => {
    setCustomFields((prev) => prev.filter((f) => f.id !== id));
    setDirty(true);
  };

  const toggleSection = (key: keyof QuoteHiddenSections, hide?: boolean) => {
    setHiddenSections((prev) => ({
      ...prev,
      [key]: hide !== undefined ? hide : !prev[key],
    }));
    setDirty(true);
  };

  const handleSave = async (opts?: { skipPreviewRefresh?: boolean }): Promise<QuoteReviewDetail | null> => {
    if (!review || readOnly) return review;
    const visibleLines = lines.filter((l) => !l.deleted);
    if (visibleLines.length === 0) {
      setError("At least one line item is required.");
      return null;
    }
    const invalidNew = visibleLines.find((l) => !l.itemTitle.trim());
    if (invalidNew) {
      setError("Every line item must have a product or service title.");
      return null;
    }

    setSaving(true);
    setError(null);
    try {
      const lineUpdates: NonNullable<Parameters<typeof patchQuoteReview>[2]["lineUpdates"]> = [];
      const addLines: NonNullable<Parameters<typeof patchQuoteReview>[2]["addLines"]> = [];

      let seq = 0;
      for (const l of lines) {
        if (l.deleted) {
          if (l.lineId) {
            lineUpdates.push({
              lineId: l.lineId,
              excluded: true,
              excludedAcknowledged: true,
            });
          }
          continue;
        }
        seq += 1;
        const cleanQty = String(Math.max(0.01, parseNum(l.quotedQuantity) || 1));
        const cleanPrice = String(Math.max(0, parseNum(l.unitPrice)));
        const cleanDisc = orderDiscountMode === "none" ? Math.min(100, Math.max(0, parseNum(l.discountPct))) : 0;

        if (l.lineId) {
          lineUpdates.push({
            lineId: l.lineId,
            ordinal: seq,
            itemTitle: l.itemTitle.trim(),
            itemCode: l.itemCode.trim() || null,
            description: l.description.trim() || null,
            quotedQuantity: cleanQty,
            unit: l.unit.trim() || "units",
            unitPriceOverride: cleanPrice,
            currencyOverride: currency,
            discountPct: cleanDisc,
            hsnSacCode: l.hsnSacCode.trim() || null,
            stockStatus: l.stockStatus,
            excluded: false,
            excludedAcknowledged: false,
          });
        } else {
          addLines.push({
            requirementText: l.itemTitle.trim(),
            entityId: null,
            itemCode: l.itemCode.trim() || "CUSTOM",
            itemTitle: l.itemTitle.trim(),
            itemKind: "custom_item",
            requestedQuantity: cleanQty,
            quotedQuantity: cleanQty,
            unit: l.unit.trim() || "units",
            discountPct: cleanDisc,
            unitPriceOverride: cleanPrice,
            currencyOverride: currency,
            excluded: false,
            excludedAcknowledged: false,
            overrideReason: l.description.trim() || "Added manually in draft preview editor",
          });
        }
      }

      const cleanDocConfig: QuoteDocumentConfig = {
        documentTitle: documentTitle.trim() || null,
        greetingText: greetingText.trim() || null,
        quoteDate: quoteDate.trim() || null,
        referenceCode: referenceNumber.trim() || null,
        ...(canManageAdminFields
          ? {
              sellerOverrides: {
                legalName: sellerName.trim() || null,
                address: sellerAddress.trim() || null,
                email: sellerEmail.trim() || null,
                phone: sellerPhone.trim() || null,
                website: sellerWebsite.trim() || null,
                taxId: sellerTaxId.trim() || null,
              },
            }
          : {}),
        taxOverride: {
          enabled: taxEnabled,
          label: taxLabel.trim() || "GST",
          ratePct: taxEnabled ? Math.min(100, Math.max(0, parseNum(taxRatePct))) : 0,
          inclusive: taxInclusive,
        },
        customFields: customFields.filter((f) => f.label.trim() && f.value.trim()),
        hiddenSections,
      };

      const cleanAdditionalCharges = additionalCharges
        .filter((c) => c.label.trim() && parseNum(c.amount) >= 0)
        .map((c) => ({
          id: c.id,
          category: c.category,
          label: c.label.trim(),
          amount: String(Math.max(0, parseNum(c.amount))),
          currency,
          taxable: c.taxable !== false,
          taxRatePct: c.taxRatePct ?? null,
        }));

      const updated = await patchQuoteReview(workspaceId, review.id, {
        expectedRevision: review.revision,
        audience,
        editSource: "manual",
        buyerName: buyerName.trim() || null,
        buyerDetails: {
          contactName: buyerContactName.trim() || null,
          phone: buyerPhone.trim() || null,
          email: buyerEmail.trim() || null,
          taxId: buyerTaxId.trim() || null,
          address: buyerAddress.trim() || null,
          shipToName: shipToName.trim() || null,
          shipToAddress: shipToAddress.trim() || null,
          referenceNumber: referenceNumber.trim() || null,
          projectTitle: projectTitle.trim() || null,
          signatoryName: signatoryName.trim() || null,
          signatoryTitle: signatoryTitle.trim() || null,
        },
        freightCharge:
          freightMode === "chargeable"
            ? {
                mode: "chargeable",
                amount: String(Math.max(0, parseNum(freightAmount))),
                currency,
                label: freightLabel.trim() || "Shipping / Freight",
                taxable: true,
                payer: "buyer",
              }
            : {
                mode: freightMode,
                amount: "0",
                currency,
                label: freightLabel.trim() || "Shipping / Freight",
              },
        additionalCharges: cleanAdditionalCharges,
        orderDiscount:
          orderDiscountMode === "none"
            ? { mode: "none", value: "0" }
            : { mode: orderDiscountMode, value: String(Math.max(0, parseNum(orderDiscountValue))) },
        terms: {
          ...(canManageAdminFields
            ? {
                validityDays: validityDays.trim() ? Math.max(1, Math.round(parseNum(validityDays))) : undefined,
                paymentTerms: paymentTerms.trim() || undefined,
                deliveryTerms: deliveryTerms.trim() || undefined,
                warrantyTerms: warrantyTerms.trim() || undefined,
              }
            : {}),
          notes: notes.trim() || undefined,
          documentConfig: cleanDocConfig,
        },
        documentConfig: cleanDocConfig,
        ...(lineUpdates.length > 0 ? { lineUpdates } : {}),
        ...(addLines.length > 0 ? { addLines } : {}),
      });

      if (!opts?.skipPreviewRefresh) {
        const refreshedPreview = await getQuoteReviewPreview(workspaceId, updated.id, audience);
        hydrateFromReview(updated);
        setPreviewHtml(refreshedPreview.html);
        setTemplateName(refreshedPreview.templateName);
        onToast?.("Quotation draft saved.");
      } else {
        setReview(updated);
        setDirty(false);
      }
      onReviewSaved?.(updated);
      return updated;
    } catch (err) {
      setError(describeApiError(err, "Failed to save quotation changes."));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSwitchToPreview = async () => {
    setSectionsMenuOpen(false);
    setFieldMenuOpen(false);
    if (dirty && !readOnly) {
      const saved = await handleSave();
      if (!saved) return;
    }
    setMode("preview");
  };

  const handleConfirmPdf = async () => {
    if (!review || readOnly) return;
    setError(null);
    setConfirming(true);
    try {
      let latestRev: QuoteReviewDetail | null = review;
      if (dirty) {
        latestRev = await handleSave({ skipPreviewRefresh: true });
        if (!latestRev) return;
      }
      const prep = await prepareQuoteConfirmation(workspaceId, latestRev.id, {
        expectedRevision: latestRev.revision,
        audience,
        acknowledgeUnresolvedExclusions: true,
      });
      const confirmed = await confirmQuoteDraft(workspaceId, latestRev.id, {
        challengeId: prep.challengeId,
        expectedRevision: prep.expectedRevision,
        snapshotDigest: prep.snapshotDigest,
        audience,
      });
      onDraftConfirmed?.(confirmed.draft);
      onToast?.(`Quotation ${confirmed.draft.draftCode} confirmed — PDF ready to download.`);
      onClose();
    } catch (err) {
      setError(describeApiError(err, "Could not confirm quotation PDF."));
    } finally {
      setConfirming(false);
    }
  };

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const visibleLines = lines.filter((l) => !l.deleted);
  const showPerLineDisc =
    orderDiscountMode === "none" &&
    !hiddenSections.discountColumn &&
    (visibleLines.some((l) => parseNum(l.discountPct) > 0) || mode === "edit");
  const showStockCol =
    !hiddenSections.stockColumn &&
    visibleLines.some((l) => l.stockStatus && l.stockStatus !== "unknown");
  const showShipToBlock = !hiddenSections.shipTo;
  const sellerInitials =
    (sellerName || "QP")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "QP";

  const renderInlineCustomFields = (placement: QuoteCustomField["placement"], alignRight = false) => {
    const items = customFields.filter((f) => f.placement === placement);
    if (items.length === 0) return null;
    return (
      <div className={`mt-1.5 space-y-1 ${alignRight ? "flex flex-col items-end" : ""}`}>
        {items.map((cf) => (
          <div key={cf.id} className="group/cf inline-flex items-center gap-1 text-[11px] text-slate-600">
            <input
              type="text"
              value={cf.label}
              onChange={(e) => updateCustomField(cf.id, { label: e.target.value })}
              placeholder="Label"
              className={`${inlineFieldCls} w-28 font-semibold text-slate-700 ${alignRight ? "text-right" : ""}`}
            />
            <span className="text-slate-400">:</span>
            <input
              type="text"
              value={cf.value}
              onChange={(e) => updateCustomField(cf.id, { value: e.target.value })}
              placeholder="Value..."
              className={`${inlineFieldCls} w-36 text-slate-700`}
            />
            <button
              type="button"
              onClick={() => removeCustomField(cf.id)}
              title="Remove field"
              className="opacity-0 group-hover/cf:opacity-100 rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-2.5 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Modal tightly hugs A4 preview width (840px) with fixed header, scrollable middle, fixed footer */}
      <div
        className="flex flex-col w-full max-w-[850px] h-[93vh] max-h-[93vh] overflow-hidden rounded-2xl border border-slate-200/80 dark:border-zinc-700/80 bg-white dark:bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ═══ FIXED TOP HEADER ═══ */}
        <div className="shrink-0 border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
          <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                <FileText className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[14px] font-semibold text-slate-900 dark:text-zinc-100">
                    {buyerName ? `Quotation · ${buyerName}` : "Quotation Draft Preview"}
                  </h2>
                  {review ? (
                    <span className="shrink-0 rounded-full bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-zinc-400">
                      r{review.revision}
                    </span>
                  ) : null}
                </div>
                <p className="truncate text-[11px] text-slate-500 dark:text-zinc-400">
                  {liveTotals.activeCount} item{liveTotals.activeCount === 1 ? "" : "s"} ·{" "}
                  {liveTotals.totalUnits} unit{liveTotals.totalUnits === 1 ? "" : "s"} ·{" "}
                  <span className="font-semibold text-slate-700 dark:text-zinc-200">
                    {fmtCurrency(liveTotals.grandTotal, currency)}
                  </span>{" "}
                  {taxEnabled ? (taxInclusive ? "(incl. tax)" : "(incl. GST)") : "(before tax)"}
                  {templateName ? ` · ${templateName}` : ""}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const next = !historyOpen;
                  setHistoryOpen(next);
                  if (next) void loadRevisions();
                }}
                title="View revision history & undo"
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition ${
                  historyOpen
                    ? "border-indigo-400 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                    : "border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 hover:text-slate-900"
                }`}
              >
                <History className="h-3.5 w-3.5" />
                History
              </button>

              {!readOnly ? (
                <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => void handleSwitchToPreview()}
                    disabled={saving}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                      mode === "preview"
                        ? "bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-sm"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900"
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode("edit")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                      mode === "edit"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900"
                    }`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                </div>
              ) : null}

              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 transition"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Collapsible Revision History & Undo Bar */}
          {historyOpen ? (
            <div className="border-t border-slate-100 dark:border-zinc-800 bg-slate-50/95 dark:bg-zinc-900/90 px-4 py-2.5 sm:px-5 max-h-44 overflow-y-auto">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  Revision History ({revisions.length})
                </span>
                {!readOnly && revisions.some((r) => r.canUndo) ? (
                  <button
                    type="button"
                    onClick={() => void handleUndo()}
                    disabled={undoing}
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white dark:bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    {undoing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                    Undo Last Change
                  </button>
                ) : null}
              </div>
              {revisions.length === 0 ? (
                <p className="text-[11px] text-slate-500">No revision edits recorded yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {revisions.slice(0, 8).map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-2 rounded-md border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-700 dark:text-zinc-200">
                          r{entry.fromRevision} → r{entry.revision}
                        </span>{" "}
                        <span
                          className={`inline-block rounded px-1.5 py-0.2 text-[9.5px] font-semibold uppercase ${
                            entry.source === "ai"
                              ? "bg-purple-100 text-purple-700 dark:bg-purple-950/70 dark:text-purple-300"
                              : "bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300"
                          }`}
                        >
                          {entry.source}
                        </span>
                        <span className="ml-1.5 text-slate-500 dark:text-zinc-400">
                          {entry.changes.length > 0
                            ? entry.changes
                                .slice(0, 3)
                                .map((c) => c.field)
                                .join(", ")
                            : "Updated quotation"}
                        </span>
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {/* Compact Word-style Edit Action Strip (ONLY in Edit mode) */}
          {mode === "edit" && !readOnly ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/90 dark:bg-zinc-900/70 px-4 py-1.5 sm:px-5">
              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                Click any text, price, or quantity directly on the page to edit · totals update live
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={addNewLine}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:border-indigo-300 hover:text-indigo-700 transition"
                >
                  <Plus className="h-3 w-3" />
                  Add Line
                </button>

                {/* + Add Custom Field dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setFieldMenuOpen((o) => !o);
                      setSectionsMenuOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:border-indigo-300 hover:text-indigo-700 transition"
                  >
                    <Plus className="h-3 w-3" />
                    Add Field
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                  {fieldMenuOpen ? (
                    <div className="absolute right-0 top-full mt-1 z-30 w-44 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 py-1 shadow-lg">
                      {(["header", "buyer", "summary", "footer"] as const).map((pl) => (
                        <button
                          key={pl}
                          type="button"
                          onClick={() => addCustomField(pl)}
                          className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[11.5px] text-slate-700 dark:text-zinc-200 hover:bg-indigo-50 dark:hover:bg-zinc-800"
                        >
                          <span className="capitalize">In {pl}</span>
                          <Plus className="h-3 w-3 text-slate-400" />
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Sections toggle dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setSectionsMenuOpen((o) => !o);
                      setFieldMenuOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:border-indigo-300 hover:text-indigo-700 transition"
                  >
                    <Layers className="h-3 w-3" />
                    Sections
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                  {sectionsMenuOpen ? (
                    <div className="absolute right-0 top-full mt-1 z-30 w-56 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 py-1.5 shadow-xl">
                      <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Show / Hide Sections
                      </div>
                      {SECTION_ITEMS.map(({ key, label }) => {
                        const visible = !hiddenSections[key];
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              if (key === "stockColumn" && !visible) {
                                // Ensure at least a visible stock option if user enables Stock column
                                setLines((prev) =>
                                  prev.map((l) =>
                                    !l.deleted && (!l.stockStatus || l.stockStatus === "unknown")
                                      ? { ...l, stockStatus: "verified_sufficient" }
                                      : l,
                                  ),
                                );
                              }
                              toggleSection(key);
                            }}
                            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[11.5px] text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
                          >
                            <span>{label}</span>
                            <span
                              className={`flex h-4 w-4 items-center justify-center rounded border ${
                                visible
                                  ? "border-indigo-600 bg-indigo-600 text-white"
                                  : "border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-900"
                              }`}
                            >
                              {visible ? <Check className="h-2.5 w-2.5" /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {error ? (
            <div className="flex items-center justify-between gap-3 border-t border-red-200 bg-red-50 px-4 py-2 text-[12px] text-red-700 dark:border-red-900/50 dark:bg-red-950/50 dark:text-red-300">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        {/* ═══ SCROLLABLE MIDDLE DOCUMENT AREA (ONLY THIS SCROLLS) ═══ */}
        <div
          className="flex-1 min-h-0 overflow-y-auto bg-slate-100/80 dark:bg-zinc-900/80 p-3 sm:p-5"
          onClick={() => {
            if (sectionsMenuOpen) setSectionsMenuOpen(false);
            if (fieldMenuOpen) setFieldMenuOpen(false);
          }}
        >
          {loading ? (
            <div className="flex h-full min-h-[380px] flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
              <span className="text-[13px]">Loading quotation preview…</span>
            </div>
          ) : mode === "preview" ? (
            <div className="w-full overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm">
              <iframe
                ref={iframeRef}
                title="Quotation Draft Preview"
                srcDoc={previewHtml}
                sandbox="allow-same-origin"
                onLoad={measureIframeHeight}
                className="w-full block border-0 bg-white"
                style={{ height: `${iframeHeight}px` }}
              />
            </div>
          ) : (
            /* ═══ WORD-STYLE LIVE WYSIWYG EDITABLE A4 DOCUMENT ═══ */
            <div className="w-full rounded-xl border border-slate-200/90 bg-white text-slate-900 shadow-sm px-6 py-7 sm:px-10 sm:py-9">
              {/* Preview Top Strip */}
              <div className="mb-5 flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] font-semibold tracking-wide text-slate-500">
                <span>LIVE EDITABLE DRAFT · CLICK ANY FIELD TO EDIT</span>
                <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[9.5px] font-semibold text-indigo-700">
                  WYSIWYG Mode
                </span>
              </div>

              {/* 1) SELLER LETTERHEAD */}
              {!hiddenSections.sellerHeader ? (
                <div className="group/sec relative mb-5 flex flex-col gap-3 border-b-2 border-slate-900 pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <button
                    type="button"
                    onClick={() => toggleSection("sellerHeader", true)}
                    title="Hide seller header section"
                    className="opacity-0 group-hover/sec:opacity-100 absolute -right-2 -top-2 rounded-full border border-slate-200 bg-white p-1 text-slate-400 shadow-sm hover:border-red-200 hover:bg-red-50 hover:text-red-600 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>

                  <div className="flex items-center gap-2.5 min-w-0 sm:max-w-[52%]">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-[13px] font-bold tracking-wider text-white">
                      {sellerInitials}
                    </span>
                    <input
                      type="text"
                      value={sellerName}
                      onChange={(e) => {
                        setSellerName(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="Your Company Name"
                      className={`${inlineFieldCls} w-full text-[16px] font-bold tracking-tight text-slate-900`}
                    />
                  </div>

                  <div className="flex flex-col sm:items-end gap-0.5 text-[11px] text-slate-500 sm:w-[46%]">
                    <input
                      type="text"
                      value={sellerAddress}
                      onChange={(e) => {
                        setSellerAddress(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="Company address..."
                      className={`${inlineFieldCls} w-full sm:text-right text-slate-600`}
                    />
                    <div className="flex w-full flex-wrap items-center sm:justify-end gap-1">
                      <input
                        type="text"
                        value={sellerEmail}
                        onChange={(e) => {
                          setSellerEmail(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="email@company.com"
                        className={`${inlineFieldCls} w-36 sm:text-right text-slate-600`}
                      />
                      <span className="text-slate-300">·</span>
                      <input
                        type="text"
                        value={sellerPhone}
                        onChange={(e) => {
                          setSellerPhone(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="+91 phone"
                        className={`${inlineFieldCls} w-28 sm:text-right text-slate-600`}
                      />
                    </div>
                    <div className="flex w-full flex-wrap items-center sm:justify-end gap-1">
                      <input
                        type="text"
                        value={sellerWebsite}
                        onChange={(e) => {
                          setSellerWebsite(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="https://website.com"
                        className={`${inlineFieldCls} w-36 sm:text-right text-slate-600`}
                      />
                      <span className="text-slate-300">·</span>
                      <input
                        type="text"
                        value={sellerTaxId}
                        onChange={(e) => {
                          setSellerTaxId(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="GSTIN / Tax ID"
                        className={`${inlineFieldCls} w-32 font-mono sm:text-right text-slate-600`}
                      />
                    </div>
                    {renderInlineCustomFields("header", true)}
                  </div>
                </div>
              ) : null}

              {/* 2) DATE & REFERENCE STRIP */}
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-700">
                <div className="inline-flex items-center gap-1.5">
                  <span className="font-semibold text-slate-900">Date:</span>
                  <input
                    type="text"
                    value={quoteDate}
                    onChange={(e) => {
                      setQuoteDate(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="26 Dec 2026"
                    className={`${inlineFieldCls} w-32 text-slate-700`}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span className="font-semibold text-slate-900">Ref:</span>
                  <input
                    type="text"
                    value={referenceNumber}
                    onChange={(e) => {
                      setReferenceNumber(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="PO / Ref (optional)"
                    className={`${inlineFieldCls} w-36 text-slate-700`}
                  />
                  <input
                    type="text"
                    value={projectTitle}
                    onChange={(e) => {
                      setProjectTitle(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="Project title (optional)"
                    className={`${inlineFieldCls} w-40 font-sans text-slate-600`}
                  />
                </div>
              </div>

              {/* 3) BUYER & SHIP-TO BLOCKS */}
              {(!hiddenSections.buyerBlock || showShipToBlock) ? (
                <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {!hiddenSections.buyerBlock ? (
                    <div className="group/sec relative rounded-lg border border-transparent p-1 -m-1 hover:border-slate-200/80 transition">
                      <button
                        type="button"
                        onClick={() => toggleSection("buyerBlock", true)}
                        title="Hide buyer section"
                        className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      <div className="text-[9.5px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">
                        Bill To
                      </div>
                      <input
                        type="text"
                        value={buyerName}
                        onChange={(e) => {
                          setBuyerName(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="Client / Company Name"
                        className={`${inlineFieldCls} w-full text-[13px] font-bold text-slate-900`}
                      />
                      <AutoGrowTextarea
                        value={buyerAddress}
                        onChange={(v) => {
                          setBuyerAddress(v);
                          setDirty(true);
                        }}
                        placeholder="Billing address..."
                        className="text-[11px] text-slate-600 leading-relaxed"
                      />
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
                        <input
                          type="text"
                          value={buyerContactName}
                          onChange={(e) => {
                            setBuyerContactName(e.target.value);
                            setDirty(true);
                          }}
                          placeholder="Attn: Contact name"
                          className={`${inlineFieldCls} w-36`}
                        />
                        <input
                          type="text"
                          value={buyerPhone}
                          onChange={(e) => {
                            setBuyerPhone(e.target.value);
                            setDirty(true);
                          }}
                          placeholder="Phone"
                          className={`${inlineFieldCls} w-28`}
                        />
                        <input
                          type="text"
                          value={buyerEmail}
                          onChange={(e) => {
                            setBuyerEmail(e.target.value);
                            setDirty(true);
                          }}
                          placeholder="Email"
                          className={`${inlineFieldCls} w-40`}
                        />
                        <input
                          type="text"
                          value={buyerTaxId}
                          onChange={(e) => {
                            setBuyerTaxId(e.target.value);
                            setDirty(true);
                          }}
                          placeholder="Client GSTIN"
                          className={`${inlineFieldCls} w-36 font-mono`}
                        />
                      </div>
                      {renderInlineCustomFields("buyer")}
                    </div>
                  ) : null}

                  {showShipToBlock ? (
                    <div className="group/sec relative rounded-lg border border-transparent p-1 -m-1 hover:border-slate-200/80 transition">
                      <button
                        type="button"
                        onClick={() => toggleSection("shipTo", true)}
                        title="Remove delivery / ship-to section"
                        className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      <div className="text-[9.5px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">
                        Ship To / Delivery
                      </div>
                      <input
                        type="text"
                        value={shipToName}
                        onChange={(e) => {
                          setShipToName(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="Delivery location / warehouse name..."
                        className={`${inlineFieldCls} w-full text-[12px] font-semibold text-slate-800`}
                      />
                      <AutoGrowTextarea
                        value={shipToAddress}
                        onChange={(v) => {
                          setShipToAddress(v);
                          setDirty(true);
                        }}
                        placeholder="Delivery address..."
                        className="text-[11px] text-slate-600 leading-relaxed"
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 4) GREETING & INTRO LETTER */}
              {!hiddenSections.greeting ? (
                <div className="group/sec relative mb-5 rounded-lg border border-transparent p-1 -m-1 hover:border-slate-200/80 transition">
                  <button
                    type="button"
                    onClick={() => toggleSection("greeting", true)}
                    title="Hide greeting section"
                    className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>
                  <div className="text-[12.5px] font-semibold text-slate-900 mb-1">
                    Dear {buyerContactName || buyerName || "Sir / Madam"},
                  </div>
                  <AutoGrowTextarea
                    value={greetingText}
                    onChange={(v) => {
                      setGreetingText(v);
                      setDirty(true);
                    }}
                    placeholder="Write an opening letter or greeting..."
                    className="text-[11.5px] text-slate-600 leading-relaxed"
                    rows={1}
                  />
                </div>
              ) : null}

              {/* 5) COMMERCIAL QUOTATION TABLE CARD (LIVE INLINE EDITING + AUTO-CALC) */}
              <div className="mb-6 overflow-hidden rounded-xl border border-slate-300/90">
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2">
                  <input
                    type="text"
                    value={documentTitle}
                    onChange={(e) => {
                      setDocumentTitle(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="COMMERCIAL QUOTATION SUMMARY"
                    className={`${inlineFieldCls} w-full max-w-md text-[10.5px] font-bold uppercase tracking-wider text-slate-600`}
                  />
                  <select
                    value={currency}
                    onChange={(e) => {
                      setCurrency(e.target.value);
                      setDirty(true);
                    }}
                    title="Quotation currency"
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 focus:border-indigo-400 focus:outline-none"
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                  </select>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[9.5px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="w-10 py-2.5 pl-3 pr-1 text-right">#</th>
                        <th className="py-2.5 px-2">Description</th>
                        <th className="w-24 py-2.5 px-2 text-right">Qty</th>
                        {showStockCol ? <th className="w-24 py-2.5 px-2">Stock</th> : null}
                        <th className="w-28 py-2.5 px-2 text-right">Unit Rate</th>
                        {showPerLineDisc ? <th className="w-16 py-2.5 px-2 text-right">Disc.</th> : null}
                        <th className="w-28 py-2.5 pl-2 pr-3.5 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[12px]">
                      {visibleLines.map((line, idx) => {
                        const rowNet = liveTotals.perLineNet[line.key] ?? 0;
                        return (
                          <tr
                            key={line.key}
                            className="group/row align-top hover:bg-indigo-50/20 transition-colors"
                          >
                            {/* # + subtle reorder/delete on hover */}
                            <td className="py-2.5 pl-2 pr-1 text-right tabular-nums text-slate-400">
                              <div className="flex flex-col items-end gap-0.5">
                                <span className="text-[11px] font-medium">{idx + 1}</span>
                                <div className="opacity-0 group-hover/row:opacity-100 flex items-center gap-0.5 transition-opacity">
                                  <button
                                    type="button"
                                    onClick={() => moveLine(idx, -1)}
                                    disabled={idx === 0}
                                    title="Move up"
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-25"
                                  >
                                    <ArrowUp className="h-2.5 w-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => moveLine(idx, 1)}
                                    disabled={idx === visibleLines.length - 1}
                                    title="Move down"
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-25"
                                  >
                                    <ArrowDown className="h-2.5 w-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.key, { deleted: true })}
                                    title="Delete line"
                                    className="rounded p-0.5 text-slate-400 hover:bg-red-100 hover:text-red-600"
                                  >
                                    <Trash2 className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              </div>
                            </td>

                            {/* Title, SKU, Description */}
                            <td className="py-2 px-2">
                              <AutoGrowTextarea
                                value={line.itemTitle}
                                onChange={(v) => updateLine(line.key, { itemTitle: v })}
                                placeholder="Item / service name..."
                                className="text-[12px] font-semibold text-slate-900 leading-snug"
                                rows={1}
                              />
                              {!hiddenSections.skuCodes ? (
                                <input
                                  type="text"
                                  value={line.itemCode}
                                  onChange={(e) => updateLine(line.key, { itemCode: e.target.value })}
                                  placeholder="SKU / code (optional)"
                                  className={`${inlineFieldCls} block w-44 font-mono text-[10px] text-slate-500`}
                                />
                              ) : null}
                              <AutoGrowTextarea
                                value={line.description}
                                onChange={(v) => updateLine(line.key, { description: v })}
                                placeholder="Add spec or note..."
                                className="text-[10.5px] text-slate-500 leading-snug opacity-80 focus:opacity-100"
                                rows={1}
                              />
                            </td>

                            {/* Qty + Unit */}
                            <td className="py-2 px-2 text-right">
                              <div className="inline-flex items-center justify-end gap-1">
                                <input
                                  type="number"
                                  min="0.01"
                                  step="any"
                                  value={line.quotedQuantity}
                                  onChange={(e) => updateLine(line.key, { quotedQuantity: e.target.value })}
                                  className={`${inlineFieldCls} w-14 text-right font-medium tabular-nums text-slate-900`}
                                />
                                <input
                                  type="text"
                                  value={line.unit}
                                  onChange={(e) => updateLine(line.key, { unit: e.target.value })}
                                  placeholder="units"
                                  className={`${inlineFieldCls} w-11 text-[10.5px] text-slate-500`}
                                />
                              </div>
                            </td>

                            {/* Optional Stock Pill */}
                            {showStockCol ? (
                              <td className="py-2 px-2">
                                <select
                                  value={line.stockStatus}
                                  onChange={(e) => updateLine(line.key, { stockStatus: e.target.value })}
                                  className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700 focus:border-indigo-400 focus:outline-none"
                                >
                                  {STOCK_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            ) : null}

                            {/* Unit Rate (with catalog price override indicator) */}
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={line.unitPrice}
                                onChange={(e) => updateLine(line.key, { unitPrice: e.target.value })}
                                className={`${inlineFieldCls} w-24 text-right font-mono text-[11.5px] tabular-nums text-slate-900`}
                              />
                              {line.catalogUnitPrice &&
                              Math.abs(parseNum(line.unitPrice) - parseNum(line.catalogUnitPrice)) > 0.005 ? (
                                <div
                                  className="mt-0.5 text-[9.5px] font-medium text-amber-600"
                                  title="Quotation-only price override; master catalog price is unchanged."
                                >
                                  Overridden · Cat {fmtCurrency(parseNum(line.catalogUnitPrice), currency)}
                                </div>
                              ) : null}
                            </td>

                            {/* Per-Line Discount */}
                            {showPerLineDisc ? (
                              <td className="py-2 px-2 text-right">
                                <div className="inline-flex items-center justify-end">
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="any"
                                    value={line.discountPct}
                                    onChange={(e) => updateLine(line.key, { discountPct: e.target.value })}
                                    className={`${inlineFieldCls} w-12 text-right tabular-nums text-[11.5px] text-slate-700`}
                                  />
                                  <span className="text-[10.5px] text-slate-400">%</span>
                                </div>
                              </td>
                            ) : null}

                            {/* Auto-calculated Line Amount */}
                            <td className="py-2.5 pl-2 pr-3.5 text-right font-mono text-[12px] font-semibold tabular-nums text-slate-900">
                              {fmtCurrency(rowNet, currency)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Inline "+ Add Line Item" row */}
                <div className="border-t border-dashed border-slate-200 bg-white px-3.5 py-2">
                  <button
                    type="button"
                    onClick={addNewLine}
                    className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-indigo-600 hover:text-indigo-700 transition"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add line item
                  </button>
                </div>

                {/* LIVE TOTALS BLOCK (bottom-right, matching PDF) */}
                <div className="flex flex-col items-end border-t border-slate-200 bg-slate-50/90 px-4 py-3.5">
                  <div className="w-full max-w-[330px] space-y-1.5 text-[11.5px]">
                    {liveTotals.totalDiscount > 0 ? (
                      <div className="flex items-center justify-between text-slate-600">
                        <span>Gross Subtotal</span>
                        <span className="font-mono tabular-nums">{fmtCurrency(liveTotals.gross, currency)}</span>
                      </div>
                    ) : null}

                    {/* Interactive Discount Control Row */}
                    <div className="flex items-center justify-between gap-2 text-amber-700">
                      <div className="flex items-center gap-1.5">
                        <span className="text-slate-600">Discount</span>
                        <select
                          value={orderDiscountMode}
                          onChange={(e) => {
                            const next = e.target.value as "none" | "percent" | "fixed";
                            setOrderDiscountMode(next);
                            if (next !== "none") {
                              setLines((prev) => prev.map((l) => ({ ...l, discountPct: "0" })));
                            }
                            setDirty(true);
                          }}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 focus:border-indigo-400 focus:outline-none"
                        >
                          <option value="none">Per-line</option>
                          <option value="percent">% on Total</option>
                          <option value="fixed">Fixed off</option>
                        </select>
                        {orderDiscountMode !== "none" ? (
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={orderDiscountValue}
                            onChange={(e) => {
                              setOrderDiscountValue(e.target.value);
                              setDirty(true);
                            }}
                            className="w-16 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-800 focus:border-indigo-400 focus:outline-none"
                          />
                        ) : null}
                      </div>
                      <span className="font-mono tabular-nums">
                        {liveTotals.totalDiscount > 0 ? `−${fmtCurrency(liveTotals.totalDiscount, currency)}` : "—"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-slate-700">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">{fmtCurrency(liveTotals.netSubtotal, currency)}</span>
                    </div>

                    {/* Interactive Shipping / Freight Row */}
                    <div className="flex items-center justify-between gap-2 text-slate-700">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={freightLabel}
                          onChange={(e) => {
                            setFreightLabel(e.target.value);
                            setDirty(true);
                          }}
                          className={`${inlineFieldCls} w-28 text-[11px] text-slate-600`}
                        />
                        <select
                          value={freightMode}
                          onChange={(e) => {
                            setFreightMode(e.target.value as "inapplicable" | "chargeable" | "included" | "waived");
                            setDirty(true);
                          }}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 focus:border-indigo-400 focus:outline-none"
                        >
                          <option value="inapplicable">None</option>
                          <option value="chargeable">Charge</option>
                          <option value="included">Included</option>
                          <option value="waived">Waived</option>
                        </select>
                      </div>
                      {freightMode === "chargeable" ? (
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={freightAmount}
                          onChange={(e) => {
                            setFreightAmount(e.target.value);
                            setDirty(true);
                          }}
                          className="w-24 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-900 focus:border-indigo-400 focus:outline-none"
                        />
                      ) : (
                        <span className="font-mono text-slate-400">
                          {freightMode === "included" ? "Included" : freightMode === "waived" ? "Waived" : "—"}
                        </span>
                      )}
                    </div>

                    {/* Interactive Additional Charges (Packaging, Handling, Installation, Custom) */}
                    {additionalCharges.map((ch) => (
                      <div key={ch.id} className="flex items-center justify-between gap-1.5 text-slate-700">
                        <div className="flex items-center gap-1 min-w-0">
                          <input
                            type="text"
                            value={ch.label}
                            onChange={(e) => {
                              setAdditionalCharges((prev) =>
                                prev.map((x) => (x.id === ch.id ? { ...x, label: e.target.value } : x)),
                              );
                              setDirty(true);
                            }}
                            className={`${inlineFieldCls} w-28 text-[11px] text-slate-600`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setAdditionalCharges((prev) => prev.filter((x) => x.id !== ch.id));
                              setDirty(true);
                            }}
                            title="Remove charge"
                            className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={ch.amount}
                          onChange={(e) => {
                            setAdditionalCharges((prev) =>
                              prev.map((x) => (x.id === ch.id ? { ...x, amount: e.target.value } : x)),
                            );
                            setDirty(true);
                          }}
                          className="w-24 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-900 focus:border-indigo-400 focus:outline-none"
                        />
                      </div>
                    ))}
                    <div className="flex items-center justify-start">
                      <button
                        type="button"
                        onClick={() => {
                          setAdditionalCharges((prev) => [
                            ...prev,
                            {
                              id: `chg_${Date.now()}_${prev.length + 1}`,
                              category: "packaging",
                              label: "Packaging / Handling",
                              amount: "0",
                              currency,
                              taxable: true,
                            },
                          ]);
                          setDirty(true);
                        }}
                        className="inline-flex items-center gap-1 text-[10.5px] font-medium text-indigo-600 hover:text-indigo-700"
                      >
                        <Plus className="h-3 w-3" />
                        Add Charge (Packaging / Install / Custom)
                      </button>
                    </div>

                    {/* Interactive Tax / GST Row */}
                    <div className="flex items-center justify-between gap-2 text-slate-700">
                      {!taxEnabled ? (
                        <button
                          type="button"
                          onClick={() => {
                            setTaxEnabled(true);
                            setDirty(true);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-700"
                        >
                          <Plus className="h-3 w-3" />
                          Add Tax / GST
                        </button>
                      ) : (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={taxLabel}
                            onChange={(e) => {
                              setTaxLabel(e.target.value);
                              setDirty(true);
                            }}
                            className={`${inlineFieldCls} w-14 text-[11px] font-medium text-slate-700`}
                          />
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            value={taxRatePct}
                            onChange={(e) => {
                              setTaxRatePct(e.target.value);
                              setDirty(true);
                            }}
                            className="w-12 rounded border border-slate-200 bg-white px-1 py-0.5 text-right font-mono text-[11px] text-slate-800"
                          />
                          <span className="text-[10.5px] text-slate-400">%</span>
                          <button
                            type="button"
                            onClick={() => {
                              setTaxInclusive((v) => !v);
                              setDirty(true);
                            }}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600 hover:border-indigo-300"
                          >
                            {taxInclusive ? "Incl." : "Excl."}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTaxEnabled(false);
                              setDirty(true);
                            }}
                            title="Remove tax"
                            className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                      <span className="font-mono tabular-nums text-slate-700">
                        {taxEnabled ? fmtCurrency(liveTotals.taxAmount, currency) : "—"}
                      </span>
                    </div>

                    {renderInlineCustomFields("summary", true)}

                    {/* Grand Total */}
                    <div className="flex items-center justify-between border-t-2 border-slate-900 pt-2 text-[13.5px] font-bold text-slate-900">
                      <span>{taxEnabled ? "Grand Total" : "Total (Before Tax)"}</span>
                      <span className="font-mono tabular-nums">{fmtCurrency(liveTotals.grandTotal, currency)}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 6) CLOSING ROW: TERMS, NOTES & AUTHORIZED SIGNATORY */}
              {(!hiddenSections.terms || !hiddenSections.notes || !hiddenSections.signatory) ? (
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-12 items-end">
                  <div className="sm:col-span-7 space-y-3">
                    {!hiddenSections.terms ? (
                      <div className="group/sec relative rounded-lg border border-transparent p-1.5 -m-1.5 hover:border-slate-200/80 transition">
                        <button
                          type="button"
                          onClick={() => toggleSection("terms", true)}
                          title="Hide terms section"
                          className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                        >
                          <X className="h-3 w-3" />
                        </button>
                        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                          <span>Terms &amp; Conditions</span>
                          {!canManageAdminFields ? (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold normal-case text-slate-500"
                              title="Only Workspace Admins can modify company payment, validity, delivery, and warranty terms."
                            >
                              <Lock className="h-2.5 w-2.5" />
                              Admin only
                            </span>
                          ) : null}
                        </div>
                        <div className="space-y-1 text-[11px] text-slate-600">
                          <div className="flex items-baseline gap-1.5">
                            <span className="shrink-0 font-semibold text-slate-700">Payment:</span>
                            <input
                              type="text"
                              value={paymentTerms}
                              disabled={!canManageAdminFields}
                              onChange={(e) => {
                                setPaymentTerms(e.target.value);
                                setDirty(true);
                              }}
                              placeholder="e.g. 50% advance, balance before dispatch"
                              className={`${inlineFieldCls} w-full disabled:cursor-not-allowed disabled:opacity-70`}
                            />
                          </div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="shrink-0 font-semibold text-slate-700">Validity (days):</span>
                            <input
                              type="number"
                              min="1"
                              value={validityDays}
                              disabled={!canManageAdminFields}
                              onChange={(e) => {
                                setValidityDays(e.target.value);
                                setDirty(true);
                              }}
                              placeholder="e.g. 15"
                              className={`${inlineFieldCls} w-24 disabled:cursor-not-allowed disabled:opacity-70`}
                            />
                          </div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="shrink-0 font-semibold text-slate-700">Delivery:</span>
                            <input
                              type="text"
                              value={deliveryTerms}
                              disabled={!canManageAdminFields}
                              onChange={(e) => {
                                setDeliveryTerms(e.target.value);
                                setDirty(true);
                              }}
                              placeholder="e.g. 7–10 business days"
                              className={`${inlineFieldCls} w-full disabled:cursor-not-allowed disabled:opacity-70`}
                            />
                          </div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="shrink-0 font-semibold text-slate-700">Warranty:</span>
                            <input
                              type="text"
                              value={warrantyTerms}
                              disabled={!canManageAdminFields}
                              onChange={(e) => {
                                setWarrantyTerms(e.target.value);
                                setDirty(true);
                              }}
                              placeholder="e.g. 12 months manufacturer warranty"
                              className={`${inlineFieldCls} w-full disabled:cursor-not-allowed disabled:opacity-70`}
                            />
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {!hiddenSections.notes ? (
                      <div className="group/sec relative rounded-lg border border-transparent p-1.5 -m-1.5 hover:border-slate-200/80 transition">
                        <button
                          type="button"
                          onClick={() => toggleSection("notes", true)}
                          title="Hide notes section"
                          className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                        >
                          <X className="h-3 w-3" />
                        </button>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-0.5">
                          Notes
                        </div>
                        <AutoGrowTextarea
                          value={notes}
                          onChange={(v) => {
                            setNotes(v);
                            setDirty(true);
                          }}
                          placeholder="Add special notes, bank details, or instructions..."
                          className="text-[11px] text-slate-600 leading-relaxed"
                          rows={1}
                        />
                      </div>
                    ) : null}
                  </div>

                  {!hiddenSections.signatory ? (
                    <div className="sm:col-span-5 flex sm:justify-end">
                      <div className="group/sec relative w-full max-w-[230px] rounded-lg border border-transparent p-1.5 -m-1.5 hover:border-slate-200/80 transition">
                        <button
                          type="button"
                          onClick={() => toggleSection("signatory", true)}
                          title="Hide signatory block"
                          className="opacity-0 group-hover/sec:opacity-100 absolute right-1 top-1 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                        >
                          <X className="h-3 w-3" />
                        </button>
                        <div className="text-[10px] text-slate-500 mb-6">
                          For {sellerName || "Seller"}
                        </div>
                        <div className="border-t border-slate-400 pt-1.5 space-y-0.5">
                          <input
                            type="text"
                            value={signatoryName}
                            onChange={(e) => {
                              setSignatoryName(e.target.value);
                              setDirty(true);
                            }}
                            placeholder="Authorized Signatory Name"
                            className={`${inlineFieldCls} w-full text-[11.5px] font-bold text-slate-900`}
                          />
                          <input
                            type="text"
                            value={signatoryTitle}
                            onChange={(e) => {
                              setSignatoryTitle(e.target.value);
                              setDirty(true);
                            }}
                            placeholder="Designation / Title"
                            className={`${inlineFieldCls} w-full text-[10.5px] text-slate-500`}
                          />
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 7) FOOTER */}
              {!hiddenSections.footer ? (
                <div className="group/sec relative mt-6 border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => toggleSection("footer", true)}
                    title="Hide document footer"
                    className="opacity-0 group-hover/sec:opacity-100 absolute right-0 top-2 rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>
                  {renderInlineCustomFields("footer")}
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                    <span>DRAFT PREVIEW — Confirm to issue your final quotation PDF.</span>
                    <span className="font-mono">PREVIEW</span>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* ═══ FIXED BOTTOM FOOTER ═══ */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2 text-[12px]">
            {dirty ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Unsaved edits
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                <span>
                  Total:{" "}
                  <strong className="font-semibold text-slate-800 dark:text-zinc-100">
                    {fmtCurrency(liveTotals.grandTotal, currency)}
                  </strong>
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!readOnly && (mode === "edit" || dirty) ? (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || confirming || loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Save
              </button>
            ) : null}

            {!readOnly ? (
              <button
                type="button"
                onClick={() => void handleConfirmPdf()}
                disabled={saving || confirming || loading}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-[12.5px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 transition"
              >
                {confirming ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Generating PDF…
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Confirm &amp; Generate PDF
                  </>
                )}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
