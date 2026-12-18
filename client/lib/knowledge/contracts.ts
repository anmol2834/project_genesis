import type { KnowledgeCategorySlug } from "@/components/workspace/workspace-data";

export type KnowledgeCapability =
  | "knowledge.read"
  | "knowledge.import"
  | "knowledge.review"
  | "knowledge.publish"
  | "knowledge.export";

export type ImportLifecycleState =
  | "selected_locally"
  | "uploading"
  | "uploaded"
  | "processing"
  | "needs_review"
  | "published"
  | "failed"
  | "version_conflict";

export type SearchIndexState =
  | "not_indexed"
  | "indexing"
  | "search_ready"
  | "stale";

export type CommercialFreshnessState = "current" | "stale" | "unknown";

export type VisibilityScope = "public" | "buyer_facing" | "internal_only";

export type PublishMode = "incremental_merge" | "full_replacement";

export type CommercialValueState =
  | { kind: "numeric"; amount: number; currency: string; formatted: string }
  | { kind: "zero"; amount: 0; currency: string; formatted: string }
  | { kind: "unknown"; reason: string };

export type TaxClassificationState =
  | { kind: "taxable_rate"; ratePct: number }
  | { kind: "zero_rated"; scheme: string }
  | { kind: "exempt"; authorityNote: string }
  | { kind: "unknown"; reason: string }
  | { kind: "pending_finance"; reason: string };

export interface EvidenceReference {
  evidenceId: string;
  sourceId: string;
  sourceName: string;
  versionLabel: string;
  locatorType: "cell" | "passage" | "manual_field";
  sheetName?: string;
  cellRef?: string;
  rowOrdinal?: number;
  pageNumber?: number;
  sectionHeading?: string;
  fieldKey?: string;
  rawValueDisplay: string;
  rawCellType: "string" | "number" | "currency" | "boolean" | "blank";
  normalizedValueDisplay: string | null;
  decisionNote: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  visibility: VisibilityScope;
}

export interface KnowledgeSourceVersion {
  versionId: string;
  versionNumber: number;
  status: ImportLifecycleState;
  indexState: SearchIndexState;
  createdAt: string;
  createdBy: string;
  summaryNote: string;
  rowCount: number | null;
}

export interface KnowledgeSourceSummary {
  sourceId: string;
  displayName: string;
  categorySlug: KnowledgeCategorySlug;
  docType: "XLSX" | "XLS" | "CSV" | "PDF" | "DOCX" | "JSON" | "MD" | "MANUAL";
  versionNumber: number;
  importState: ImportLifecycleState;
  indexState: SearchIndexState;
  commercialFreshness: CommercialFreshnessState;
  visibility: VisibilityScope;
  uploadedAt: string;
  effectiveFrom: string | null;
  lastCommercialUpdateAt: string | null;
  recordCount: number;
  reviewIssueCount: number;
  pinnedByUser: boolean;
  summary: string;
  tags: readonly string[];
  activeImportId?: string;
  versions: readonly KnowledgeSourceVersion[];
  /**
   * Business model of the workspace when this source was added. Lets
   * ingestion and retrieval keep product and service knowledge apart even if
   * the workspace later changes its business type.
   */
  businessType?: "product" | "service" | "hybrid" | null;
}

export interface CategoryOverviewSummary {
  slug: KnowledgeCategorySlug;
  label: string;
  requiredForOnboarding: boolean;
  onboardingSatisfied: boolean;
  sourceCount: number;
  pendingReviewCount: number;
  lastUpdatedAt: string | null;
  /** Server only: sources with a published version / with an active search index. */
  publishedSourceCount?: number;
  searchReadySourceCount?: number;
}

/**
 * Uploaded, published and search-ready are different facts and are never
 * merged into one number: a published source is not answerable until its
 * index generation is active.
 */
export interface KnowledgeCounts {
  uploadedSources: number;
  publishedSources: number;
  searchReadySources: number;
  indexingSources: number;
  publishedRecords: number;
  searchReadyChunks: number;
}

/** The effective limits, shown before any byte is transferred. */
export interface KnowledgeUploadLimits {
  maxBytes: number;
  maxRowsPerFile: number;
  maxDocumentPages: number;
  acceptedFormats: Readonly<Partial<Record<KnowledgeCategorySlug, readonly string[]>>>;
  storageConfigured: boolean;
}

export interface KnowledgeReadinessResponse {
  workspaceId: string;
  companyInfoCompleted: boolean;
  productsOrServicesCompleted: boolean;
  isWorkspaceUnlocked: boolean;
  missingRequiredCategories: readonly ("company-info" | "products-services")[];
}

export interface KnowledgeOverviewResponse {
  workspaceId: string;
  workspaceSlug: string;
  /** Mirrors the workspace's business type; null when not chosen yet. */
  businessType: "product" | "service" | "hybrid" | null;
  serviceCatalogMode: "mixed" | "services_only";
  companyInfoCompleted: boolean;
  productsOrServicesCompleted: boolean;
  totalSources: number;
  totalPendingReview: number;
  counts?: KnowledgeCounts;
  categories: readonly CategoryOverviewSummary[];
  reviewQueue: readonly {
    importId: string;
    sourceId: string;
    sourceName: string;
    categorySlug: KnowledgeCategorySlug;
    issueCount: number;
    headline: string;
    updatedAt: string;
    /** Server only: "fix" = blocking problems remain; "publish" = mapped automatically, waiting for an owner/admin. */
    needsAction?: "fix" | "publish";
  }[];
}

export type MappingResolutionStatus =
  | "auto_matched"
  | "needs_confirmation"
  | "resolved"
  | "skipped";

export interface MappingColumnProposal {
  columnId: string;
  sheetId: string;
  columnIndex: number;
  sourceHeader: string;
  sampleRawCells: readonly {
    cellRef: string;
    rawDisplay: string;
    rawType: "string" | "number" | "currency" | "blank";
    normalizedPreview: string | null;
  }[];
  detectedUnit: string | null;
  proposedTargetField: string | null;
  availableTargetFields: readonly { key: string; label: string; group: string }[];
  customFieldSpec: {
    enabled: boolean;
    fieldKey: string;
    dataType: "text" | "decimal" | "integer" | "unit" | "date" | "boolean";
    unit: string;
  };
  skipReason: string | null;
  status: MappingResolutionStatus;
  ambiguityQuestion: string | null;
  ambiguityOptions?: readonly {
    targetField: string;
    label: string;
  }[];
  reopenedByCurrencyChange?: boolean;
  /** Server only: mapped | attribute (a new field created from the column) | ignored ... */
  outcome?: string;
  /** Server only: how the mapping was decided (model, exact, template, attribute ...). */
  origin?: string | null;
  /** Server only: the automatic mapper's explanation of what it decided. */
  autoDecision?: string | null;
}

export interface ImportSheetInventory {
  sheetId: string;
  sheetName: string;
  rowCount: number;
  detectedCategorySlug: KnowledgeCategorySlug;
}

export interface ReviewIssueGroup {
  issueId: string;
  severity: "blocking_error" | "warning";
  title: string;
  description: string;
  sampleCellRefs: readonly string[];
  rowCount?: number;
  columnId?: string;
  resolved: boolean;
  /** Server only: machine code of the issue (e.g. duplicate_auto_resolved). */
  code?: string;
}

export interface ReadinessLedger {
  totalRows: number;
  acceptedRows: number;
  publishedRows: number;
  duplicateRows: number;
  excludedRows: number;
  needsReviewRows: number;
  invalidRows: number;
  customAttributeCount: number;
  searchableReadyRows: number;
  commercialReadyRows: number;
  quoteReadyRows: number;
}

export interface ImportRunDetail {
  importId: string;
  sourceId: string;
  sourceName: string;
  primaryCategorySlug: KnowledgeCategorySlug;
  importState: ImportLifecycleState;
  indexState: SearchIndexState;
  sourceCurrency: "INR" | "USD" | "EUR";
  /** Groups of target fields where at least one must be mapped (see field-schema). */
  requiredFieldGroups?: ReadonlyArray<readonly string[]>;
  /** Total data rows in the file (previews only hold the first few). */
  totalRowCount?: number;
  expectedVersion: number;
  serverVersion: number;
  uploadProgressPct: number;
  processingProgressPct: number;
  indexingProgressPct: number;
  /** Server-reported stage within parse / publish / index pipeline. */
  importStage?: string;
  expectedChunks?: number;
  embeddedChunks?: number;
  blockingIssueCount?: number;
  indexJobStatus?: string | null;
  indexError?: string | null;
  publishMode: PublishMode;
  errorMessage: string | null;
  /** Server only: raw review status (queued, processing, needs_review, ready, publishing, published, superseded, failed). */
  reviewState?: string;
  errorCode?: string | null;
  currencyConfirmed?: boolean;
  rowOutcomes?: Readonly<Record<string, number>>;
  readinessLedger?: ReadinessLedger;
  sheets: readonly ImportSheetInventory[];
  columns: readonly MappingColumnProposal[];
  issues: readonly ReviewIssueGroup[];
  lastUpdatedAt: string;
}

export interface KnowledgeCategoryRecord {
  recordId: string;
  sourceId: string;
  categorySlug: KnowledgeCategorySlug;
  title: string;
  subtitle: string;
  visibility: VisibilityScope;
  statusLabel: string;
  commercialPrice?: CommercialValueState;
  stockOrCapacity?: {
    kind: "numeric" | "zero" | "unknown";
    available: number | null;
    unitLabel: string;
  };
  taxState?: TaxClassificationState;
  metadataPairs: readonly { label: string; value: string }[];
  evidence: EvidenceReference;
  /** For catalog records: whether this row describes a product or a service. */
  catalogKind?: "product" | "service" | null;
  /**
   * Canonical field values keyed by target field (e.g. "service.rate"),
   * filled from the column mapping or the entry form: the structured shape an
   * AI retrieval layer should index, alongside the human-readable pairs.
   */
  fields?: Readonly<Record<string, string>>;
}

export interface SourceDetailResponse {
  source: KnowledgeSourceSummary;
  records: readonly KnowledgeCategoryRecord[];
  totalRecords: number;
  page: number;
  pageSize: number;
}

export interface LocalFileStageInput {
  categorySlug: KnowledgeCategorySlug;
  fileName: string;
  fileSizeBytes: number;
  extension: string;
  tags: readonly string[];
  visibility: VisibilityScope;
  /** The selected file: the API adapter uploads its bytes. */
  file?: Blob;
  /** Text of a CSV, used only by the in-memory adapter's preview. */
  csvText?: string;
  /** Upload a new version of an existing source. */
  sourceId?: string;
  /** Optional callback for live upload byte progress (0-100). */
  onUploadProgress?: (progress: {
    pct: number;
    loadedBytes: number;
    totalBytes: number;
  }) => void;
}

export interface ServiceOfferingSubmission {
  kind: "service";
  serviceCode: string;
  serviceName: string;
  scopeSummary: string;
  exclusions: string;
  billingBasis: "hourly" | "per_visit" | "fixed_milestone";
  durationMinutes: number;
  serviceAreas: string;
  requiredSkill: string;
  rateAmount: number | null;
  rateExplicitZero?: boolean;
  currency: "INR" | "USD" | "EUR";
  dailyCapacitySlots: number | null;
  visibility: VisibilityScope;
}

export interface ProductVariantSubmission {
  kind: "product";
  sku: string;
  productName: string;
  variant: string;
  unit: string;
  specsAndConditions: string;
  priceAmount: number | null;
  currency: "INR" | "USD" | "EUR";
  onHandQty: number | null;
  visibility: VisibilityScope;
}
