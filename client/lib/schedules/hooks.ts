"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  acceptScheduleProposal,
  cancelScheduleEntry,
  commitLegacyScheduleImport,
  completeScheduleEntry,
  createScheduleEntry,
  dismissScheduleNotification,
  dismissScheduleProposal,
  fetchScheduleInbox,
  fetchSchedulePreferences,
  fetchScheduleRange,
  fetchUpcomingSchedules,
  getScheduleStreamUrl,
  markScheduleNotificationRead,
  patchScheduleEntry,
  patchSchedulePreferences,
  snoozeScheduleEntry,
  snoozeScheduleNotification,
  type CreateSchedulePayload,
  type LegacyImportItem,
  type PatchSchedulePayload,
  type ScheduleMutationScope,
  type ScheduleNotificationView,
  type SchedulePreferencesView,
} from "./api";

export const scheduleQueryKeys = {
  all: (userId: string, workspaceId: string) => ["schedules", userId, workspaceId] as const,
  range: (
    userId: string,
    workspaceId: string,
    from: string,
    to: string,
    categoryKey?: string
  ) => ["schedules", userId, workspaceId, "range", from, to, categoryKey ?? "all"] as const,
  upcoming: (userId: string, workspaceId: string) =>
    ["schedules", userId, workspaceId, "upcoming"] as const,
  inbox: (userId: string, workspaceId: string) =>
    ["schedules", userId, workspaceId, "inbox"] as const,
  preferences: (userId: string, workspaceId: string) =>
    ["schedules", userId, workspaceId, "preferences"] as const,
};

export function useScheduleRange(
  userId: string,
  workspaceId: string,
  params: { from: string; to: string; categoryKey?: string },
  enabled = true
) {
  return useQuery({
    queryKey: scheduleQueryKeys.range(userId, workspaceId, params.from, params.to, params.categoryKey),
    queryFn: () => fetchScheduleRange(workspaceId, params),
    enabled: enabled && Boolean(userId && workspaceId && params.from && params.to),
    staleTime: 15_000,
  });
}

export function useUpcomingSchedules(userId: string, workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: scheduleQueryKeys.upcoming(userId, workspaceId),
    queryFn: () => fetchUpcomingSchedules(workspaceId, 15),
    enabled: enabled && Boolean(userId && workspaceId),
    staleTime: 15_000,
    refetchInterval: 45_000,
    refetchOnWindowFocus: true,
  });
}

export function useScheduleInbox(userId: string, workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: scheduleQueryKeys.inbox(userId, workspaceId),
    queryFn: () => fetchScheduleInbox(workspaceId, 30, false),
    enabled: enabled && Boolean(userId && workspaceId),
    staleTime: 15_000,
  });
}

export function useSchedulePreferences(userId: string, workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: scheduleQueryKeys.preferences(userId, workspaceId),
    queryFn: () => fetchSchedulePreferences(workspaceId),
    enabled: enabled && Boolean(userId && workspaceId),
    staleTime: 60_000,
  });
}

export function useScheduleMutations(userId: string, workspaceId: string) {
  const qc = useQueryClient();
  const invalidateAll = React.useCallback(
    () => qc.invalidateQueries({ queryKey: scheduleQueryKeys.all(userId, workspaceId) }),
    [qc, userId, workspaceId]
  );

  const create = useMutation({
    mutationFn: (payload: CreateSchedulePayload) => createScheduleEntry(workspaceId, payload),
    onSuccess: () => void invalidateAll(),
  });

  const patch = useMutation({
    mutationFn: ({ entryId, payload }: { entryId: string; payload: PatchSchedulePayload }) =>
      patchScheduleEntry(workspaceId, entryId, payload),
    onSuccess: () => void invalidateAll(),
  });

  const cancel = useMutation({
    mutationFn: ({
      entryId,
      expectedVersion,
      scope,
      occurrenceKey,
    }: {
      entryId: string;
      expectedVersion: number;
      scope?: ScheduleMutationScope;
      occurrenceKey?: string;
    }) => cancelScheduleEntry(workspaceId, entryId, { expectedVersion, scope, occurrenceKey }),
    onSuccess: () => void invalidateAll(),
  });

  const complete = useMutation({
    mutationFn: ({
      entryId,
      expectedVersion,
      scope,
      occurrenceKey,
    }: {
      entryId: string;
      expectedVersion: number;
      scope?: ScheduleMutationScope;
      occurrenceKey?: string;
    }) => completeScheduleEntry(workspaceId, entryId, { expectedVersion, scope, occurrenceKey }),
    onSuccess: () => void invalidateAll(),
  });

  const snooze = useMutation({
    mutationFn: ({
      entryId,
      occurrenceKey,
      snoozeMinutes,
    }: {
      entryId: string;
      occurrenceKey?: string;
      snoozeMinutes: number;
    }) => snoozeScheduleEntry(workspaceId, entryId, { occurrenceKey, snoozeMinutes }),
    onSuccess: () => void invalidateAll(),
  });

  const acceptProposal = useMutation({
    mutationFn: ({
      proposalId,
      expectedRevision,
      overrides,
    }: {
      proposalId: string;
      expectedRevision?: number;
      overrides?: Parameters<typeof acceptScheduleProposal>[2] extends infer P
        ? P extends { overrides?: infer O }
          ? O
          : never
        : never;
    }) =>
      acceptScheduleProposal(workspaceId, proposalId, {
        requestId: `ui-accept-${proposalId}`,
        expectedRevision,
        overrides,
      }),
    onSuccess: () => void invalidateAll(),
  });

  const dismissProposal = useMutation({
    mutationFn: ({ proposalId, expectedRevision }: { proposalId: string; expectedRevision?: number }) =>
      dismissScheduleProposal(workspaceId, proposalId, expectedRevision),
    onSuccess: () => void invalidateAll(),
  });

  const markRead = useMutation({
    mutationFn: (notificationId: string) => markScheduleNotificationRead(workspaceId, notificationId),
    onSuccess: () => void invalidateAll(),
  });

  const dismissNotif = useMutation({
    mutationFn: (notificationId: string) => dismissScheduleNotification(workspaceId, notificationId),
    onSuccess: () => void invalidateAll(),
  });

  const snoozeNotif = useMutation({
    mutationFn: ({ notificationId, snoozeMinutes }: { notificationId: string; snoozeMinutes?: number }) =>
      snoozeScheduleNotification(workspaceId, notificationId, snoozeMinutes ?? 15),
    onSuccess: () => void invalidateAll(),
  });

  const updatePreferences = useMutation({
    mutationFn: (patchData: Partial<SchedulePreferencesView>) =>
      patchSchedulePreferences(workspaceId, patchData),
    onSuccess: () => void invalidateAll(),
  });

  const commitLegacyImport = useMutation({
    mutationFn: (payload: { timezone: string; items: LegacyImportItem[] }) =>
      commitLegacyScheduleImport(workspaceId, payload),
    onSuccess: () => void invalidateAll(),
  });

  return {
    invalidateAll,
    create,
    patch,
    cancel,
    complete,
    snooze,
    acceptProposal,
    dismissProposal,
    markRead,
    dismissNotif,
    snoozeNotif,
    updatePreferences,
    commitLegacyImport,
  };
}

/**
 * Recipient-scoped SSE stream accelerator with graceful fallback to TanStack Query polling.
 * Fires `onNotification` when the worker delivers a live in-app reminder.
 */
export function useScheduleRealtimeStream(
  userId: string,
  workspaceId: string,
  enabled: boolean,
  onNotification?: (notif: ScheduleNotificationView) => void
) {
  const qc = useQueryClient();
  const cursorRef = React.useRef<string | null>(null);
  const cbRef = React.useRef(onNotification);
  React.useEffect(() => {
    cbRef.current = onNotification;
  }, [onNotification]);

  React.useEffect(() => {
    if (!enabled || !userId || !workspaceId || typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }

    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      const url = getScheduleStreamUrl(workspaceId, cursorRef.current);
      source = new EventSource(url, { withCredentials: true });

      source.addEventListener("ready", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { cursor?: string; changed?: boolean };
          if (data.cursor) cursorRef.current = data.cursor;
          if (data.changed) {
            void qc.invalidateQueries({ queryKey: scheduleQueryKeys.all(userId, workspaceId) });
          }
        } catch {
          // ignore parse error
        }
      });

      source.addEventListener("schedule_changed", () => {
        void qc.invalidateQueries({ queryKey: scheduleQueryKeys.all(userId, workspaceId) });
      });

      source.addEventListener("proposal_changed", () => {
        void qc.invalidateQueries({ queryKey: scheduleQueryKeys.all(userId, workspaceId) });
      });

      source.addEventListener("notification_delivered", (ev) => {
        void qc.invalidateQueries({ queryKey: scheduleQueryKeys.all(userId, workspaceId) });
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { payload?: ScheduleNotificationView } & ScheduleNotificationView;
          const notif = data.payload ?? data;
          if (notif && notif.title) {
            cbRef.current?.(notif);
          }
        } catch {
          // ignore
        }
      });

      source.onerror = () => {
        source?.close();
        source = null;
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 15_000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [enabled, qc, userId, workspaceId]);
}
