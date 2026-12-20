import { z } from 'zod';

export const SCHEDULE_EVENT_KINDS = [
  'meeting',
  'reminder',
  'deadline',
  'dispatch',
  'task',
  'custom',
] as const;
export type ScheduleEventKind = (typeof SCHEDULE_EVENT_KINDS)[number];

export const SCHEDULE_ORIGINS = [
  'manual',
  'chat_explicit',
  'chat_inferred',
  'document_po',
  'document_rfq',
  'document_other',
  'quotation',
  'legacy_import',
] as const;
export type ScheduleOrigin = (typeof SCHEDULE_ORIGINS)[number];

export const SCHEDULE_PRIVACIES = ['private', 'workspace_shared'] as const;
export type SchedulePrivacy = (typeof SCHEDULE_PRIVACIES)[number];

export const SCHEDULE_STATUSES = ['confirmed', 'completed', 'cancelled'] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

export const SCHEDULE_INTENTS = [
  'create',
  'list',
  'inspect',
  'find_free_time',
  'update',
  'reschedule',
  'cancel',
  'complete',
  'snooze',
  'change_reminder',
  'accept_proposal',
  'dismiss_proposal',
  'none',
] as const;
export type ScheduleIntent = (typeof SCHEDULE_INTENTS)[number];

export const SCHEDULE_DECISIONS = [
  'read',
  'commit',
  'clarify',
  'propose',
  'suppress',
  'deny',
] as const;
export type ScheduleDecision = (typeof SCHEDULE_DECISIONS)[number];

export const SCHEDULE_PROPOSAL_STATES = [
  'awaiting_details',
  'pending_consent',
  'accepted',
  'dismissed',
  'expired',
  'superseded',
] as const;
export type ScheduleProposalState = (typeof SCHEDULE_PROPOSAL_STATES)[number];

export const SCHEDULE_PLATFORM_KEYS = [
  'meet',
  'zoom',
  'teams',
  'phone',
  'in-person',
  'dispatch',
  'warehouse',
  'rfq-review',
  'audit',
  'reminder',
] as const;
export type SchedulePlatformKey = (typeof SCHEDULE_PLATFORM_KEYS)[number];

export const SCHEDULE_MUTATION_SCOPES = ['single', 'this_and_future', 'series'] as const;
export type ScheduleMutationScope = (typeof SCHEDULE_MUTATION_SCOPES)[number];

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';

export function isScheduleChatWritesEnabled(): boolean {
  return process.env.SCHEDULES_CHAT_WRITES_ENABLED !== 'false';
}

export function isScheduleProactiveSuggestionsEnabled(): boolean {
  return process.env.SCHEDULES_PROACTIVE_SUGGESTIONS_ENABLED !== 'false';
}

export function isScheduleProactiveShadowMode(): boolean {
  return process.env.SCHEDULES_PROACTIVE_SHADOW_MODE === 'true';
}

export const reminderRuleSchema = z.object({
  ruleKey: z.string().trim().min(1).max(64).default('default_in_app'),
  channel: z.enum(['in_app']).default('in_app'),
  offsetMinutes: z.number().int().min(0).max(43_200).nullable().optional(),
  absoluteTimeLocal: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
});
export type ScheduleReminderRule = z.infer<typeof reminderRuleSchema>;

export const scheduleSourceRefSchema = z.object({
  sourceKind: z.string().trim().min(1).max(48),
  sourceId: z.string().trim().min(1).max(160),
  sourceVersion: z.string().trim().max(120).nullable().optional(),
  sourceLocator: z.string().trim().max(240).nullable().optional(),
  excerpt: z.string().trim().max(400).nullable().optional(),
});
export type ScheduleSourceRef = z.infer<typeof scheduleSourceRefSchema>;

export const createScheduleSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(4000).nullable().optional(),
  categoryKey: z.string().trim().min(1).max(64).default('client-meeting'),
  categoryLabel: z.string().trim().min(1).max(64).optional(),
  eventKind: z.enum(SCHEDULE_EVENT_KINDS).default('meeting'),
  platformKey: z.enum(SCHEDULE_PLATFORM_KEYS).default('meet'),
  privacy: z.enum(SCHEDULE_PRIVACIES).default('private'),
  isBlocking: z.boolean().optional(),
  allDay: z.boolean().default(false),
  dateOnly: z.boolean().default(false),
  localStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  localEndDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  localStartTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  timezone: z.string().trim().min(2).max(80).default(DEFAULT_SCHEDULE_TIMEZONE),
  rrule: z.string().trim().max(240).nullable().optional(),
  location: z.string().trim().max(240).nullable().optional(),
  meetingLink: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine((u) => /^https?:\/\//i.test(u), 'Meeting link must use http(s)')
    .nullable()
    .optional(),
  clientLabel: z.string().trim().max(120).nullable().optional(),
  reminderEnabled: z.boolean().default(true),
  reminderRules: z.array(reminderRuleSchema).max(5).optional(),
  origin: z.enum(SCHEDULE_ORIGINS).default('manual'),
  sourceRef: scheduleSourceRefSchema.nullable().optional(),
  obligationFingerprint: z.string().trim().max(160).nullable().optional(),
  allowConflictOverlap: z.boolean().default(false),
  participantMemberIds: z.array(z.string().uuid()).max(25).optional(),
});
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

export const patchScheduleSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  expectedVersion: z.number().int().min(1),
  scope: z.enum(SCHEDULE_MUTATION_SCOPES).default('series'),
  occurrenceKey: z.string().trim().min(1).max(40).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  categoryKey: z.string().trim().min(1).max(64).optional(),
  categoryLabel: z.string().trim().min(1).max(64).optional(),
  eventKind: z.enum(SCHEDULE_EVENT_KINDS).optional(),
  platformKey: z.enum(SCHEDULE_PLATFORM_KEYS).optional(),
  privacy: z.enum(SCHEDULE_PRIVACIES).optional(),
  isBlocking: z.boolean().optional(),
  allDay: z.boolean().optional(),
  dateOnly: z.boolean().optional(),
  localStartDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  localEndDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  localStartTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  timezone: z.string().trim().min(2).max(80).optional(),
  rrule: z.string().trim().max(240).nullable().optional(),
  location: z.string().trim().max(240).nullable().optional(),
  meetingLink: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine((u) => /^https?:\/\//i.test(u), 'Meeting link must use http(s)')
    .nullable()
    .optional(),
  clientLabel: z.string().trim().max(120).nullable().optional(),
  reminderEnabled: z.boolean().optional(),
  reminderRules: z.array(reminderRuleSchema).max(5).optional(),
  allowConflictOverlap: z.boolean().default(false),
});
export type PatchScheduleInput = z.infer<typeof patchScheduleSchema>;

export const lifecycleActionSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  expectedVersion: z.number().int().min(1),
  scope: z.enum(SCHEDULE_MUTATION_SCOPES).default('series'),
  occurrenceKey: z.string().trim().min(1).max(40).optional(),
});

export const snoozeScheduleSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  occurrenceKey: z.string().trim().min(1).max(40).optional(),
  snoozeMinutes: z.number().int().min(1).max(1440).default(15),
});

export const scheduleRangeQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  categoryKey: z.string().trim().max(64).optional(),
  includeCancelled: z.coerce.boolean().default(false),
  includeShared: z.coerce.boolean().default(true),
  timezone: z.string().trim().min(2).max(80).optional(),
});

export const scheduleAvailabilityQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  durationMinutes: z.coerce.number().int().min(10).max(480).default(30),
  timezone: z.string().trim().min(2).max(80).default(DEFAULT_SCHEDULE_TIMEZONE),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});

export const updatePreferencesSchema = z.object({
  defaultTimezone: z.string().trim().min(2).max(80).optional(),
  defaultMeetingDurationMinutes: z.number().int().min(5).max(480).optional(),
  defaultReminderOffsetMinutes: z.number().int().min(0).max(43_200).optional(),
  defaultDeadlineReminderTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  proactiveSuggestionsEnabled: z.boolean().optional(),
  inAppRemindersEnabled: z.boolean().optional(),
});

export const acceptProposalSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  expectedRevision: z.number().int().min(1).optional(),
  overrides: z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      localStartDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      localStartTime: z
        .string()
        .regex(/^\d{2}:\d{2}$/)
        .nullable()
        .optional(),
      durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
      timezone: z.string().trim().min(2).max(80).optional(),
      notes: z.string().trim().max(4000).nullable().optional(),
      reminderEnabled: z.boolean().optional(),
      reminderOffsetMinutes: z.number().int().min(0).max(43_200).optional(),
      allowConflictOverlap: z.boolean().optional(),
    })
    .optional(),
});

export const dismissProposalSchema = z.object({
  requestId: z.string().trim().min(4).max(160).optional(),
  expectedRevision: z.number().int().min(1).optional(),
});

export const legacyImportItemSchema = z.object({
  legacyId: z.string().trim().min(1).max(120),
  sourceKey: z.enum(['schedule_v4', 'schedule_v3', 'reminders_v1']),
  title: z.string().trim().min(1).max(200),
  categoryKey: z.string().trim().max(64).optional(),
  platformKey: z.string().trim().max(40).optional(),
  dateKey: z.string().trim().max(40).optional(),
  startHour: z.number().int().min(0).max(23).optional(),
  startMinute: z.number().int().min(0).max(59).optional(),
  durationMinutes: z.number().int().min(0).max(1440).optional(),
  dateTimeLabel: z.string().trim().max(120).optional(),
  reminderSet: z.boolean().optional(),
  notes: z.string().trim().max(4000).optional(),
});

export const legacyImportRequestSchema = z.object({
  timezone: z.string().trim().min(2).max(80).default(DEFAULT_SCHEDULE_TIMEZONE),
  items: z.array(legacyImportItemSchema).max(200),
});

export interface SchedulePreferencesView {
  defaultTimezone: string;
  defaultMeetingDurationMinutes: number;
  defaultReminderOffsetMinutes: number;
  defaultDeadlineReminderTime: string;
  proactiveSuggestionsEnabled: boolean;
  inAppRemindersEnabled: boolean;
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
  origin: ScheduleOrigin;
  version: number;
  reminderEnabled: boolean;
  reminderRules: ScheduleReminderRule[];
  nextReminderAt: string | null;
  isOwner: boolean;
  canEdit: boolean;
  updatedAt: string;
}

export interface ScheduleConflictView {
  entryId: string;
  occurrenceKey: string;
  startAt: string;
  endAt: string;
  isPrivate: boolean;
  title: string | null;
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
  state: ScheduleProposalState;
  reasonSummary: string;
  candidate: ScheduleProposalCandidate;
  missingFields: string[];
  sourceRef: ScheduleSourceRef | null;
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
  kind: 'reminder' | 'snoozed' | 'missed';
  readAt: string | null;
  dismissedAt: string | null;
  snoozedUntil: string | null;
  createdAt: string;
}

export interface ScheduleCapabilityReadiness {
  schedulesBackendActive: boolean;
  canReadSchedules: boolean;
  canManageOwnSchedules: boolean;
  canManageSharedSchedules: boolean;
  inAppRemindersActive: boolean;
  externalCalendarSyncConnected: boolean;
  emailRemindersConnected: boolean;
  browserPushConnected: boolean;
  proactiveSuggestionsEnabled: boolean;
  chatWritesEnabled: boolean;
}
