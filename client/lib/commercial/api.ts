import { apiRequest, buildProxyUrl } from "@/lib/api/client";
import type { Audience } from "@/lib/conversations/api";

export interface StockCheckCardView {
  entityId: string;
  itemCode: string;
  itemTitle: string;
  entityKind: string;
  location: string;
  basis: "available_to_sell" | "physical_on_hand" | "service_capacity";
  unit: string;
  requestedQuantity: string | null;
  availableQuantity: string | null;
  sourceKind: "manual_staff" | "erp_sync" | "catalog_import" | "unreported";
  verifiedBy: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  freshnessHours: number;
  isStale: boolean;
  erpConflictFlagged: boolean;
  erpAuthoritativeQuantity: string | null;
  revision: number;
  observationId: string | null;
  shortfallQuantity: string | null;
  shortfallOptions: string[];
}

export interface WorkspaceTaxSettingsView {
  workspaceId: string;
  configured: boolean;
  taxMode: string;
  defaultRate: string | null;
  taxLabel: string;
  taxInclusive: boolean;
  defaultCurrency: string | null;
  approvalThresholdAmount: string | null;
  requireManagerApproval: boolean;
  enforceSeparationOfDuties: boolean;
  revision: number;
  updatedAt: string | null;
}

export interface QuoteReviewSummary {
  id: string;
  thread_id: string | null;
  rfq_job_id: string | null;
  buyer_name: string | null;
  buyer_scope: string | null;
  effective_audience: Audience;
  currency: string | null;
  status: string;
  revision: number;
  totals_json: CommercialTotalsView;
  unresolved_decisions: UnresolvedDecisionView[];
  line_count: number;
  draft_count: number;
  updated_at: string;
  created_at: string;
}

export interface QuoteCustomField {
  id: string;
  label: string;
  value: string;
  placement: "header" | "buyer" | "summary" | "footer";
}

export interface QuoteHiddenSections {
  sellerHeader?: boolean;
  greeting?: boolean;
  buyerBlock?: boolean;
  skuCodes?: boolean;
  stockColumn?: boolean;
  discountColumn?: boolean;
  shipTo?: boolean;
  terms?: boolean;
  notes?: boolean;
  signatory?: boolean;
  footer?: boolean;
}

export interface QuoteDocumentConfig {
  documentTitle?: string | null;
  greetingText?: string | null;
  quoteDate?: string | null;
  referenceCode?: string | null;
  sellerOverrides?: {
    legalName?: string | null;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
    website?: string | null;
    taxId?: string | null;
  } | null;
  taxOverride?: {
    enabled?: boolean;
    label?: string | null;
    ratePct?: number | null;
    inclusive?: boolean;
  } | null;
  customFields?: QuoteCustomField[];
  hiddenSections?: QuoteHiddenSections;
}

export interface CommercialTotalsView {
  currency: string | null;
  mixedCurrencies?: string[];
  grossSubtotal?: string | null;
  subtotal: string | null;
  discountTotal: string | null;
  orderDiscountMode?: "none" | "percent" | "fixed";
  orderDiscountPct?: string | null;
  orderDiscountAmount?: string | null;
  freightMode?: string | null;
  freightAmount?: string | null;
  freightLabel?: string | null;
  taxConfirmed: boolean;
  taxInclusive?: boolean;
  taxLabel: string;
  taxRate: string | null;
  taxAmount: string | null;
  grandTotal: string | null;
  unconfirmedReasons?: string[];
}

export interface UnresolvedDecisionView {
  lineId: string;
  ordinal: number;
  code: string;
  severity: "blocking" | "warning";
  message: string;
}

export interface QuoteReviewLineView {
  id: string;
  ordinal: number;
  requirementText: string;
  rfqLineId: string | null;
  entityId: string | null;
  itemCode: string | null;
  itemTitle: string | null;
  itemKind: string;
  requestedQuantity: string | null;
  quotedQuantity: string | null;
  unit: string | null;
  billingBasis: string | null;
  unitPrice: string | null;
  currency: string | null;
  discountPct: string;
  lineSubtotal: string | null;
  stockStatus: string;
  stockObservationId: string | null;
  stockBasis?: string | null;
  stockIsStale?: boolean;
  stockVerifiedAt?: string | null;
  location?: string;
  siteName?: string | null;
  shortfallResolution?: string | null;
  unitConflictReason?: string | null;
  priceEvidenceId: string | null;
  sourceVersionId: string | null;
  excluded: boolean;
  excludedAcknowledged: boolean;
  overrideReason: string | null;
  gapReason: string | null;
  status: "verified" | "conditional" | "needs_decision" | "excluded" | "unresolved";
  metadata?: Record<string, unknown>;
}

export interface QuoteAdditionalCharge {
  id: string;
  category: "shipping" | "freight" | "packaging" | "handling" | "installation" | "custom";
  label: string;
  amount: string;
  currency?: string | null;
  taxable?: boolean;
  taxRatePct?: number | null;
}

export interface QuoteBankDetails {
  bankName?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  ifscCode?: string | null;
  branchName?: string | null;
  swiftCode?: string | null;
  upiId?: string | null;
  notes?: string | null;
}

export interface QuoteRevisionHistoryEntry {
  id: string;
  quotationId: string;
  revision: number;
  fromRevision: number;
  timestamp: string;
  userId: string | null;
  source: "ai" | "manual";
  changes: Array<{ field: string; previousValue: unknown; newValue: unknown }>;
  canUndo: boolean;
}

export interface QuoteRevisionHistoryResponse {
  quotationId: string;
  currentRevision: number;
  entries: QuoteRevisionHistoryEntry[];
}

export interface QuoteReviewDetail {
  id: string;
  threadId: string | null;
  rfqJobId: string | null;
  canManageAdminFields?: boolean;
  buyerName: string | null;
  buyerScope: string | null;
  buyerDetails?: Record<string, string | null | undefined>;
  sellerProfile?: {
    legalName: string;
    tradingName?: string | null;
    address?: string | null;
    cityStateZip?: string | null;
    country?: string | null;
    email?: string | null;
    phone?: string | null;
    website?: string | null;
    taxId?: string | null;
    registrationLabel?: string | null;
  };
  effectiveAudience: Audience;
  currency: string | null;
  locale?: string;
  templateId?: string;
  templateVersion?: string;
  templateSelectionReason?: string | null;
  templateSelectionMode?: "auto" | "user_selected";
  sellerLogoAssetId?: string | null;
  sellerLogoSkipped?: boolean;
  status: string;
  revision: number;
  terms: {
    validityDays?: number;
    paymentTerms?: string;
    deliveryTerms?: string;
    warrantyTerms?: string;
    notes?: string;
    freightCharge?: {
      mode: "included" | "chargeable" | "waived" | "inapplicable" | "unresolved";
      amount?: string | null;
      currency?: string | null;
      label?: string | null;
      taxable?: boolean;
      payer?: "buyer" | "seller";
    };
    orderDiscount?: {
      mode: "none" | "percent" | "fixed";
      value: string;
    };
    additionalCharges?: QuoteAdditionalCharge[];
    bankDetails?: QuoteBankDetails | null;
    documentConfig?: QuoteDocumentConfig | null;
  };
  unresolvedDecisions: UnresolvedDecisionView[];
  totals: CommercialTotalsView;
  lines: QuoteReviewLineView[];
  drafts: Array<{
    id: string;
    versionNumber: number;
    draftCode: string;
    approvalStatus: string;
    snapshotDigest: string;
    templateId?: string;
    templateVersion?: string;
    pdfStatus?: "queued" | "rendering" | "ready" | "failed";
    pdfPageCount?: number | null;
    pdfSizeBytes?: number | null;
    pdfRenderMs?: number | null;
    pdfError?: string | null;
    totals: CommercialTotalsView;
    createdAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface PrepareConfirmationResponse {
  challengeId: string;
  reviewId: string;
  expectedRevision: number;
  snapshotDigest: string;
  expiresAt: string;
  requiresExplicitConfirmation: true;
  approvalPolicy: { required: boolean; reason: string };
  warnings: UnresolvedDecisionView[];
  snapshot: {
    reviewId: string;
    revision: number;
    effectiveAudience: Audience;
    buyerName: string | null;
    currency: string | null;
    includedLines: Array<{
      id: string;
      ordinal: number;
      itemCode: string | null;
      itemTitle: string | null;
      requirementText: string;
      quotedQuantity: string | null;
      unit: string | null;
      unitPrice: string | null;
      discountPct: string;
      lineSubtotal: string | null;
      stockStatus: string;
    }>;
    excludedLines: Array<{ id: string; ordinal: number; requirementText: string; reason: string }>;
    totals: CommercialTotalsView;
  };
}

export interface ConfirmDraftResponse {
  idempotentReplay: boolean;
  draft: {
    id: string;
    reviewId: string;
    versionNumber: number;
    draftCode: string;
    templateId?: string;
    templateVersion?: string;
    approvalStatus: string;
    approvalId?: string | null;
    approvalPolicyReason?: string;
    snapshotDigest: string;
    pdfStatus?: "queued" | "rendering" | "ready" | "failed";
    pdfPageCount?: number | null;
    pdfSizeBytes?: number | null;
    pdfRenderMs?: number | null;
    pdfError?: string | null;
    totals: CommercialTotalsView;
    createdAt: string;
  };
}

export interface TemplateGalleryItem {
  id: string;
  number: number;
  name: string;
  version: string;
  bestFit: string;
  composition: string;
  orientation: "portrait" | "landscape";
  accentHex: string;
  compatible: boolean;
  incompatibilityReason: string | null;
  score: number;
}

export interface TemplateSelectionResponse {
  selectedId: string;
  version?: string;
  mode?: "auto" | "user_selected";
  reason: string;
  alternatives: string[];
  gallery: TemplateGalleryItem[];
}

export interface SellerLogoResolution {
  status: "present" | "absent" | "transient_error";
  message?: string;
  metadata?: {
    id: string;
    sha256: string;
    contentType: string;
    sizeBytes: number;
    widthPx: number;
    heightPx: number;
    createdAt: string;
  };
  logo?: {
    assetId?: string | null;
    sha256: string;
    contentType: string;
    dataUri: string;
    widthPx: number;
    heightPx: number;
  };
}

export interface DraftPdfStatusView {
  draftId: string;
  draftCode: string;
  versionNumber: number;
  templateId: string;
  approvalStatus: string;
  pdfStatus: "queued" | "rendering" | "ready" | "failed";
  pageCount: number | null;
  sizeBytes: number | null;
  renderMs: number | null;
  error: string | null;
  attempts: number;
  renderedAt: string | null;
  fileName: string;
}

export interface QuoteDraftSummary {
  id: string;
  review_id: string;
  version_number: number;
  draft_code: string;
  effective_audience: Audience;
  buyer_name: string | null;
  currency: string | null;
  approval_status: string;
  snapshot_digest: string;
  totals_json: CommercialTotalsView;
  created_at: string;
}

export interface QuoteApprovalItem {
  id: string;
  draft_version_id: string;
  review_id: string;
  thread_id?: string | null;
  rfq_job_id?: string | null;
  draft_code: string;
  version_number: number;
  buyer_name: string | null;
  currency: string | null;
  totals_json: CommercialTotalsView;
  effective_audience: Audience;
  template_id?: string | null;
  pdf_status?: string | null;
  requested_by: string | null;
  requester_email: string | null;
  requester_name: string | null;
  reviewer_id: string | null;
  reviewer_email: string | null;
  reviewer_name: string | null;
  status: "pending" | "approved" | "rejected" | "revision_requested" | "invalidated";
  policy_reason: string;
  decision_note: string | null;
  decided_at: string | null;
  created_at: string;
}

function randomKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

export function formatCurrencyAmount(amount: string | number | null | undefined, currency?: string | null): string {
  if (amount === null || amount === undefined || amount === "") return "Unverified";
  const num = Number(amount);
  if (!Number.isFinite(num)) return String(amount);
  const code = (currency || "").trim().toUpperCase();
  if (code === "INR") {
    return `₹${new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(num)}`;
  }
  const formatted = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(num);
  return code ? `${code} ${formatted}` : formatted;
}

/* ---------------- Pricing / Stock / Tax Settings ---------------- */

export function getStockSnapshot(
  workspaceId: string,
  entityId: string,
  params?: { location?: string; requestedQuantity?: string | null; projection?: Audience },
): Promise<StockCheckCardView> {
  const qs = new URLSearchParams();
  if (params?.location) qs.set("location", params.location);
  if (params?.requestedQuantity) qs.set("requestedQuantity", params.requestedQuantity);
  if (params?.projection) qs.set("projection", params.projection);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiRequest<StockCheckCardView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/pricing/stock/${encodeURIComponent(entityId)}${suffix}`,
  );
}

export function recordStockDecision(
  workspaceId: string,
  input: {
    entityId: string;
    action: "continue" | "skip";
    quantity?: string | number | null;
    requestedQuantity?: string | number | null;
    location?: string;
    basis?: "available_to_sell" | "physical_on_hand" | "service_capacity";
    unit?: string;
    expectedRevision?: number;
    idempotencyKey?: string;
    threadId?: string | null;
    rfqLineId?: string | null;
    notes?: string | null;
  },
): Promise<{
  action: "continue" | "skip";
  deferred: boolean;
  observationId: string | null;
  snapshot: StockCheckCardView;
}> {
  return apiRequest(`/workspaces/${encodeURIComponent(workspaceId)}/pricing/stock/decisions`, {
    method: "POST",
    body: JSON.stringify({
      ...input,
      idempotencyKey: input.idempotencyKey ?? randomKey("stock"),
    }),
  });
}

export function getWorkspaceTaxSettings(workspaceId: string): Promise<WorkspaceTaxSettingsView> {
  return apiRequest<WorkspaceTaxSettingsView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/pricing/tax-settings`,
  );
}

export function updateWorkspaceTaxSettings(
  workspaceId: string,
  input: {
    configured?: boolean;
    taxMode: string;
    defaultRate?: number | string | null;
    taxLabel: string;
    taxInclusive?: boolean;
    defaultCurrency?: string | null;
    approvalThresholdAmount?: number | string | null;
    requireManagerApproval?: boolean;
    enforceSeparationOfDuties?: boolean;
    expectedRevision?: number;
  },
): Promise<WorkspaceTaxSettingsView> {
  return apiRequest<WorkspaceTaxSettingsView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/pricing/tax-settings`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

/* ---------------- Quotations & Explicit Confirmation ---------------- */

export function listQuoteReviews(workspaceId: string, audience: Audience): Promise<QuoteReviewSummary[]> {
  return apiRequest<QuoteReviewSummary[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews?audience=${audience}`,
  );
}

export function getQuoteReview(workspaceId: string, reviewId: string, audience: Audience): Promise<QuoteReviewDetail> {
  return apiRequest<QuoteReviewDetail>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}?audience=${audience}`,
  );
}

export function createQuoteReview(
  workspaceId: string,
  input: {
    threadId?: string | null;
    rfqJobId?: string | null;
    buyerName?: string | null;
    buyerScope?: string | null;
    audience: Audience;
    currency?: string | null;
    lines?: Array<{
      requirementText: string;
      entityId?: string | null;
      itemCode?: string | null;
      itemTitle?: string | null;
      requestedQuantity?: string | null;
      quotedQuantity?: string | null;
      unit?: string | null;
      discountPct?: number;
    }>;
  },
): Promise<QuoteReviewDetail> {
  return apiRequest<QuoteReviewDetail>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function patchQuoteReview(
  workspaceId: string,
  reviewId: string,
  input: {
    expectedRevision: number;
    audience: Audience;
    buyerName?: string | null;
    buyerScope?: string | null;
    buyerDetails?: Record<string, string | null | undefined>;
    currency?: string | null;
    templateId?: string;
    sellerLogoSkipped?: boolean;
    sellerLogoAssetId?: string | null;
    locale?: string;
    cancel?: boolean;
    freightCharge?: {
      mode: "included" | "chargeable" | "waived" | "inapplicable" | "unresolved";
      amount?: string | null;
      currency?: string | null;
      label?: string | null;
      taxable?: boolean;
      payer?: "buyer" | "seller";
    } | null;
    orderDiscount?: {
      mode: "none" | "percent" | "fixed";
      value: string;
    } | null;
    additionalCharges?: QuoteAdditionalCharge[];
    bankDetails?: QuoteBankDetails | null;
    editSource?: "ai" | "manual";
    documentConfig?: QuoteDocumentConfig | null;
    terms?: {
      validityDays?: number;
      paymentTerms?: string;
      deliveryTerms?: string;
      warrantyTerms?: string;
      notes?: string;
      documentConfig?: QuoteDocumentConfig | null;
    };
    lineUpdates?: Array<{
      lineId: string;
      entityId?: string | null;
      ordinal?: number;
      itemTitle?: string;
      itemCode?: string | null;
      description?: string | null;
      quotedQuantity?: string | null;
      unit?: string | null;
      unitPriceOverride?: string | null;
      currencyOverride?: string | null;
      stockStatus?: string;
      location?: string;
      siteName?: string | null;
      shortfallResolution?: "partial" | "alternative" | "other_location" | "lead_time" | "defer" | null;
      discountPct?: number;
      discountAmount?: string | null;
      taxRatePct?: number | null;
      hsnSacCode?: string | null;
      excluded?: boolean;
      excludedAcknowledged?: boolean;
      overrideReason?: string | null;
    }>;
    addLines?: Array<{
      requirementText: string;
      entityId?: string | null;
      itemCode?: string | null;
      itemTitle?: string | null;
      itemKind?: "product_variant" | "service_offering" | "custom_item";
      requestedQuantity?: string | null;
      quotedQuantity?: string | null;
      unit?: string | null;
      location?: string;
      discountPct?: number;
      unitPriceOverride?: string | null;
      currencyOverride?: string | null;
      excluded?: boolean;
      excludedAcknowledged?: boolean;
      overrideReason?: string | null;
    }>;
  },
): Promise<QuoteReviewDetail> {
  return apiRequest<QuoteReviewDetail>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

export function getQuoteRevisionHistory(
  workspaceId: string,
  reviewId: string,
  audience: Audience,
): Promise<QuoteRevisionHistoryResponse> {
  return apiRequest<QuoteRevisionHistoryResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/revisions?audience=${encodeURIComponent(audience)}`,
  );
}

export function undoQuoteRevision(
  workspaceId: string,
  reviewId: string,
  expectedRevision: number,
  audience: Audience,
): Promise<QuoteReviewDetail> {
  return apiRequest<QuoteReviewDetail>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/undo`,
    {
      method: "POST",
      body: JSON.stringify({ expectedRevision, audience }),
    },
  );
}

export interface DirectPdfEditRecordView {
  page: number;
  matchedBy: string;
  anchorLabel: string | null;
  originalText: string;
  replacementText: string;
  redactedBox: { x1: number; y1: number; x2: number; y2: number };
  insertedBox: { x1: number; y1: number; x2: number; y2: number };
  fontSize: number;
  originalFontSize: number;
  isBold: boolean;
  align: "left" | "center" | "right";
  textColorHex: string;
  backgroundColorHex: string;
}

export interface DirectPdfEditResponse {
  draftId: string;
  draftCode: string;
  pdfStatus: "ready";
  pdfSha256: string;
  pdfSizeBytes: number;
  pageCount: number;
  editsApplied: DirectPdfEditRecordView[];
  unresolvedRequests: unknown[];
  verification: {
    passed: boolean;
    iterations: number;
    overlapsDetected: number;
    clippingDetected: number;
    readbackVerified: boolean;
    adjustmentsMade: string[];
    warnings: string[];
  };
  durationMs: number;
}

export function directEditDraftPdf(
  workspaceId: string,
  draftId: string,
  input: {
    audience: Audience;
    instruction?: string;
    edits?: Array<{
      mode?: "relative_to_label" | "table_cell" | "exact_text" | "bbox";
      page?: number;
      anchorLabel?: string;
      direction?: "right" | "below" | "auto";
      rowAnchor?: string;
      columnHeader?: string;
      matchText?: string;
      bbox?: [number, number, number, number];
      replacementText: string;
      fontSize?: number;
      colorHex?: string;
      align?: "left" | "center" | "right";
    }>;
  },
): Promise<DirectPdfEditResponse> {
  return apiRequest<DirectPdfEditResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts/${encodeURIComponent(draftId)}/direct-pdf-edit`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function prepareQuoteConfirmation(
  workspaceId: string,
  reviewId: string,
  input: {
    expectedRevision: number;
    audience: Audience;
    acknowledgeUnresolvedExclusions?: boolean;
  },
): Promise<PrepareConfirmationResponse> {
  return apiRequest<PrepareConfirmationResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/prepare-confirmation`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function confirmQuoteDraft(
  workspaceId: string,
  reviewId: string,
  input: {
    challengeId: string;
    expectedRevision: number;
    snapshotDigest: string;
    idempotencyKey?: string;
    audience: Audience;
    ownerTurnId?: string | null;
    caseId?: string | null;
  },
): Promise<ConfirmDraftResponse> {
  return apiRequest<ConfirmDraftResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/confirm-draft`,
    {
      method: "POST",
      body: JSON.stringify({
        challengeId: input.challengeId,
        expectedRevision: input.expectedRevision,
        snapshotDigest: input.snapshotDigest,
        idempotencyKey: input.idempotencyKey ?? randomKey("qdraft"),
        explicitConfirmation: true,
        audience: input.audience,
        ...(input.ownerTurnId ? { ownerTurnId: input.ownerTurnId } : {}),
        ...(input.caseId ? { caseId: input.caseId } : {}),
      }),
    },
  );
}

export function listQuoteDrafts(workspaceId: string, audience: Audience): Promise<QuoteDraftSummary[]> {
  return apiRequest<QuoteDraftSummary[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts?audience=${audience}`,
  );
}

export function getQuoteDraftPdfUrl(workspaceId: string, draftId: string, audience: Audience): string {
  return buildProxyUrl(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts/${encodeURIComponent(draftId)}/pdf?audience=${audience}`,
  );
}

export function listQuoteTemplates(
  workspaceId: string,
  audience: Audience,
  reviewId?: string,
): Promise<TemplateSelectionResponse> {
  const qs = new URLSearchParams({ audience });
  if (reviewId) qs.set("reviewId", reviewId);
  return apiRequest<TemplateSelectionResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/templates?${qs.toString()}`,
  );
}

export function getQuoteReviewPreview(
  workspaceId: string,
  reviewId: string,
  audience: Audience,
  templateId?: string,
): Promise<{
  templateId: string;
  templateName: string;
  orientation: "portrait" | "landscape";
  html: string;
  totals?: QuoteReviewDetail["totals"];
}> {
  const qs = new URLSearchParams({ audience });
  if (templateId) qs.set("templateId", templateId);
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/preview?${qs.toString()}`,
  );
}

export function getDraftPdfStatus(
  workspaceId: string,
  draftId: string,
  audience: Audience,
): Promise<DraftPdfStatusView> {
  return apiRequest<DraftPdfStatusView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts/${encodeURIComponent(draftId)}/status?audience=${audience}`,
  );
}

export function retryDraftPdf(
  workspaceId: string,
  draftId: string,
  audience: Audience,
): Promise<DraftPdfStatusView> {
  return apiRequest<DraftPdfStatusView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts/${encodeURIComponent(draftId)}/retry-pdf?audience=${audience}`,
    { method: "POST" },
  );
}

export function getSellerLogo(workspaceId: string): Promise<SellerLogoResolution> {
  return apiRequest<SellerLogoResolution>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/logo`,
  );
}

export async function uploadSellerLogo(
  workspaceId: string,
  file: File,
): Promise<{ id: string; sha256: string; contentType: string; sizeBytes: number; widthPx: number; heightPx: number }> {
  const bytes = await file.arrayBuffer();
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  const dataBase64 = btoa(binary);
  return apiRequest(`/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/logo`, {
    method: "POST",
    body: JSON.stringify({ dataBase64 }),
  });
}

export function removeSellerLogo(workspaceId: string): Promise<{ removed: boolean }> {
  return apiRequest(`/workspaces/${encodeURIComponent(workspaceId)}/quotations/brand/logo`, {
    method: "DELETE",
  });
}

export function getStockSnapshotsBulk(
  workspaceId: string,
  input: {
    projection: Audience;
    items: Array<{ entityId: string; location?: string; requestedQuantity?: string | null }>;
  },
): Promise<StockCheckCardView[]> {
  return apiRequest<StockCheckCardView[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/pricing/stock/bulk`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function getThreadWorkflow(
  workspaceId: string,
  threadId: string,
  audience: Audience,
): Promise<import("@/lib/conversations/api").ThreadWorkflowResponse> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/threads/${encodeURIComponent(threadId)}/workflow?audience=${audience}`,
  );
}

export function commitWorkflowAction(
  workspaceId: string,
  threadId: string,
  actionId: string,
  input: {
    expectedRevision: number;
    audience: Audience;
    decision:
    | "skip"
    | "verify_stock"
    | "resolve_shortfall"
    | "update_quote_details";
    stockUpdates?: Array<{
      entityId: string;
      quantity: string;
      location?: string;
      basis?: "available_to_sell" | "physical_on_hand" | "service_capacity";
      unit?: string;
      expectedRevision?: number;
    }>;
    shortfallChoices?: Array<{
      lineId: string;
      choice: "partial" | "alternative" | "other_location" | "lead_time" | "defer";
      quotedQuantity?: string;
      location?: string;
      note?: string;
    }>;
    quoteDetails?: Record<string, unknown>;
    legacyTurnId?: string;
  },
): Promise<{
  idempotentReplay: boolean;
  receipt: { summary?: string } | null;
  review?: QuoteReviewDetail;
  workflow: import("@/lib/conversations/api").WorkflowInteractionContract | null;
}> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/threads/${encodeURIComponent(threadId)}/workflow/actions/${encodeURIComponent(actionId)}/commit`,
    {
      method: "POST",
      body: JSON.stringify({
        ...input,
        idempotencyKey: randomKey("wfact"),
      }),
    },
  );
}

/* ---------------- Manager Approvals ---------------- */

export function listQuoteApprovals(workspaceId: string, status?: string): Promise<QuoteApprovalItem[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiRequest<QuoteApprovalItem[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/approvals${qs}`,
  );
}

export function decideQuoteApproval(
  workspaceId: string,
  approvalId: string,
  input: { decision: "approved" | "rejected" | "revision_requested"; note?: string },
): Promise<{ id: string; status: string; decidedAt: string }> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/approvals/${encodeURIComponent(approvalId)}/decision`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

/* ---------------- Isolated RFQ & Quotation Intelligent Libraries ---------------- */

export interface RfqDocumentIntelligenceView {
  clientNames: string[];
  emails: string[];
  phones: string[];
  gstins: string[];
  taxIds: string[];
  documentDates: string[];
  documentDateLabels: string[];
  referenceNumbers: string[];
  locations: string[];
  itemCodes: string[];
  keywords: string[];
  shortSummary: string;
  rawExcerpt?: string | null;
}

export interface RfqLibraryFileItem {
  attachmentId: string;
  fileName: string;
  format: string;
  status: string;
  linesCount: number;
  unreadableCount: number;
}

export interface RfqLibraryLinkedDraftSummary {
  id: string;
  reviewId: string;
  draftCode: string;
  versionNumber: number;
  approvalStatus: string;
  pdfStatus: string;
  createdAt: string;
}

export interface RfqLibraryItem {
  id: string;
  threadId: string | null;
  threadTitle: string | null;
  turnId: string | null;
  effectiveAudience: Audience;
  status: string;
  totalRegions: number;
  totalLines: number;
  processedLines: number;
  verifiedCount: number;
  clarificationCount: number;
  unmatchedCount: number;
  failedCount: number;
  summaryText: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdByRole: string | null;
  isOwnJob: boolean;
  createdAt: string;
  completedAt: string | null;
  files: RfqLibraryFileItem[];
  intelligence: RfqDocumentIntelligenceView;
  quoteLinkage: {
    quotationStatus: "quoted" | "in_review" | "not_generated";
    reviewCount: number;
    draftCount: number;
    latestReviewId: string | null;
    latestReviewStatus: string | null;
    latestDraftId: string | null;
    latestDraftCode: string | null;
    latestDraftApprovalStatus: string | null;
    latestDraftPdfStatus: string | null;
    latestDraftGrandTotal: string | null;
    latestDraftCurrency: string | null;
    linkedDrafts: RfqLibraryLinkedDraftSummary[];
  };
  matchScore: number;
  matchReasons: string[];
}

export interface RfqLibraryResponse {
  items: RfqLibraryItem[];
  total: number;
  stats: {
    totalRfqs: number;
    quotedCount: number;
    inReviewCount: number;
    notGeneratedCount: number;
    attentionCount: number;
  };
}

export interface QuotationDraftLibraryItem {
  id: string;
  reviewId: string;
  threadId: string | null;
  threadTitle: string | null;
  rfqJobId: string | null;
  linkedRfqFileNames: string[];
  versionNumber: number;
  draftCode: string;
  lifecycleState?: "draft" | "pending_approval" | "approved" | "issued" | string;
  issuedAt?: string | null;
  effectiveAudience: Audience;
  buyerName: string | null;
  contactName: string | null;
  buyerEmail: string | null;
  buyerPhone: string | null;
  buyerTaxId: string | null;
  buyerLocation: string | null;
  referenceNumber: string | null;
  projectTitle: string | null;
  validUntil: string | null;
  currency: string | null;
  approvalStatus: string;
  snapshotDigest: string;
  templateId: string;
  pdfStatus: string;
  pdfPageCount: number | null;
  pdfSizeBytes: number | null;
  lineCount: number;
  totals: CommercialTotalsView;
  shortSummary: string;
  keywords: string[];
  createdBy: string | null;
  createdByName: string | null;
  createdByRole: string | null;
  isOwnDraft: boolean;
  createdAt: string;
  matchScore: number;
  matchReasons: string[];
}

export interface QuotationReviewLibraryItem {
  id: string;
  threadId: string | null;
  threadTitle: string | null;
  rfqJobId: string | null;
  linkedRfqFileNames: string[];
  buyerName: string | null;
  contactName: string | null;
  buyerEmail: string | null;
  buyerTaxId: string | null;
  effectiveAudience: Audience;
  currency: string | null;
  status: string;
  revision: number;
  templateId: string;
  totals: CommercialTotalsView;
  unresolvedCount: number;
  lineCount: number;
  draftCount: number;
  shortSummary: string;
  createdBy: string | null;
  createdByName: string | null;
  createdByRole: string | null;
  isOwnReview: boolean;
  createdAt: string;
  updatedAt: string;
  matchScore: number;
  matchReasons: string[];
}

export interface UnmatchedRfqHint {
  rfqJobId: string;
  fileNames: string[];
  threadId: string | null;
  threadTitle: string | null;
  status: string;
  hasActiveReview: boolean;
  reviewId: string | null;
  shortSummary: string;
  createdAt: string;
}

export interface QuotationLibraryResponse {
  drafts: QuotationDraftLibraryItem[];
  reviews: QuotationReviewLibraryItem[];
  totalDrafts: number;
  totalReviews: number;
  unmatchedRfqHints: UnmatchedRfqHint[];
  stats: {
    totalDrafts: number;
    readyPdfCount: number;
    pendingApprovalCount: number;
    totalReviews: number;
  };
}

export interface RfqLibraryFilterParams {
  audience: Audience;
  q?: string;
  status?: "all" | "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
  quoteStatus?: "all" | "quoted" | "in_review" | "not_generated";
  threadId?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export function listRfqLibrary(
  workspaceId: string,
  params: RfqLibraryFilterParams,
): Promise<RfqLibraryResponse> {
  const qs = new URLSearchParams({ audience: params.audience });
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.status && params.status !== "all") qs.set("status", params.status);
  if (params.quoteStatus && params.quoteStatus !== "all") qs.set("quoteStatus", params.quoteStatus);
  if (params.threadId) qs.set("threadId", params.threadId);
  if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
  if (params.dateTo) qs.set("dateTo", params.dateTo);
  if (params.limit) qs.set("limit", String(params.limit));
  return apiRequest<RfqLibraryResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/library?${qs.toString()}`,
  );
}

export interface QuotationLibraryFilterParams {
  audience: Audience;
  q?: string;
  threadId?: string;
  rfqJobId?: string;
  approvalStatus?: string;
  linkedToRfq?: "all" | "rfq_only" | "direct_only";
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export function listQuotationLibrary(
  workspaceId: string,
  params: QuotationLibraryFilterParams,
): Promise<QuotationLibraryResponse> {
  const qs = new URLSearchParams({ audience: params.audience });
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.threadId) qs.set("threadId", params.threadId);
  if (params.rfqJobId) qs.set("rfqJobId", params.rfqJobId);
  if (params.approvalStatus && params.approvalStatus !== "all") qs.set("approvalStatus", params.approvalStatus);
  if (params.linkedToRfq && params.linkedToRfq !== "all") qs.set("linkedToRfq", params.linkedToRfq);
  if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
  if (params.dateTo) qs.set("dateTo", params.dateTo);
  if (params.limit) qs.set("limit", String(params.limit));
  return apiRequest<QuotationLibraryResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/library?${qs.toString()}`,
  );
}

/* ------------------------------------------- Phase 6 Quotation Workspace API -- */

export type QuoteTypedCommandPayload =
  | {
      kind: "update_quantity";
      lineId?: string;
      ordinal?: number;
      quotedQuantity: string;
      unit?: string | null;
    }
  | { kind: "apply_discount"; lineId?: string; discountPct: number }
  | {
      kind: "replace_item";
      lineId: string;
      entityId: string;
      itemCode?: string | null;
      itemTitle?: string | null;
      requestedCode?: string | null;
      reason?: string;
    }
  | {
      kind: "update_terms";
      validityDays?: number;
      paymentTerms?: string;
      deliveryTerms?: string;
      warrantyTerms?: string;
      notes?: string;
    }
  | {
      kind: "update_freight";
      freightCharge: {
        mode: "included" | "chargeable" | "waived" | "inapplicable" | "unresolved";
        amount?: string | null;
        currency?: string | null;
        label?: string | null;
        taxable?: boolean;
        payer?: "buyer" | "seller" | "shared";
      };
    }
  | {
      kind: "update_buyer";
      customerId?: string | null;
      buyerName?: string | null;
      buyerDetails?: Record<string, string | null | undefined>;
    }
  | { kind: "update_template"; templateId: string }
  | { kind: "exclude_line"; lineId: string; excluded: boolean; reason?: string };

export interface QuoteCommandDiff {
  revisionFrom: number;
  revisionTo: number;
  changes: Array<{ field: string; before: string | null; after: string | null }>;
}

export function applyQuoteCommand(
  workspaceId: string,
  reviewId: string,
  input: {
    expectedRevision: number;
    audience: Audience;
    idempotencyKey?: string;
    command: QuoteTypedCommandPayload;
  },
): Promise<{ review: QuoteReviewDetail; diff: QuoteCommandDiff }> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/command`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function issueQuoteDraft(
  workspaceId: string,
  draftId: string,
  input: { audience: Audience; idempotencyKey?: string; approveAndIssue?: boolean },
): Promise<{
  draftId: string;
  draftCode: string;
  lifecycleState: "issued";
  issuedAt: string;
  issuedSha256: string;
  issuedSizeBytes: number;
  issuedPageCount: number | null;
  idempotentReplay: boolean;
}> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/drafts/${encodeURIComponent(draftId)}/issue`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function reviseQuoteReview(
  workspaceId: string,
  reviewId: string,
  input: { audience: Audience; reason?: string },
): Promise<QuoteReviewDetail> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/revise`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export interface QuoteNoteView {
  id: string;
  review_id: string;
  draft_id: string | null;
  author_user_id: string | null;
  body: string;
  visibility: string;
  created_at: string;
}

export function listQuoteNotes(
  workspaceId: string,
  reviewId: string,
  audience: Audience,
): Promise<QuoteNoteView[]> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/notes?audience=${audience}`,
  );
}

export function addQuoteNote(
  workspaceId: string,
  reviewId: string,
  input: { body: string; visibility?: "internal_only" | "team"; draftId?: string | null },
): Promise<QuoteNoteView> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/notes`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export interface QuoteLinkedDocumentView {
  id: string;
  review_id: string;
  draft_id: string | null;
  document_role: string;
  title: string;
  file_name: string | null;
  sha256: string | null;
  size_bytes: number | null;
  version_label: string | null;
  audience: string;
  source_ref_id: string | null;
  created_at: string;
}

export function listQuoteLinkedDocuments(
  workspaceId: string,
  reviewId: string,
  audience: Audience,
): Promise<QuoteLinkedDocumentView[]> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/documents?audience=${audience}`,
  );
}

export function addQuoteLinkedDocument(
  workspaceId: string,
  reviewId: string,
  input: {
    documentRole:
      | "rfq_source"
      | "quote_draft_pdf"
      | "quote_issued_pdf"
      | "purchase_order"
      | "proforma"
      | "invoice"
      | "supporting";
    title: string;
    fileName?: string | null;
    versionLabel?: string | null;
    audience?: "buyer" | "internal";
    sourceRefId?: string | null;
  },
): Promise<QuoteLinkedDocumentView> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/quotations/reviews/${encodeURIComponent(reviewId)}/documents`,
    { method: "POST", body: JSON.stringify(input) },
  );
}
