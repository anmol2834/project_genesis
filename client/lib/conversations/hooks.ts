"use client";

import { useQuery } from "@tanstack/react-query";
import {
  type Audience,
  getConversationThread,
  getRfqJob,
  listConversationThreads,
  listRfqLines,
} from "./api";

export function conversationQueryKeys(userId: string, workspaceId: string) {
  const root = ["u", userId, "workspace", workspaceId, "conversations"] as const;
  return {
    root,
    threads: () => [...root, "threads"] as const,
    thread: (threadId: string, audience: Audience) => [...root, "thread", threadId, audience] as const,
    rfqJob: (rfqJobId: string, audience: Audience) => [...root, "rfq", rfqJobId, audience] as const,
    rfqLines: (rfqJobId: string, audience: Audience, status: string, page: number) =>
      [...root, "rfq-lines", rfqJobId, audience, { status, page }] as const,
  };
}

export function useConversationThreads(userId: string, workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: conversationQueryKeys(userId, workspaceId).threads(),
    queryFn: () => listConversationThreads(workspaceId),
    enabled: Boolean(userId && workspaceId && enabled),
    staleTime: 15_000,
  });
}

export function useConversationThread(
  userId: string,
  workspaceId: string,
  threadId: string | null,
  audience: Audience,
) {
  return useQuery({
    queryKey: conversationQueryKeys(userId, workspaceId).thread(threadId ?? "none", audience),
    queryFn: () => getConversationThread(workspaceId, threadId!, audience),
    enabled: Boolean(userId && workspaceId && threadId),
  });
}

export function useRfqJob(userId: string, workspaceId: string, rfqJobId: string | null, audience: Audience) {
  return useQuery({
    queryKey: conversationQueryKeys(userId, workspaceId).rfqJob(rfqJobId ?? "none", audience),
    queryFn: () => getRfqJob(workspaceId, rfqJobId!, audience),
    enabled: Boolean(userId && workspaceId && rfqJobId),
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s === "queued" || s === "running" ? 1000 : false;
    },
  });
}

export function useRfqLines(
  userId: string,
  workspaceId: string,
  rfqJobId: string | null,
  audience: Audience,
  status: string,
  page: number,
) {
  return useQuery({
    queryKey: conversationQueryKeys(userId, workspaceId).rfqLines(rfqJobId ?? "none", audience, status, page),
    queryFn: () =>
      listRfqLines(workspaceId, rfqJobId!, audience, {
        status: status === "all" ? undefined : status,
        page,
        pageSize: 10,
      }),
    enabled: Boolean(userId && workspaceId && rfqJobId),
  });
}
