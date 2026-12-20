import { apiRequest, buildProxyUrl } from "@/lib/api/client";

export type ScheduleEventKind =
  | "meeting"
  | "reminder"
  | "deadline"
  | "dispatch"
  | "task"
  | "custom";

export type SchedulePlatformKey =
  | "meet"
  | "zoom"
  | "teams"
  | "phone"
  | "in-person"
  | "dispatch"
  | "warehouse"
  | "rfq-review"
  | "audit"
  | "reminder";

export type SchedulePrivacy = "private" | "workspace_shared";
export type ScheduleStatus = "confirmed" | "completed" | "cancelled";
export type ScheduleMutationScope = "single" | "this_and_future" | "series";

export interface ScheduleReminderRule {
  ruleKey: string;
  channel: "in_app";
  offsetMinutes?: number | null;
  absoluteTimeLocal?: string | null;
}

export interface ScheduleOccurrenceView {
  entryId: string;
  occurrenceKey: string;
  title: string;
  notes: string | null;
  categoryKey: string;
  categoryLabel: string;
  eventKind: ScheduleEventKind;
  platformKey: SchedulePlatformKey;
  privacy: SchedulePrivacy;
  status: ScheduleStatus;
  isBlocking: boolean;
  allDay: boolean;
  dateOnly: boolean;
  startAt: string | null;
  endAt: string | null;
  localStartDate: string;
  localEndDate: string | null;
  localStartTime: string | null;
  durationMinutes: number | null;
  timezone: string;
  isRecurring: boolean;
  rrule: string | null;
  location: string | null;
  meetingLink: string | null;
  clientLabel: string | null;
  sourceKind: string | null;
  sourceId: string | null;
  sourceLocator: string | null;
  origin: string;
  version: number;
  reminderEnabled: boolean;
  reminderRules: ScheduleReminderRule[];
  nextReminderAt: string | null;
  isOwner: boolean;
  canEdit: boolean;
  updatedAt: string;
}

export interface ScheduleProposalCandidate {
  title: string;
  eventKind: ScheduleEventKind;
  categoryKey: string;
  categoryLabel: string;
  platformKey: SchedulePlatformKey;
  localStartDate: string | null;
  localStartTime: string | null;
  durationMinutes: number | null;
  dateOnly: boolean;
  allDay: boolean;
  timezone: string;
  reminderEnabled: boolean;
  reminderOffsetMinutes: number | null;
  notes: string | null;
  clientLabel: string | null;
  location: string | null;
  rrule: string | null;
  sourceRole?: string | null;
}

export interface ScheduleProposalView {
  id: string;
  intent: string;
  origin: string;
  state: "awaiting_details" | "pending_consent" | "accepted" | "dismissed" | "expired" | "superseded";
  reasonSummary: string;
  candidate: ScheduleProposalCandidate;
  missingFields: string[];
  sourceRef: {
    sourceKind: string;
    sourceId: string;
    sourceVersion?: string | null;
    sourceLocator?: string | null;
    excerpt?: string | null;
  } | null;
  evidenceVersion: string | null;
  revision: number;
  acceptedEntryId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface ScheduleNotificationView {
  id: string;
  entryId: string | null;
  occurrenceKey: string;
  title: string;
  body: string;
  scheduledFor: string;
  eventStartAt: string | null;
  eventLocalDate: string | null;
  timezone: string;
  kind: "reminder" | "snoozed" | "missed";
  readAt: string | null;
  dismissedAt: string | null;
  snoozedUntil: string | null;
  createdAt: string;
}

export interface SchedulePreferencesView {
  defaultTimezone: string;
  defaultMeetingDurationMinutes: number;
  defaultReminderOffsetMinutes: number;
  defaultDeadlineReminderTime: string;
  proactiveSuggestionsEnabled: boolean;
  inAppRemindersEnabled: boolean;
}

export interface CreateSchedulePayload {
  requestId?: string;
  title: string;
  notes?: string | null;
  categoryKey?: string;
  categoryLabel?: string;
  eventKind?: ScheduleEventKind;
  platformKey?: SchedulePlatformKey;
  privacy?: SchedulePrivacy;
  isBlocking?: boolean;
  allDay?: boolean;
  dateOnly?: boolean;
  localStartDate: string;
  localEndDate?: string | null;
  localStartTime?: string | null;
  durationMinutes?: number | null;
  timezone?: string;
  rrule?: string | null;
  location?: string | null;
  meetingLink?: string | null;
  clientLabel?: string | null;
  reminderEnabled?: boolean;
  reminderRules?: ScheduleReminderRule[];
  origin?: "manual" | "legacy_import";
  allowConflictOverlap?: boolean;
}

export interface PatchSchedulePayload {
  requestId?: string;
  expectedVersion: number;
  scope?: ScheduleMutationScope;
  occurrenceKey?: string;
  title?: string;
  notes?: string | null;
  categoryKey?: string;
  categoryLabel?: string;
  eventKind?: ScheduleEventKind;
  platformKey?: SchedulePlatformKey;
  privacy?: SchedulePrivacy;
  allDay?: boolean;
  dateOnly?: boolean;
  localStartDate?: string;
  localEndDate?: string | null;
  localStartTime?: string | null;
  durationMinutes?: number | null;
  timezone?: string;
  rrule?: string | null;
  location?: string | null;
  meetingLink?: string | null;
  clientLabel?: string | null;
  reminderEnabled?: boolean;
  reminderRules?: ScheduleReminderRule[];
  allowConflictOverlap?: boolean;
}

export interface LegacyImportItem {
  legacyId: string;
  sourceKey: "schedule_v4" | "schedule_v3" | "reminders_v1";
  title: string;
  categoryKey?: string;
  platformKey?: string;
  dateKey?: string;
  startHour?: number;
  startMinute?: number;
  durationMinutes?: number;
  dateTimeLabel?: string;
  reminderSet?: boolean;
  notes?: string;
}

function base(workspaceId: string): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/schedules`;
}

export async function fetchScheduleRange(
  workspaceId: string,
  params: { from: string; to: string; categoryKey?: string; includeCancelled?: boolean; includeShared?: boolean }
) {
  const qs = new URLSearchParams({ from: params.from, to: params.to });
  if (params.categoryKey) qs.set("categoryKey", params.categoryKey);
  if (params.includeCancelled) qs.set("includeCancelled", "true");
  if (params.includeShared === false) qs.set("includeShared", "false");
  return apiRequest<{ from: string; to: string; items: ScheduleOccurrenceView[] }>(
    `${base(workspaceId)}?${qs.toString()}`
  );
}

export async function fetchUpcomingSchedules(workspaceId: string, limit = 15) {
  return apiRequest<{
    upcoming: ScheduleOccurrenceView[];
    unreadNotifications: ScheduleNotificationView[];
    pendingProposals: ScheduleProposalView[];
    cursor: string;
  }>(`${base(workspaceId)}/upcoming?limit=${limit}`);
}

export async function fetchSchedulePreferences(workspaceId: string) {
  return apiRequest<SchedulePreferencesView>(`${base(workspaceId)}/preferences`);
}

export async function patchSchedulePreferences(
  workspaceId: string,
  patch: Partial<SchedulePreferencesView>
) {
  return apiRequest<SchedulePreferencesView>(`${base(workspaceId)}/preferences`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function createScheduleEntry(workspaceId: string, payload: CreateSchedulePayload) {
  return apiRequest<{
    idempotentReplay: boolean;
    entry: ScheduleOccurrenceView;
    omittedPastDefaultReminder: boolean;
    conflicts: Array<{ entryId: string; occurrenceKey: string; startAt: string; endAt: string; isPrivate: boolean; title: string | null }>;
    scheduledReminderCount: number;
    nextReminderAt: string | null;
  }>(base(workspaceId), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function patchScheduleEntry(
  workspaceId: string,
  entryId: string,
  payload: PatchSchedulePayload
) {
  return apiRequest<{
    entry: ScheduleOccurrenceView;
    omittedPastDefaultReminder: boolean;
    nextReminderAt: string | null;
  }>(`${base(workspaceId)}/${encodeURIComponent(entryId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function cancelScheduleEntry(
  workspaceId: string,
  entryId: string,
  payload: { expectedVersion: number; scope?: ScheduleMutationScope; occurrenceKey?: string }
) {
  return apiRequest<{ entryId: string; status: "cancelled"; version: number }>(
    `${base(workspaceId)}/${encodeURIComponent(entryId)}/cancel`,
    { method: "POST", body: JSON.stringify(payload) }
  );
}

export async function completeScheduleEntry(
  workspaceId: string,
  entryId: string,
  payload: { expectedVersion: number; scope?: ScheduleMutationScope; occurrenceKey?: string }
) {
  return apiRequest<{ entryId: string; status: "completed"; version: number }>(
    `${base(workspaceId)}/${encodeURIComponent(entryId)}/complete`,
    { method: "POST", body: JSON.stringify(payload) }
  );
}

export async function snoozeScheduleEntry(
  workspaceId: string,
  entryId: string,
  payload: { occurrenceKey?: string; snoozeMinutes: number }
) {
  return apiRequest<{ entryId: string; snoozedUntil: string }>(
    `${base(workspaceId)}/${encodeURIComponent(entryId)}/snooze`,
    { method: "POST", body: JSON.stringify(payload) }
  );
}

export async function acceptScheduleProposal(
  workspaceId: string,
  proposalId: string,
  payload?: {
    requestId?: string;
    expectedRevision?: number;
    overrides?: {
      title?: string;
      localStartDate?: string;
      localStartTime?: string | null;
      durationMinutes?: number | null;
      timezone?: string;
      notes?: string | null;
      reminderEnabled?: boolean;
      reminderOffsetMinutes?: number;
      allowConflictOverlap?: boolean;
    };
  }
) {
  return apiRequest<{
    idempotentReplay: boolean;
    proposal: ScheduleProposalView;
    entry: ScheduleOccurrenceView;
    nextReminderAt: string | null;
  }>(`${base(workspaceId)}/proposals/${encodeURIComponent(proposalId)}/accept`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function dismissScheduleProposal(
  workspaceId: string,
  proposalId: string,
  expectedRevision?: number
) {
  return apiRequest<{ id: string; state: "dismissed" }>(
    `${base(workspaceId)}/proposals/${encodeURIComponent(proposalId)}/dismiss`,
    { method: "POST", body: JSON.stringify(expectedRevision ? { expectedRevision } : {}) }
  );
}

export async function fetchScheduleInbox(workspaceId: string, limit = 30, unreadOnly = false) {
  return apiRequest<{ notifications: ScheduleNotificationView[]; unreadCount: number; cursor: string }>(
    `${base(workspaceId)}/inbox?limit=${limit}&unreadOnly=${unreadOnly ? "true" : "false"}`
  );
}

export async function markScheduleNotificationRead(workspaceId: string, notificationId: string) {
  return apiRequest<{ id: string; read: boolean }>(
    `${base(workspaceId)}/inbox/${encodeURIComponent(notificationId)}/read`,
    { method: "POST", body: JSON.stringify({}) }
  );
}

export async function dismissScheduleNotification(workspaceId: string, notificationId: string) {
  return apiRequest<{ id: string; dismissed: boolean }>(
    `${base(workspaceId)}/inbox/${encodeURIComponent(notificationId)}/dismiss`,
    { method: "POST", body: JSON.stringify({}) }
  );
}

export async function snoozeScheduleNotification(
  workspaceId: string,
  notificationId: string,
  snoozeMinutes = 15
) {
  return apiRequest<{ id: string; snoozedUntil: string }>(
    `${base(workspaceId)}/inbox/${encodeURIComponent(notificationId)}/snooze`,
    { method: "POST", body: JSON.stringify({ snoozeMinutes }) }
  );
}

export async function previewLegacyScheduleImport(
  workspaceId: string,
  payload: { timezone: string; items: LegacyImportItem[] }
) {
  return apiRequest<{
    assumedTimezone: string;
    ready: Array<{
      legacyId: string;
      title: string;
      localStartDate: string;
      localStartTime: string | null;
      durationMinutes: number | null;
      timezone: string;
      categoryKey: string;
      platformKey: SchedulePlatformKey;
      reminderEnabled: boolean;
      notes: string | null;
    }>;
    skippedSeeds: string[];
    quarantined: Array<{ legacyId: string; title: string; reason: string; rawDateTime?: string }>;
  }>(`${base(workspaceId)}/legacy-import/preview`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function commitLegacyScheduleImport(
  workspaceId: string,
  payload: { timezone: string; items: LegacyImportItem[] }
) {
  return apiRequest<{
    importedCount: number;
    replayedCount: number;
    skippedSeedCount: number;
    quarantined: Array<{ legacyId: string; title: string; reason: string; rawDateTime?: string }>;
    importedIds: string[];
  }>(`${base(workspaceId)}/legacy-import/commit`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getScheduleStreamUrl(workspaceId: string, cursor?: string | null): string {
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return buildProxyUrl(`${base(workspaceId)}/events/stream${qs}`);
}
