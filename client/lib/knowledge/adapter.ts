import type { BusinessType } from "@/lib/api/client";
import {
  KNOWLEDGE_CATEGORIES,
  type KnowledgeCategorySlug,
} from "@/components/workspace/workspace-data";
import type {
  CategoryOverviewSummary,
  CommercialValueState,
  ImportRunDetail,
  KnowledgeCategoryRecord,
  KnowledgeOverviewResponse,
  KnowledgeReadinessResponse,
  KnowledgeSourceSummary,
  KnowledgeUploadLimits,
  LocalFileStageInput,
  MappingColumnProposal,
  ProductVariantSubmission,
  PublishMode,
  ReviewIssueGroup,
  ServiceOfferingSubmission,
  SourceDetailResponse,
  VisibilityScope,
} from "./contracts";
import { parseCsv } from "./csv";
import {
  allowedCatalogKinds,
  detectCurrency,
  proposeMappings,
  requiredFieldGroups,
  rowCatalogKind,
  targetFieldsFor,
  type TargetField,
} from "./field-schema";

export interface KnowledgeScope {
  userId: string;
  workspaceId: string;
  workspaceSlug: string;
  companyName: string;
  /**
   * The workspace's business model (server-owned). Decides which catalog is
   * collected: service offerings, product SKUs or both. null = not chosen yet
   * (pre-existing workspaces), which behaves like "hybrid".
   */
  businessType: BusinessType | null;
  capabilities: readonly string[];
}

export interface KnowledgeDataProvider {
  getReadiness(scope: KnowledgeScope): Promise<KnowledgeReadinessResponse>;
  getOverview(scope: KnowledgeScope): Promise<KnowledgeOverviewResponse>;
  /** Effective upload limits, known before any transfer. */
  getUploadLimits(scope: KnowledgeScope): Promise<KnowledgeUploadLimits>;
  listCategorySources(
    scope: KnowledgeScope,
    params: {
      categorySlug: KnowledgeCategorySlug;
      search?: string;
      status?: string;
      page?: number;
      pageSize?: number;
    }
  ): Promise<{
    items: readonly KnowledgeSourceSummary[];
    total: number;
    page: number;
    pageSize: number;
  }>;
  getSourceDetail(
    scope: KnowledgeScope,
    params: { sourceId: string; page?: number; pageSize?: number; search?: string }
  ): Promise<SourceDetailResponse | null>;
  /** Every source in the workspace, newest first (library and AI context views). */
  listAllSources(scope: KnowledgeScope): Promise<readonly KnowledgeSourceSummary[]>;
  stageFile(
    scope: KnowledgeScope,
    input: LocalFileStageInput
  ): Promise<{
    source: KnowledgeSourceSummary;
    importRun: ImportRunDetail | null;
    importId?: string | null;
  }>;
  submitServiceOrProduct(
    scope: KnowledgeScope,
    submission: ServiceOfferingSubmission | ProductVariantSubmission
  ): Promise<{ source: KnowledgeSourceSummary; record: KnowledgeCategoryRecord }>;
  submitCategoryManualRecord(
    scope: KnowledgeScope,
    input: {
      categorySlug: KnowledgeCategorySlug;
      title: string;
      summary: string;
      fields: Record<string, string>;
      visibility: VisibilityScope;
    }
  ): Promise<{ source: KnowledgeSourceSummary; record: KnowledgeCategoryRecord }>;
  setServiceOnlyMode(scope: KnowledgeScope, enabled: boolean): Promise<void>;
  toggleSourcePin(scope: KnowledgeScope, sourceId: string): Promise<void>;
  deleteSource(scope: KnowledgeScope, sourceId: string): Promise<void>;
  getImportRun(
    scope: KnowledgeScope,
    importId: string
  ): Promise<ImportRunDetail | null>;
  updateColumnMapping(
    scope: KnowledgeScope,
    input: {
      importId: string;
      columnId: string;
      targetField: string | null;
      skipReason?: string | null;
      customFieldSpec?: {
        enabled: boolean;
        fieldKey: string;
        dataType: "text" | "decimal" | "integer" | "unit" | "date" | "boolean";
        unit: string;
      };
    }
  ): Promise<ImportRunDetail>;
  switchImportCurrency(
    scope: KnowledgeScope,
    importId: string,
    currency: "INR" | "USD" | "EUR"
  ): Promise<ImportRunDetail>;
  setSheetCategory(
    scope: KnowledgeScope,
    input: {
      importId: string;
      sheetId: string;
      categorySlug: KnowledgeCategorySlug;
    }
  ): Promise<ImportRunDetail>;
  setPublishMode(
    scope: KnowledgeScope,
    importId: string,
    mode: PublishMode
  ): Promise<ImportRunDetail>;
  resolveReviewIssue(
    scope: KnowledgeScope,
    importId: string,
    issueId: string
  ): Promise<ImportRunDetail>;
  commitImportPublication(
    scope: KnowledgeScope,
    input: { importId: string; publishValidOnly?: boolean }
  ): Promise<ImportRunDetail>;
  retryImport?(
    scope: KnowledgeScope,
    importId: string
  ): Promise<ImportRunDetail>;
}

interface WorkspaceKnowledgeState {
  serviceCatalogMode: "mixed" | "services_only";
  sources: KnowledgeSourceSummary[];
  records: KnowledgeCategoryRecord[];
  imports: Map<string, ImportRunDetail>;
}

/** Collision-free ids, even for several files staged in the same millisecond. */
function newId(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

function colLetter(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

const fieldLabel = (fields: readonly TargetField[], key: string | null) =>
  fields.find((f) => f.key === key)?.label ?? key ?? "";

function buildColumns(
  headers: readonly string[],
  sampleRows: readonly string[][],
  fields: readonly TargetField[],
  hasData: boolean
): MappingColumnProposal[] {
  const proposals = proposeMappings(headers, fields);
  const available = fields.map(({ key, label, group }) => ({ key, label, group }));
  return headers.map((header, idx) => {
    const colCh = colLetter(idx);
    const proposal = proposals[idx];
    const sampleRawCells = hasData
      ? sampleRows.slice(0, 3).map((row, rIdx) => {
          const raw = row[idx] ?? "";
          return {
            cellRef: `${colCh}${rIdx + 2}`,
            rawDisplay: raw || "(blank)",
            rawType: (raw
              ? Number.isFinite(Number(raw.replace(/[₹$€,\s]/g, "")))
                ? "number"
                : "string"
              : "blank") as "string" | "number" | "currency" | "blank",
            normalizedPreview: raw || null,
          };
        })
      : [
          {
            cellRef: `${colCh}2`,
            rawDisplay: "(Preview after upload)",
            rawType: "string" as const,
            normalizedPreview: null,
          },
        ];
    return {
      columnId: `col-${idx}-${header.toLowerCase().replace(/[^a-z0-9]/g, "") || "blank"}`,
      sheetId: "sheet-primary",
      columnIndex: idx,
      sourceHeader: header,
      sampleRawCells,
      detectedUnit: null,
      proposedTargetField: proposal.targetField,
      availableTargetFields: available,
      customFieldSpec: { enabled: false, fieldKey: "", dataType: "text", unit: "" },
      skipReason: null,
      // An unsure guess is pre-selected but still waits for the user to confirm it.
      status: proposal.targetField && proposal.confident ? "auto_matched" : "needs_confirmation",
      ambiguityQuestion: proposal.targetField
        ? proposal.confident
          ? null
          : `Matched "${header}" to ${fieldLabel(fields, proposal.targetField)}. Change it if that's wrong.`
        : `Choose where "${header}" belongs, or skip it. Unmapped columns are kept as extra details.`,
    };
  });
}

/** Unmapped columns are warnings; a missing identifying column blocks publishing. */
function buildIssues(
  columns: readonly MappingColumnProposal[],
  required: ReadonlyArray<readonly string[]>,
  fields: readonly TargetField[]
): ReviewIssueGroup[] {
  const mapped = new Set(
    columns.filter((c) => c.status !== "skipped" && c.proposedTargetField).map((c) => c.proposedTargetField)
  );
  const missing = required
    .filter((group) => !group.some((key) => mapped.has(key)))
    .map((group) => ({
      issueId: `iss-required-${group.join("-")}`,
      severity: "blocking_error" as const,
      title: `No column for ${group.map((k) => fieldLabel(fields, k)).join(" or ")}`,
      description: `Map one column to ${group.map((k) => fieldLabel(fields, k)).join(" or ")} so each row can be identified.`,
      sampleCellRefs: [],
      resolved: false,
    }));
  const unmapped = columns
    .filter((c) => c.status === "needs_confirmation" && !c.proposedTargetField)
    .map((c) => ({
      issueId: `iss-${c.columnId}`,
      severity: "warning" as const,
      title: `"${c.sourceHeader}" isn't mapped`,
      description: c.ambiguityQuestion ?? `Choose a field for "${c.sourceHeader}" or skip it.`,
      sampleCellRefs: c.sampleRawCells.map((cell) => cell.cellRef),
      columnId: c.columnId,
      resolved: false,
    }));
  return [...missing, ...unmapped];
}

function currencySymbol(currency: "INR" | "USD" | "EUR"): string {
  if (currency === "USD") return "$";
  if (currency === "EUR") return "€";
  return "₹";
}

function toCommercialValue(
  amount: number | null,
  currency: "INR" | "USD" | "EUR",
  reason = "blank_not_specified"
): CommercialValueState {
  if (amount === null) return { kind: "unknown", reason };
  const sym = currencySymbol(currency);
  if (amount === 0) {
    return { kind: "zero", amount: 0, currency, formatted: `${sym}0.00` };
  }
  return {
    kind: "numeric",
    amount,
    currency,
    formatted: `${sym}${amount.toLocaleString("en-IN")}`,
  };
}

function formatNowLabel(): string {
  return new Date().toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function recalculateIssues(imp: ImportRunDetail): ImportRunDetail {
  const mapped = new Set(
    imp.columns.filter((c) => c.status !== "skipped" && c.proposedTargetField).map((c) => c.proposedTargetField)
  );
  const updatedIssues = imp.issues.map((iss) => {
    if (iss.issueId.startsWith("iss-required-")) {
      const group = imp.requiredFieldGroups?.find((g) => `iss-required-${g.join("-")}` === iss.issueId);
      return { ...iss, resolved: Boolean(group?.some((key) => mapped.has(key))) };
    }
    if (!iss.columnId) return iss;
    const col = imp.columns.find((c) => c.columnId === iss.columnId);
    const resolved = Boolean(
      col &&
        (col.status === "resolved" ||
          col.status === "auto_matched" ||
          col.status === "skipped")
    );
    return { ...iss, resolved };
  });
  const blocking = updatedIssues.some(
    (i) => i.severity === "blocking_error" && !i.resolved
  );
  return {
    ...imp,
    issues: updatedIssues,
    importState:
      imp.importState === "published"
        ? "published"
        : blocking
          ? "needs_review"
          : "uploaded",
    lastUpdatedAt: formatNowLabel(),
  };
}

/**
 * Clean empty-initial workspace knowledge provider scoped per `(userId, workspaceId)`.
 * Zero pre-seeded mock/test fixtures — every source and record comes strictly
 * from real user actions or connected backend endpoints.
 */
export function createWorkspaceKnowledgeAdapter(): KnowledgeDataProvider {
  const store = new Map<string, WorkspaceKnowledgeState>();
  const getState = (scope: KnowledgeScope): WorkspaceKnowledgeState => {
    const key = `${scope.userId}:${scope.workspaceId}`;
    let state = store.get(key);
    if (!state) {
      state = {
        serviceCatalogMode: "mixed",
        sources: [],
        records: [],
        imports: new Map(),
      };
      store.set(key, state);
    }
    return state;
  };

  return {
    async getUploadLimits() {
      return {
        maxBytes: 25 * 1024 * 1024,
        maxRowsPerFile: 50_000,
        maxDocumentPages: 400,
        acceptedFormats: {},
        storageConfigured: false,
      };
    },

    async getReadiness(scope) {
      const ov = await this.getOverview(scope);
      const missing: ("company-info" | "products-services")[] = [];
      if (!ov.companyInfoCompleted) missing.push("company-info");
      if (!ov.productsOrServicesCompleted) missing.push("products-services");
      return {
        workspaceId: ov.workspaceId,
        companyInfoCompleted: ov.companyInfoCompleted,
        productsOrServicesCompleted: ov.productsOrServicesCompleted,
        isWorkspaceUnlocked: ov.companyInfoCompleted && ov.productsOrServicesCompleted,
        missingRequiredCategories: missing,
      };
    },

    async getOverview(scope) {
      const state = getState(scope);
      // The workspace business type is authoritative; the manual mode only
      // applies to workspaces that have not chosen one yet.
      const catalogMode: "mixed" | "services_only" = scope.businessType
        ? scope.businessType === "service"
          ? "services_only"
          : "mixed"
        : state.serviceCatalogMode;
      const categories: CategoryOverviewSummary[] = KNOWLEDGE_CATEGORIES.map(
        (cat) => {
          const catSources = state.sources.filter(
            (s) => s.categorySlug === cat.slug
          );
          const readySources = catSources.filter(
            (s) => s.importState === "published" || s.importState === "uploaded"
          );
          const pendingReviewCount = catSources.filter(
            (s) => s.importState === "needs_review"
          ).length;

          const onboardingSatisfied =
            cat.slug === "company-info"
              ? readySources.length > 0
              : cat.slug === "products-services"
                ? catalogMode === "services_only"
                  ? catSources.some((s) => s.tags.includes("Service Offering")) ||
                    readySources.length > 0
                  : readySources.length > 0
                : readySources.length > 0;

          return {
            slug: cat.slug,
            label: cat.label,
            requiredForOnboarding: Boolean(cat.required),
            onboardingSatisfied,
            sourceCount: catSources.length,
            pendingReviewCount,
            lastUpdatedAt: catSources[0]?.uploadedAt ?? null,
          };
        }
      );

      const companyInfoCompleted = Boolean(
        categories.find((c) => c.slug === "company-info")?.onboardingSatisfied
      );
      const productsOrServicesCompleted = Boolean(
        categories.find((c) => c.slug === "products-services")
          ?.onboardingSatisfied
      );

      const reviewQueue = Array.from(state.imports.values())
        .filter((imp) => imp.importState === "needs_review")
        .map((imp) => ({
          importId: imp.importId,
          sourceId: imp.sourceId,
          sourceName: imp.sourceName,
          categorySlug: imp.primaryCategorySlug,
          issueCount: imp.issues.filter((i) => !i.resolved).length,
          headline:
            imp.issues.find((i) => !i.resolved)?.title ?? "Column review pending",
          updatedAt: imp.lastUpdatedAt,
        }));

      return {
        workspaceId: scope.workspaceId,
        workspaceSlug: scope.workspaceSlug,
        businessType: scope.businessType,
        serviceCatalogMode: catalogMode,
        companyInfoCompleted,
        productsOrServicesCompleted,
        totalSources: state.sources.length,
        totalPendingReview: reviewQueue.length,
        categories,
        reviewQueue,
      };
    },

    async listCategorySources(scope, params) {
      const state = getState(scope);
      const needle = (params.search ?? "").trim().toLowerCase();
      const filtered = state.sources.filter((s) => {
        if (s.categorySlug !== params.categorySlug) return false;
        if (params.status && params.status !== "all") {
          if (params.status === "ready" && s.importState === "needs_review") {
            return false;
          }
          if (
            params.status === "needs_review" &&
            s.importState !== "needs_review"
          ) {
            return false;
          }
        }
        if (!needle) return true;
        return (
          s.displayName.toLowerCase().includes(needle) ||
          s.summary.toLowerCase().includes(needle) ||
          s.tags.some((t) => t.toLowerCase().includes(needle))
        );
      });
      const page = Math.max(1, params.page ?? 1);
      const pageSize = params.pageSize ?? 20;
      const start = (page - 1) * pageSize;
      return {
        items: filtered.slice(start, start + pageSize),
        total: filtered.length,
        page,
        pageSize,
      };
    },

    async listAllSources(scope) {
      return [...getState(scope).sources];
    },

    async getSourceDetail(scope, params) {
      const state = getState(scope);
      const source = state.sources.find((s) => s.sourceId === params.sourceId);
      if (!source) return null;
      const q = params.search?.trim().toLowerCase() ?? "";
      const matching = state.records.filter((r) => {
        if (r.sourceId !== params.sourceId) return false;
        if (!q) return true;
        return (
          r.title.toLowerCase().includes(q) ||
          r.subtitle.toLowerCase().includes(q) ||
          r.metadataPairs.some(
            (p) => p.label.toLowerCase().includes(q) || p.value.toLowerCase().includes(q),
          )
        );
      });
      const page = Math.max(1, params.page ?? 1);
      const pageSize = params.pageSize ?? 20;
      const start = (page - 1) * pageSize;
      return {
        source,
        records: matching.slice(start, start + pageSize),
        totalRecords: matching.length,
        page,
        pageSize,
      };
    },

    async stageFile(scope, input) {
      const state = getState(scope);
      const now = formatNowLabel();
      const sourceId = newId("src");
      const extUpper = input.extension.replace(".", "").toUpperCase();
      const docType = (
        ["XLSX", "XLS", "CSV", "PDF", "DOCX", "JSON", "MD"].includes(extUpper)
          ? extUpper
          : "CSV"
      ) as KnowledgeSourceSummary["docType"];

      const isTabular = docType === "CSV" || docType === "XLSX" || docType === "XLS";
      let importRun: ImportRunDetail | null = null;
      const parsedRecords: KnowledgeCategoryRecord[] = [];

      if (isTabular) {
        const parsed = input.csvText ? parseCsv(input.csvText) : null;
        const hasData = Boolean(parsed && parsed.headers.length > 0);
        const headers = hasData ? parsed!.headers : ["Column A", "Column B", "Column C"];
        const sampleDataRows = hasData ? parsed!.rows.slice(0, 5) : [];
        const fields = targetFieldsFor(input.categorySlug, scope.businessType);
        const required = requiredFieldGroups(input.categorySlug, scope.businessType);
        const columns = buildColumns(headers, sampleDataRows, fields, hasData);
        const issues = buildIssues(columns, required, fields);
        const itemTypeCol = columns.find((c) => c.proposedTargetField === "catalog.item_type")?.columnIndex;
        const defaultKind =
          input.categorySlug === "products-services" && scope.businessType && scope.businessType !== "hybrid"
            ? scope.businessType
            : null;

        // Also build preview records from actual CSV rows if readable
        sampleDataRows.forEach((row, rIdx) => {
          const nameCol = columns.find((c) =>
            /\.(name|title|question)$/.test(c.proposedTargetField ?? "")
          )?.columnIndex;
          const primaryTitle = (nameCol !== undefined ? row[nameCol] : row[0]) || `Row ${rIdx + 2}`;
          const recordFields: Record<string, string> = {};
          columns.forEach((c) => {
            if (c.proposedTargetField && row[c.columnIndex]) {
              recordFields[c.proposedTargetField] = row[c.columnIndex];
            }
          });
          const secondary = row[1] || "";
          parsedRecords.push({
            recordId: `${sourceId}-r${rIdx + 2}`,
            sourceId,
            categorySlug: input.categorySlug,
            catalogKind:
              input.categorySlug === "products-services"
                ? defaultKind ?? (itemTypeCol !== undefined ? rowCatalogKind(row[itemTypeCol]) : null)
                : undefined,
            fields: recordFields,
            title: primaryTitle,
            subtitle: secondary || `Row ${rIdx + 2}`,
            visibility: input.visibility,
            statusLabel: issues.some((i) => i.severity === "blocking_error") ? "Needs column mapping" : "Staged",
            metadataPairs: headers.map((h, hIdx) => ({
              label: h,
              value: row[hIdx] || "Blank",
            })),
            evidence: {
              evidenceId: `ev-${sourceId}-r${rIdx + 2}`,
              sourceId,
              sourceName: input.fileName,
              versionLabel: "v1 (Staged locally)",
              locatorType: "cell",
              sheetName: "Sheet 1",
              cellRef: `A${rIdx + 2}`,
              rowOrdinal: rIdx + 2,
              rawValueDisplay: row.join(" | "),
              rawCellType: "string",
              normalizedValueDisplay: primaryTitle,
              decisionNote: "Parsed from selected local tabular file.",
              reviewedBy: null,
              reviewedAt: null,
              visibility: input.visibility,
            },
          });
        });

        const importId = newId("imp");
        importRun = recalculateIssues({
          importId,
          sourceId,
          sourceName: input.fileName,
          primaryCategorySlug: input.categorySlug,
          importState: issues.some((i) => i.severity === "blocking_error") ? "needs_review" : "uploaded",
          indexState: "not_indexed",
          sourceCurrency: hasData ? detectCurrency(headers, parsed!.rows) : "INR",
          requiredFieldGroups: required,
          totalRowCount: parsed?.totalRows ?? 0,
          expectedVersion: 1,
          serverVersion: 1,
          uploadProgressPct: 100,
          processingProgressPct: 100,
          indexingProgressPct: 0,
          publishMode: "incremental_merge",
          errorMessage: null,
          sheets: [
            {
              sheetId: "sheet-primary",
              sheetName: docType === "CSV" ? "CSV Table" : "Sheet 1",
              rowCount: parsed?.totalRows ?? 0,
              detectedCategorySlug: input.categorySlug,
            },
          ],
          columns,
          issues,
          lastUpdatedAt: now,
        });
        state.imports.set(importId, importRun);
      }

      const source: KnowledgeSourceSummary = {
        sourceId,
        displayName: input.fileName,
        categorySlug: input.categorySlug,
        docType,
        versionNumber: 1,
        importState: importRun ? importRun.importState : "selected_locally",
        indexState: "not_indexed",
        commercialFreshness: "unknown",
        visibility: input.visibility,
        uploadedAt: now,
        effectiveFrom: null,
        lastCommercialUpdateAt: null,
        recordCount: parsedRecords.length,
        reviewIssueCount:
          importRun?.issues.filter((i) => !i.resolved).length ?? 0,
        pinnedByUser: false,
        businessType: scope.businessType,
        summary: `${Math.max(1, Math.round(input.fileSizeBytes / 1024))} KB ${docType} · ${
          importRun
            ? "Ready for column mapping"
            : "Selected locally for upload"
        }`,
        tags: input.tags,
        activeImportId: importRun?.importId,
        versions: [
          {
            versionId: newId("ver"),
            versionNumber: 1,
            status: importRun ? importRun.importState : "selected_locally",
            indexState: "not_indexed",
            createdAt: now,
            createdBy: scope.userId,
            summaryNote: "Staged from file upload",
            rowCount: parsedRecords.length,
          },
        ],
      };

      state.sources.unshift(source);
      state.records.unshift(...parsedRecords);
      return { source, importRun };
    },

    async submitServiceOrProduct(scope, submission) {
      // Product and service catalogs stay separate: a service company cannot
      // add SKUs and a product company cannot add service offerings.
      if (!allowedCatalogKinds(scope.businessType).includes(submission.kind)) {
        throw new Error(
          submission.kind === "product"
            ? "This workspace is set up as service-based, so it can't hold products."
            : "This workspace is set up as product-based, so it can't hold service offerings."
        );
      }
      const state = getState(scope);
      const now = formatNowLabel();
      const sourceId = newId("src");
      const isService = submission.kind === "service";

      const rawAmount =
        submission.kind === "service"
          ? submission.rateExplicitZero
            ? 0
            : submission.rateAmount
          : submission.priceAmount;
      const priceState = toCommercialValue(
        rawAmount,
        submission.currency,
        submission.kind === "service" ? "pending_survey" : "blank_not_priced"
      );

      const stockOrCapacity = isService
        ? {
            kind: (submission.dailyCapacitySlots === null
              ? "unknown"
              : submission.dailyCapacitySlots === 0
                ? "zero"
                : "numeric") as "numeric" | "zero" | "unknown",
            available: submission.dailyCapacitySlots,
            unitLabel: "slots/day",
          }
        : {
            kind: (submission.onHandQty === null
              ? "unknown"
              : submission.onHandQty === 0
                ? "zero"
                : "numeric") as "numeric" | "zero" | "unknown",
            available: submission.onHandQty,
            unitLabel: submission.unit,
          };

      const title = isService
        ? `${submission.serviceCode} · ${submission.serviceName}`
        : `${submission.sku} · ${submission.productName}`;

      const source: KnowledgeSourceSummary = {
        sourceId,
        displayName: title,
        categorySlug: "products-services",
        docType: "MANUAL",
        versionNumber: 1,
        importState: "uploaded",
        indexState: "not_indexed",
        commercialFreshness: "current",
        visibility: submission.visibility,
        uploadedAt: now,
        effectiveFrom: now,
        lastCommercialUpdateAt: now,
        recordCount: 1,
        reviewIssueCount: 0,
        pinnedByUser: false,
        businessType: scope.businessType,
        summary: isService
          ? `${submission.billingBasis.replace("_", " ")} · ${submission.serviceAreas}`
          : `${submission.variant} · ${submission.specsAndConditions}`,
        tags: isService ? ["Service Offering"] : ["Product Variant"],
        versions: [
          {
            versionId: newId("ver"),
            versionNumber: 1,
            status: "uploaded",
            indexState: "not_indexed",
            createdAt: now,
            createdBy: scope.userId,
            summaryNote: isService
              ? "Added Service Offering"
              : "Added Product Variant",
            rowCount: 1,
          },
        ],
      };

      const record: KnowledgeCategoryRecord = {
        recordId: newId("rec"),
        sourceId,
        categorySlug: "products-services",
        catalogKind: submission.kind,
        fields: isService
          ? {
              "service.code": submission.serviceCode,
              "service.name": submission.serviceName,
              "service.scope": submission.scopeSummary,
              "service.exclusions": submission.exclusions,
              "service.billing_basis": submission.billingBasis,
              "service.rate": rawAmount === null ? "" : String(rawAmount),
              "price.currency": submission.currency,
              "service.area": submission.serviceAreas,
              "service.skill": submission.requiredSkill,
            }
          : {
              "product.sku": submission.sku,
              "product.name": submission.productName,
              "product.variant": submission.variant,
              "product.unit": submission.unit,
              "price.dealer_net": rawAmount === null ? "" : String(rawAmount),
              "price.currency": submission.currency,
              "stock.on_hand": submission.onHandQty === null ? "" : String(submission.onHandQty),
              "details.specs": submission.specsAndConditions,
            },
        title,
        subtitle: isService
          ? `${Math.round(submission.durationMinutes / 60 * 10) / 10}h · ${submission.serviceAreas}`
          : `${submission.variant} · Unit: ${submission.unit}`,
        visibility: submission.visibility,
        statusLabel: "Saved in workspace",
        commercialPrice: priceState,
        stockOrCapacity,
        metadataPairs: isService
          ? [
              { label: "Scope", value: submission.scopeSummary },
              { label: "Exclusions", value: submission.exclusions || "None" },
              { label: "Required Skill", value: submission.requiredSkill },
            ]
          : [{ label: "Specifications", value: submission.specsAndConditions }],
        evidence: {
          evidenceId: newId("ev"),
          sourceId,
          sourceName: title,
          versionLabel: "v1",
          locatorType: "manual_field",
          fieldKey: isService
            ? `service.${submission.serviceCode}`
            : `product.${submission.sku}`,
          rawValueDisplay: JSON.stringify(submission),
          rawCellType: "string",
          normalizedValueDisplay: title,
          decisionNote: "Entered directly via Knowledge workspace form.",
          reviewedBy: scope.userId,
          reviewedAt: now,
          visibility: submission.visibility,
        },
      };

      state.sources.unshift(source);
      state.records.unshift(record);
      return { source, record };
    },

    async submitCategoryManualRecord(scope, input) {
      const state = getState(scope);
      const now = formatNowLabel();
      const sourceId = newId("src");

      const source: KnowledgeSourceSummary = {
        sourceId,
        displayName: input.title,
        categorySlug: input.categorySlug,
        docType: "MANUAL",
        versionNumber: 1,
        importState: "uploaded",
        indexState: "not_indexed",
        commercialFreshness: "current",
        visibility: input.visibility,
        uploadedAt: now,
        effectiveFrom: input.fields.effectiveFrom || now,
        lastCommercialUpdateAt: now,
        recordCount: 1,
        reviewIssueCount: 0,
        pinnedByUser: false,
        businessType: scope.businessType,
        summary: input.summary,
        tags: ["Manual Entry"],
        versions: [
          {
            versionId: newId("ver"),
            versionNumber: 1,
            status: "uploaded",
            indexState: "not_indexed",
            createdAt: now,
            createdBy: scope.userId,
            summaryNote: "Saved manual entry",
            rowCount: 1,
          },
        ],
      };

      const record: KnowledgeCategoryRecord = {
        recordId: newId("rec"),
        sourceId,
        categorySlug: input.categorySlug,
        title: input.title,
        subtitle: input.summary,
        visibility: input.visibility,
        statusLabel: "Saved in workspace",
        metadataPairs: Object.entries(input.fields)
          .filter(([, v]) => v.trim().length > 0)
          .map(([label, value]) => ({ label, value })),
        evidence: {
          evidenceId: newId("ev"),
          sourceId,
          sourceName: input.title,
          versionLabel: "v1",
          locatorType: "manual_field",
          fieldKey: input.categorySlug,
          rawValueDisplay: JSON.stringify(input.fields),
          rawCellType: "string",
          normalizedValueDisplay: input.title,
          decisionNote: "Entered directly in workspace form.",
          reviewedBy: scope.userId,
          reviewedAt: now,
          visibility: input.visibility,
        },
      };

      state.sources.unshift(source);
      state.records.unshift(record);
      return { source, record };
    },

    async setServiceOnlyMode(scope, enabled) {
      const state = getState(scope);
      state.serviceCatalogMode = enabled ? "services_only" : "mixed";
    },

    async toggleSourcePin(scope, sourceId) {
      const state = getState(scope);
      state.sources = state.sources.map((s) =>
        s.sourceId === sourceId ? { ...s, pinnedByUser: !s.pinnedByUser } : s
      );
    },

    async deleteSource(scope, sourceId) {
      const state = getState(scope);
      state.sources = state.sources.filter((s) => s.sourceId !== sourceId);
      state.records = state.records.filter((r) => r.sourceId !== sourceId);
    },

    async getImportRun(scope, importId) {
      return getState(scope).imports.get(importId) ?? null;
    },

    async updateColumnMapping(scope, input) {
      const state = getState(scope);
      const imp = state.imports.get(input.importId);
      if (!imp) throw new Error("Import run not found");

      const updatedCols = imp.columns.map((c) => {
        if (c.columnId !== input.columnId) return c;
        if (input.skipReason && !input.targetField) {
          return {
            ...c,
            proposedTargetField: null,
            skipReason: input.skipReason,
            status: "skipped" as const,
            reopenedByCurrencyChange: false,
          };
        }
        return {
          ...c,
          proposedTargetField: input.targetField,
          skipReason: null,
          status: input.targetField
            ? ("resolved" as const)
            : ("needs_confirmation" as const),
          customFieldSpec: input.customFieldSpec ?? c.customFieldSpec,
          reopenedByCurrencyChange: false,
        };
      });

      const next = recalculateIssues({ ...imp, columns: updatedCols });
      state.imports.set(imp.importId, next);
      return next;
    },

    async switchImportCurrency(scope, importId, currency) {
      const state = getState(scope);
      const imp = state.imports.get(importId);
      if (!imp) throw new Error("Import run not found");

      const updatedCols = imp.columns.map((col) => {
        const isPriceCol =
          col.proposedTargetField?.startsWith("price.") ||
          col.sourceHeader.toLowerCase().includes("rate") ||
          col.sourceHeader.toLowerCase().includes("price");
        if (!isPriceCol) return col;
        return {
          ...col,
          status: "needs_confirmation" as const,
          reopenedByCurrencyChange: true,
        };
      });

      const next = recalculateIssues({
        ...imp,
        sourceCurrency: currency,
        columns: updatedCols,
      });
      state.imports.set(imp.importId, next);
      return next;
    },

    async setSheetCategory(scope, input) {
      const state = getState(scope);
      const imp = state.imports.get(input.importId);
      if (!imp) throw new Error("Import run not found");

      // A different category means a different field vocabulary: re-propose
      // the mapping instead of keeping fields that no longer apply.
      const fields = targetFieldsFor(input.categorySlug, scope.businessType);
      const required = requiredFieldGroups(input.categorySlug, scope.businessType);
      const proposals = proposeMappings(
        imp.columns.map((c) => c.sourceHeader),
        fields
      );
      const available = fields.map(({ key, label, group }) => ({ key, label, group }));
      const columns: MappingColumnProposal[] = imp.columns.map((c, i) => ({
        ...c,
        availableTargetFields: available,
        proposedTargetField: proposals[i].targetField,
        status: proposals[i].targetField && proposals[i].confident ? "auto_matched" : "needs_confirmation",
        skipReason: null,
        ambiguityQuestion: proposals[i].targetField
          ? null
          : `Choose where "${c.sourceHeader}" belongs, or skip it. Unmapped columns are kept as extra details.`,
      }));
      const next = recalculateIssues({
        ...imp,
        primaryCategorySlug: input.categorySlug,
        requiredFieldGroups: required,
        columns,
        issues: buildIssues(columns, required, fields),
        sheets: imp.sheets.map((s) =>
          s.sheetId === input.sheetId
            ? { ...s, detectedCategorySlug: input.categorySlug }
            : s
        ),
      });
      state.imports.set(imp.importId, next);
      state.sources = state.sources.map((src) =>
        src.sourceId === imp.sourceId ? { ...src, categorySlug: input.categorySlug } : src
      );
      state.records = state.records.map((rec) =>
        rec.sourceId === imp.sourceId ? { ...rec, categorySlug: input.categorySlug } : rec
      );
      return next;
    },

    async setPublishMode(scope, importId, mode) {
      const state = getState(scope);
      const imp = state.imports.get(importId);
      if (!imp) throw new Error("Import run not found");
      const next: ImportRunDetail = { ...imp, publishMode: mode };
      state.imports.set(imp.importId, next);
      return next;
    },

    async resolveReviewIssue(scope, importId, issueId) {
      const state = getState(scope);
      const imp = state.imports.get(importId);
      if (!imp) throw new Error("Import run not found");
      const next = recalculateIssues({
        ...imp,
        issues: imp.issues.map((i) =>
          i.issueId === issueId ? { ...i, resolved: true } : i
        ),
      });
      state.imports.set(imp.importId, next);
      return next;
    },

    async commitImportPublication(scope, input) {
      const state = getState(scope);
      const imp = state.imports.get(input.importId);
      if (!imp) throw new Error("Import run not found");

      const blockingOpen = imp.issues.some(
        (i) => i.severity === "blocking_error" && !i.resolved
      );
      if (blockingOpen && !input.publishValidOnly) {
        return {
          ...imp,
          errorMessage:
            "Resolve the highlighted column mapping questions first, or save valid rows only.",
        };
      }

      const saved: ImportRunDetail = {
        ...imp,
        importState: "published",
        expectedVersion: imp.expectedVersion + 1,
        serverVersion: imp.serverVersion + 1,
        errorMessage: null,
        lastUpdatedAt: formatNowLabel(),
      };
      state.imports.set(imp.importId, saved);
      // Re-derive structured fields from the final mapping (the user may have
      // changed it since upload), so what gets indexed matches what was approved.
      const headerToField = new Map(
        imp.columns
          .filter((c) => c.status !== "skipped" && c.proposedTargetField)
          .map((c) => [c.sourceHeader, c.proposedTargetField as string])
      );
      state.records = state.records.map((rec) => {
        if (rec.sourceId !== imp.sourceId) return rec;
        const fields: Record<string, string> = {};
        for (const pair of rec.metadataPairs) {
          const key = headerToField.get(pair.label);
          if (key && pair.value && pair.value !== "Blank") fields[key] = pair.value;
        }
        const kind =
          rec.categorySlug === "products-services"
            ? scope.businessType === "product" || scope.businessType === "service"
              ? scope.businessType
              : rowCatalogKind(fields["catalog.item_type"])
            : undefined;
        return { ...rec, fields, catalogKind: kind, statusLabel: "Saved in workspace" };
      });
      state.sources = state.sources.map((src) =>
        src.sourceId === imp.sourceId
          ? {
              ...src,
              importState: "published",
              reviewIssueCount: 0,
              versionNumber: saved.serverVersion,
            }
          : src
      );
      return saved;
    },

    async retryImport(scope, importId) {
      const state = getState(scope);
      const imp = state.imports.get(importId);
      if (!imp) throw new Error("Import not found.");
      const retried: ImportRunDetail = {
        ...imp,
        importState: "processing",
        importStage: "inventory",
        processingProgressPct: 10,
        errorMessage: null,
        lastUpdatedAt: formatNowLabel(),
      };
      state.imports.set(importId, retried);
      return retried;
    },
  };
}
