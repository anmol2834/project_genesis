/**
 * KnowledgeDataProvider backed by the authenticated API. Everything durable
 * (sources, versions, records, evidence, import review state, publication and
 * index state) lives on the server, so a refresh or a teammate sees exactly
 * what was published. Nothing is written to browser storage: the session is
 * the HttpOnly cookie and the CSRF token stays in memory (lib/api/client).
 *
 * Optimistic concurrency: every import mutation sends the revision the user
 * last saw. A concurrent change returns 409 `version_conflict`; the adapter
 * refreshes its copy so the next attempt is made against the current review.
 */
import { ApiClientError, apiRequest, apiUploadBinary } from "@/lib/api/client";
import type { KnowledgeCategorySlug } from "@/components/workspace/workspace-data";
import type { KnowledgeDataProvider, KnowledgeScope } from "./adapter";
import type {
  ImportRunDetail,
  KnowledgeCategoryRecord,
  KnowledgeOverviewResponse,
  KnowledgeReadinessResponse,
  KnowledgeSourceSummary,
  KnowledgeUploadLimits,
  SourceDetailResponse,
} from "./contracts";

const base = (scope: KnowledgeScope) =>
  `/api/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/knowledge`;

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

function idempotencyKey(prefix: string): string {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${id}`;
}

async function sha256Hex(blob: Blob): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface UploadGrant {
  uploadId: string;
  uploadPath: string;
  contentType: string;
  maxBytes: number;
}

interface FinalizedUpload {
  sourceId: string;
  importId: string;
}

interface ManualResult {
  sourceId: string;
  importId: string;
  published: boolean;
  source: KnowledgeSourceSummary;
  record: KnowledgeCategoryRecord | null;
}

export function createKnowledgeApiAdapter(): KnowledgeDataProvider {
  /** Last revision seen per import (memory only). */
  const revisions = new Map<string, number>();

  const remember = (run: ImportRunDetail): ImportRunDetail => {
    revisions.set(run.importId, run.expectedVersion);
    return run;
  };

  const getRun = async (scope: KnowledgeScope, importId: string) =>
    remember(await apiRequest<ImportRunDetail>(`${base(scope)}/imports/${encodeURIComponent(importId)}`));

  const revisionOf = async (scope: KnowledgeScope, importId: string) =>
    revisions.get(importId) ?? (await getRun(scope, importId)).expectedVersion;

  /** Runs an import mutation with the last seen revision; refreshes on conflict. */
  const mutate = async (
    scope: KnowledgeScope,
    importId: string,
    path: string,
    method: "PATCH" | "POST",
    body: Record<string, unknown>,
  ): Promise<ImportRunDetail> => {
    const expectedRevision = await revisionOf(scope, importId);
    try {
      const run = await apiRequest<ImportRunDetail>(`${base(scope)}/imports/${encodeURIComponent(importId)}/${path}`, {
        method,
        ...json({ ...body, expectedRevision }),
      });
      return remember(run);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        await getRun(scope, importId).catch(() => undefined);
      }
      throw error;
    }
  };

  const sourceDetail = (
    scope: KnowledgeScope,
    sourceId: string,
    page = 1,
    pageSize = 20,
    search?: string,
  ) => {
    const qs = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    if (search?.trim()) qs.set("search", search.trim());
    return apiRequest<SourceDetailResponse>(
      `${base(scope)}/sources/${encodeURIComponent(sourceId)}?${qs.toString()}`,
    );
  };

  const manual = async (scope: KnowledgeScope, body: Record<string, unknown>) => {
    const result = await apiRequest<ManualResult>(`${base(scope)}/manual-entries`, {
      method: "POST",
      ...json({ ...body, idempotencyKey: idempotencyKey("manual") }),
    });
    const record =
      result.record ??
      (await sourceDetail(scope, result.sourceId, 1, 1)).records[0];
    if (!record) {
      throw new ApiClientError(500, "The entry was saved but could not be read back.");
    }
    return { source: result.source, record };
  };

  return {
    getReadiness(scope) {
      return apiRequest<KnowledgeReadinessResponse>(`${base(scope)}/readiness`);
    },

    getOverview(scope) {
      return apiRequest<KnowledgeOverviewResponse>(`${base(scope)}/overview`);
    },

    getUploadLimits(scope) {
      return apiRequest<KnowledgeUploadLimits>(`${base(scope)}/upload-limits`);
    },

    listCategorySources(scope, params) {
      const qs = new URLSearchParams({
        categorySlug: params.categorySlug,
        page: String(params.page ?? 1),
        pageSize: String(Math.min(200, params.pageSize ?? 20)),
      });
      if (params.search) qs.set("search", params.search);
      if (params.status && params.status !== "all") qs.set("status", params.status);
      return apiRequest(`${base(scope)}/sources?${qs.toString()}`);
    },

    async getSourceDetail(scope, params) {
      try {
        return await sourceDetail(
          scope,
          params.sourceId,
          params.page ?? 1,
          params.pageSize ?? 20,
          params.search,
        );
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 404) return null;
        throw error;
      }
    },

    async listAllSources(scope) {
      const out: KnowledgeSourceSummary[] = [];
      for (let page = 1; page <= 10; page += 1) {
        const res = await apiRequest<{ items: KnowledgeSourceSummary[]; total: number }>(
          `${base(scope)}/sources?page=${page}&pageSize=200`,
        );
        out.push(...res.items);
        if (out.length >= res.total || res.items.length === 0) break;
      }
      return out;
    },

    async stageFile(scope, input) {
      if (!input.file) {
        throw new ApiClientError(400, "Choose a file to upload.");
      }
      const file = input.file;
      input.onUploadProgress?.({ pct: 2, loadedBytes: 0, totalBytes: file.size });
      // 1. Grant: the server checks format, category, size and quota before any bytes move.
      const grant = await apiRequest<UploadGrant>(`${base(scope)}/uploads`, {
        method: "POST",
        ...json({
          categorySlug: input.categorySlug,
          fileName: input.fileName,
          sizeBytes: file.size,
          sha256: await sha256Hex(file),
          visibility: input.visibility,
          idempotencyKey: idempotencyKey("upload"),
          tags: input.tags.slice(0, 12),
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
        }),
      });
      input.onUploadProgress?.({ pct: 6, loadedBytes: 0, totalBytes: file.size });
      // 2. Bytes go to the API (private object storage behind it), never to a public bucket.
      await apiUploadBinary(`/api${grant.uploadPath}`, file, {
        contentType: grant.contentType || "application/octet-stream",
        onProgress: ({ pct, loadedBytes, totalBytes }) => {
          const scaled = Math.min(94, Math.max(6, Math.round(6 + pct * 0.88)));
          input.onUploadProgress?.({ pct: scaled, loadedBytes, totalBytes });
        },
      });
      input.onUploadProgress?.({ pct: 96, loadedBytes: file.size, totalBytes: file.size });
      // 3. Finalize: the server re-reads and hashes what it stored, then queues parsing.
      const done = await apiRequest<FinalizedUpload>(
        `${base(scope)}/uploads/${encodeURIComponent(grant.uploadId)}/finalize`,
        { method: "POST" },
      );
      input.onUploadProgress?.({ pct: 100, loadedBytes: file.size, totalBytes: file.size });
      const [detail, importRun] = await Promise.all([
        sourceDetail(scope, done.sourceId, 1, 1),
        getRun(scope, done.importId).catch(() => null),
      ]);
      return { source: detail.source, importRun, importId: done.importId };
    },

    submitServiceOrProduct(scope, submission) {
      return manual(scope, { ...submission });
    },

    submitCategoryManualRecord(scope, input) {
      return manual(scope, {
        kind: "record",
        categorySlug: input.categorySlug,
        title: input.title,
        summary: input.summary,
        fields: input.fields,
        visibility: input.visibility,
      });
    },

    async setServiceOnlyMode() {
      // The catalogue shape follows the workspace business type (server-owned).
    },

    async toggleSourcePin(scope, sourceId) {
      await apiRequest(`${base(scope)}/sources/${encodeURIComponent(sourceId)}/pin`, { method: "POST" });
    },

    async deleteSource(scope, sourceId) {
      await apiRequest(`${base(scope)}/sources/${encodeURIComponent(sourceId)}`, { method: "DELETE" });
    },

    async getImportRun(scope, importId) {
      try {
        return await getRun(scope, importId);
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 404) return null;
        throw error;
      }
    },

    updateColumnMapping(scope, input) {
      return mutate(scope, input.importId, `columns/${encodeURIComponent(input.columnId)}`, "PATCH", {
        targetField: input.targetField,
        ...(input.skipReason !== undefined ? { skipReason: input.skipReason } : {}),
        ...(input.customFieldSpec ? { customFieldSpec: input.customFieldSpec } : {}),
      });
    },

    switchImportCurrency(scope, importId, currency) {
      return mutate(scope, importId, "currency", "PATCH", { currency });
    },

    setSheetCategory(scope, input) {
      return mutate(scope, input.importId, `sheets/${encodeURIComponent(input.sheetId)}`, "PATCH", {
        categorySlug: input.categorySlug satisfies KnowledgeCategorySlug,
      });
    },

    setPublishMode(scope, importId, mode) {
      return mutate(scope, importId, "publish-mode", "PATCH", { mode });
    },

    resolveReviewIssue(scope, importId, issueId) {
      return mutate(scope, importId, `issues/${encodeURIComponent(issueId)}/resolve`, "POST", {});
    },

    async commitImportPublication(scope, input) {
      const expectedRevision = await revisionOf(scope, input.importId);
      try {
        await apiRequest(`${base(scope)}/imports/${encodeURIComponent(input.importId)}/publish`, {
          method: "POST",
          ...json({
            expectedRevision,
            publishValidOnly: input.publishValidOnly ?? false,
            idempotencyKey: idempotencyKey("publish"),
          }),
        });
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 409) {
          await getRun(scope, input.importId).catch(() => undefined);
        }
        throw error;
      }
      return getRun(scope, input.importId);
    },

    async retryImport(scope, importId) {
      const run = await apiRequest<ImportRunDetail>(
        `${base(scope)}/imports/${encodeURIComponent(importId)}/retry`,
        { method: "POST" },
      );
      return remember(run);
    },
  };
}
