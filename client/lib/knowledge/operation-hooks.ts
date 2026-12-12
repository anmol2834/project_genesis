"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useKnowledgeContext } from "./KnowledgeProvider";
import { knowledgeQueryKeys } from "./hooks";
import {
  checkAvailability,
  fetchIndexStatus,
  lookupPrice,
  reconcileIndex,
  replayJob,
  searchKnowledge,
  type IndexStatusResponse,
  type RetrievalProjection,
} from "./operations";

/**
 * Query keys live under the same per-user, per-workspace root as every other
 * knowledge query, so switching workspace or signing out never shows another
 * tenant's cached answer.
 */
function opsKeys(userId: string, workspaceId: string) {
  const root = knowledgeQueryKeys(userId, workspaceId).root;
  return {
    indexStatus: () => [...root, "index-status"] as const,
    retrieval: (kind: "search" | "price" | "availability", params: Record<string, string>) =>
      [...root, "retrieval", kind, params] as const,
  };
}

const isBusy = (data: IndexStatusResponse | undefined) =>
  Boolean(
    data &&
      (data.generations.some((g) => g.status === "building" || g.status === "ready") ||
        data.jobs.some((j) => j.status === "queued" || j.status === "running")),
  );

/** Index health; refreshes every 5 s while anything is building or queued. */
export function useIndexStatus(enabled = true) {
  const { scope, permissions } = useKnowledgeContext();
  return useQuery({
    queryKey: opsKeys(scope.userId, scope.workspaceId).indexStatus(),
    queryFn: () => fetchIndexStatus(scope),
    enabled: enabled && permissions.canView,
    refetchInterval: (query) => (isBusy(query.state.data) ? 5000 : false),
  });
}

function useInvalidateKnowledge() {
  const { scope } = useKnowledgeContext();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: knowledgeQueryKeys(scope.userId, scope.workspaceId).root });
}

/** Report (`repair: false`) or repair the search index. Owners and admins only. */
export function useReconcileIndex() {
  const { scope } = useKnowledgeContext();
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (body: { repair: boolean; sourceId?: string; force?: boolean }) => reconcileIndex(scope, body),
    onSuccess: (_data, body) => {
      if (body.repair) void invalidate();
    },
  });
}

/** Puts a failed or dead job back on the queue. Owners and admins only. */
export function useReplayJob() {
  const { scope } = useKnowledgeContext();
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (jobId: string) => replayJob(scope, jobId),
    onSettled: () => void invalidate(),
  });
}

type RetrievalRequest =
  | { kind: "search"; q: string; projection: RetrievalProjection }
  | { kind: "price"; q: string; projection: RetrievalProjection }
  | { kind: "availability"; q: string; quantity: string; projection: RetrievalProjection };

/**
 * Runs a retrieval check for a submitted question (null = nothing asked yet).
 * Answers are cached briefly per question so flipping between tabs is free,
 * but never kept long: they must reflect what is published now.
 */
export function useRetrievalCheck(request: RetrievalRequest | null) {
  const { scope, permissions } = useKnowledgeContext();
  const params: Record<string, string> = request
    ? { q: request.q, projection: request.projection, ...(request.kind === "availability" ? { quantity: request.quantity } : {}) }
    : {};
  return useQuery({
    queryKey: opsKeys(scope.userId, scope.workspaceId).retrieval(request?.kind ?? "search", params),
    enabled: Boolean(request) && permissions.canView,
    staleTime: 15_000,
    gcTime: 60_000,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (!request) return null;
      switch (request.kind) {
        case "search":
          return { kind: "search" as const, data: await searchKnowledge(scope, { q: request.q, projection: request.projection, k: 5 }) };
        case "price":
          return { kind: "price" as const, data: await lookupPrice(scope, { q: request.q, projection: request.projection }) };
        case "availability":
          return {
            kind: "availability" as const,
            data: await checkAvailability(scope, { q: request.q, quantity: request.quantity, projection: request.projection }),
          };
      }
    },
  });
}

export type { RetrievalRequest };
