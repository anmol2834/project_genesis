"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useKnowledgeContext } from "./KnowledgeProvider";
import { knowledgeQueryKeys } from "./hooks";
import {
  fetchIndexStatus,
  reconcileIndex,
  replayJob,
  type IndexStatusResponse,
} from "./operations";

/**
 * Query keys live under the same per-user, per-workspace root as every other
 * knowledge query, so switching workspace or signing out never shows another
 * tenant's cached status.
 */
function opsKeys(userId: string, workspaceId: string) {
  const root = knowledgeQueryKeys(userId, workspaceId).root;
  return {
    indexStatus: () => [...root, "index-status"] as const,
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
