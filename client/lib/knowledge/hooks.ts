"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { KnowledgeCategorySlug } from "@/components/workspace/workspace-data";
import type {
  KnowledgeOverviewResponse,
  LocalFileStageInput,
  ProductVariantSubmission,
  PublishMode,
  ServiceOfferingSubmission,
  VisibilityScope,
} from "./contracts";
import { useKnowledgeContext } from "./KnowledgeProvider";

export function knowledgeQueryKeys(userId: string, workspaceId: string) {
  const root = ["u", userId, "workspace", workspaceId, "knowledge"] as const;
  return {
    root,
    readiness: () => [...root, "readiness"] as const,
    overview: () => [...root, "overview"] as const,
    categoryList: (
      categorySlug: KnowledgeCategorySlug,
      search: string,
      status: string,
      page: number,
      pageSize: number
    ) =>
      [...root, "category", categorySlug, { search, status, page, pageSize }] as const,
    sourceDetail: (sourceId: string, page: number, pageSize: number, search = "") =>
      [...root, "source", sourceId, { page, pageSize, search }] as const,
    sourceDetailInfinite: (sourceId: string, pageSize: number, search = "") =>
      [...root, "source-infinite", sourceId, { pageSize, search }] as const,
    importRun: (importId: string) => [...root, "import", importId] as const,
    uploadLimits: () => [...root, "upload-limits"] as const,
  };
}

/** Lightweight setup readiness status allowed for all workspace roles. */
export function useKnowledgeReadiness(options?: { enabled?: boolean }) {
  const { provider, scope } = useKnowledgeContext();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.readiness(),
    queryFn: () => provider.getReadiness(scope),
    enabled: options?.enabled ?? true,
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
    staleTime: 30_000,
  });
}

/** Effective upload limits from the server, shown before any transfer. */
export function useUploadLimits(options?: { enabled?: boolean }) {
  const { provider, scope } = useKnowledgeContext();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.uploadLimits(),
    queryFn: () => provider.getUploadLimits(scope),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
  });
}

export function useKnowledgeOverview(options?: { enabled?: boolean }) {
  const { provider, scope } = useKnowledgeContext();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.overview(),
    queryFn: () => provider.getOverview(scope),
    enabled: options?.enabled ?? true,
    retry: 4,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
    // Keep retrying automatically if initial verification hit a transient 503/network error,
    // and refresh every 4s while published sources are still indexing.
    refetchInterval: (query) => {
      if (query.state.status === "error" && !query.state.data) return 3500;
      return (query.state.data?.counts?.indexingSources ?? 0) > 0 ? 4000 : false;
    },
  });
}

export function useAllKnowledgeSources(options?: { enabled?: boolean }) {
  const { provider, scope } = useKnowledgeContext();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: [...keys.root, "all-sources"] as const,
    queryFn: () => provider.listAllSources(scope),
    enabled: options?.enabled ?? true,
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
  });
}

export function useCategorySources(params: {
  categorySlug: KnowledgeCategorySlug;
  search: string;
  status: string;
  page: number;
  pageSize?: number;
  enabled?: boolean;
}) {
  const { provider, scope } = useKnowledgeContext();
  const pageSize = params.pageSize ?? 20;
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.categoryList(
      params.categorySlug,
      params.search,
      params.status,
      params.page,
      pageSize
    ),
    enabled: params.enabled ?? true,
    queryFn: () =>
      provider.listCategorySources(scope, {
        categorySlug: params.categorySlug,
        search: params.search,
        status: params.status,
        page: params.page,
        pageSize,
      }),
  });
}

export function useSourceDetail(params: {
  sourceId: string | null;
  page?: number;
  pageSize?: number;
  search?: string;
  enabled?: boolean;
}) {
  const { provider, scope } = useKnowledgeContext();
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  const search = params.search?.trim() ?? "";
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.sourceDetail(params.sourceId ?? "none", page, pageSize, search),
    enabled: Boolean(params.sourceId) && (params.enabled ?? true),
    queryFn: () => {
      if (!params.sourceId) return Promise.resolve(null);
      return provider.getSourceDetail(scope, {
        sourceId: params.sourceId,
        page,
        pageSize,
        search: search || undefined,
      });
    },
  });
}

/** Batch-loading infinite scroll query for all products/services/items in a source. */
export function useInfiniteSourceDetail(params: {
  sourceId: string | null;
  pageSize?: number;
  search?: string;
  enabled?: boolean;
}) {
  const { provider, scope } = useKnowledgeContext();
  const pageSize = params.pageSize ?? 50;
  const search = params.search?.trim() ?? "";
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useInfiniteQuery({
    queryKey: keys.sourceDetailInfinite(params.sourceId ?? "none", pageSize, search),
    enabled: Boolean(params.sourceId) && (params.enabled ?? true),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      if (!params.sourceId) return Promise.resolve(null);
      return provider.getSourceDetail(scope, {
        sourceId: params.sourceId,
        page: pageParam,
        pageSize,
        search: search || undefined,
      });
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage) return undefined;
      const loadedUpTo = lastPage.page * lastPage.pageSize;
      if (loadedUpTo >= lastPage.totalRecords || lastPage.records.length === 0) {
        return undefined;
      }
      return lastPage.page + 1;
    },
  });
}

export function useImportRun(importId: string, options?: { enabled?: boolean }) {
  const { provider, scope } = useKnowledgeContext();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);
  return useQuery({
    queryKey: keys.importRun(importId),
    queryFn: () => provider.getImportRun(scope, importId),
    enabled: Boolean(importId) && (options?.enabled ?? true),
    // Bounded exponential backoff when checking status (§4F / §20)
    retry: 5,
    retryDelay: (attempt) => Math.min(16_000, 1000 * 2 ** attempt),
    // Parsing, auto-publishing, and vector indexing run on the worker: poll rapidly until settled.
    refetchInterval: (query) => {
      if (query.state.status === "error") return false;
      const run = query.state.data;
      if (!run) return 1500;
      if (
        run.importState === "processing" ||
        run.importState === "uploaded" ||
        run.importStage === "publishing" ||
        run.reviewState === "publishing"
      ) {
        return 1000;
      }
      if (
        run.importState === "published" &&
        (run.indexState === "indexing" || run.indexState === "not_indexed")
      ) {
        return 1200;
      }
      return false;
    },
  });
}

export function useKnowledgeMutations() {
  const { provider, scope } = useKnowledgeContext();
  const queryClient = useQueryClient();
  const keys = knowledgeQueryKeys(scope.userId, scope.workspaceId);

  const invalidateAll = () =>
    queryClient.invalidateQueries({
      queryKey: keys.root,
    });
  // A concurrent reviewer (409 version_conflict) or a failed step: show the
  // server's current review instead of a stale local copy.
  const refetchImport = (_error: unknown, variables: { importId: string }) =>
    queryClient.invalidateQueries({ queryKey: keys.importRun(variables.importId) });

  return {
    toggleServiceOnlyMode: useMutation({
      mutationFn: (enabled: boolean) =>
        provider.setServiceOnlyMode(scope, enabled),
      onMutate: (enabled: boolean) => {
        void queryClient.cancelQueries({ queryKey: keys.overview() });
        const prev = queryClient.getQueryData<KnowledgeOverviewResponse>(
          keys.overview()
        );
        if (prev) {
          queryClient.setQueryData<KnowledgeOverviewResponse>(keys.overview(), {
            ...prev,
            serviceCatalogMode: enabled ? "services_only" : "mixed",
          });
        }
        return { prev };
      },
      onError: (_err, _enabled, ctx) => {
        if (ctx?.prev) {
          queryClient.setQueryData(keys.overview(), ctx.prev);
        }
      },
      onSettled: invalidateAll,
    }),
    toggleSourcePin: useMutation({
      mutationFn: (sourceId: string) => provider.toggleSourcePin(scope, sourceId),
      onSuccess: invalidateAll,
    }),
    deleteSource: useMutation({
      mutationFn: (sourceId: string) => provider.deleteSource(scope, sourceId),
      onSuccess: invalidateAll,
    }),
    stageFile: useMutation({
      mutationFn: (input: LocalFileStageInput) =>
        provider.stageFile(scope, input),
      onSuccess: invalidateAll,
    }),
    submitServiceOrProduct: useMutation({
      mutationFn: (
        submission: ServiceOfferingSubmission | ProductVariantSubmission
      ) => provider.submitServiceOrProduct(scope, submission),
      onSuccess: invalidateAll,
    }),
    submitCategoryManualRecord: useMutation({
      mutationFn: (input: {
        categorySlug: KnowledgeCategorySlug;
        title: string;
        summary: string;
        fields: Record<string, string>;
        visibility: VisibilityScope;
      }) => provider.submitCategoryManualRecord(scope, input),
      onSuccess: invalidateAll,
    }),
    updateColumnMapping: useMutation({
      mutationFn: (input: {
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
      }) => provider.updateColumnMapping(scope, input),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
        void invalidateAll();
      },
    }),
    switchImportCurrency: useMutation({
      mutationFn: ({
        importId,
        currency,
      }: {
        importId: string;
        currency: "INR" | "USD" | "EUR";
      }) => provider.switchImportCurrency(scope, importId, currency),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
      },
    }),
    setSheetCategory: useMutation({
      mutationFn: (input: {
        importId: string;
        sheetId: string;
        categorySlug: KnowledgeCategorySlug;
      }) => provider.setSheetCategory(scope, input),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
      },
    }),
    setPublishMode: useMutation({
      mutationFn: ({
        importId,
        mode: publishMode,
      }: {
        importId: string;
        mode: PublishMode;
      }) => provider.setPublishMode(scope, importId, publishMode),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
      },
    }),
    resolveReviewIssue: useMutation({
      mutationFn: ({
        importId,
        issueId,
      }: {
        importId: string;
        issueId: string;
      }) => provider.resolveReviewIssue(scope, importId, issueId),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
      },
    }),
    commitImportPublication: useMutation({
      mutationFn: (input: { importId: string; publishValidOnly?: boolean }) =>
        provider.commitImportPublication(scope, input),
      onError: refetchImport,
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
        void invalidateAll();
      },
    }),
    retryImport: useMutation({
      mutationFn: (importId: string) => {
        if (!provider.retryImport) {
          return Promise.reject(new Error("Retry is not available for this upload."));
        }
        return provider.retryImport(scope, importId);
      },
      onSuccess: (data) => {
        queryClient.setQueryData(keys.importRun(data.importId), data);
        void invalidateAll();
      },
    }),
  };
}
