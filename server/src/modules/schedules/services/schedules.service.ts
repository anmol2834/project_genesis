/**
 * Canonical Scheduling Service — single source of truth for:
 *   - Manual calendar CRUD (create, sparse patch, reschedule, cancel, complete, snooze, undo)
 *   - Chat direct instructions & follow-ups (atomic commit inside guarded turn tx)
 *   - Proactive & document-extracted proposals (create, accept, dismiss, novelty/dedupe)
 *   - Recurrence expansion (RFC 5545 subset), conflict checks, free-slot availability
 *   - Recipient-scoped reminder inbox, preferences, legacy localStorage import, and realtime fan-out
 */
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, uuidArray, type Tx } from '../../knowledge/knowledge.db.js';
import {
  addCalendarDays,
  DEFAULT_SCHEDULE_TIMEZONE,
  formatIsoDate,
  intervalsOverlap,
  isValidIanaTimezone,
  localDateTimeToUtc,
  pad2,
  parseIsoDate,
  utcToZonedParts,
} from '../domain/time-resolver.js';
import {
  buildOccurrenceKey,
  expandScheduleOccurrences,
  parseRRule,
  setRRuleUntilDate,
} from '../domain/recurrence.js';
import {
  type CreateScheduleInput,
  type PatchScheduleInput,
  type ScheduleCapabilityReadiness,
  type ScheduleConflictView,
  type ScheduleEventKind,
  type ScheduleNotificationView,
  type ScheduleOccurrenceView,
  type ScheduleOrigin,
  type SchedulePlatformKey,
  type SchedulePreferencesView,
  type SchedulePrivacy,
  type ScheduleProposalCandidate,
  type ScheduleProposalState,
  type ScheduleProposalView,
  type ScheduleReminderRule,
  type ScheduleSourceRef,
  type ScheduleStatus,
  isScheduleChatWritesEnabled,
  isScheduleProactiveSuggestionsEnabled,
} from '../dto/schedule.contracts.js';

export interface ScheduleActorContext {
  userId: string;
  capabilities: readonly string[];
}

interface ScheduleEntryRow {
  id: string;
  workspace_id: string;
  owner_user_id: string;
  creator_user_id: string;
  title: string;
  notes: string | null;
  category_key: string;
  category_label: string;
  event_kind: ScheduleEventKind;
  platform_key: SchedulePlatformKey;
  privacy: SchedulePrivacy;
  status: ScheduleStatus;
  is_blocking: boolean;
  all_day: boolean;
  date_only: boolean;
  start_at: string | null;
  end_at: string | null;
  local_start_date: string;
  local_end_date: string | null;
  local_start_time: string | null;
  duration_minutes: number | null;
  timezone: string;
  rrule: string | null;
  location: string | null;
  meeting_link: string | null;
  client_label: string | null;
  source_kind: string | null;
  source_id: string | null;
  source_version: string | null;
  source_locator: string | null;
  origin: ScheduleOrigin;
  obligation_fingerprint: string | null;
  version: number;
  reminder_enabled: boolean;
  reminder_rules_json: ScheduleReminderRule[];
  horizon_expanded_until: string | null;
  created_at: string;
  updated_at: string;
}

interface OccurrenceOverrideRow {
  entry_id: string;
  occurrence_key: string;
  override_status: 'modified' | 'cancelled' | 'completed';
  revised_title: string | null;
  revised_notes: string | null;
  revised_start_at: string | null;
  revised_end_at: string | null;
  revised_local_date: string | null;
  revised_local_time: string | null;
  revised_duration_minutes: number | null;
  revised_timezone: string | null;
  revised_location: string | null;
  revised_meeting_link: string | null;
}

interface ProposalRow {
  id: string;
  workspace_id: string;
  actor_user_id: string;
  thread_id: string | null;
  originating_turn_id: string | null;
  intent: string;
  origin: string;
  state: ScheduleProposalState;
  reason_summary: string;
  candidate_json: ScheduleProposalCandidate;
  missing_fields_json: string[];
  source_ref_json: ScheduleSourceRef | null;
  evidence_version: string | null;
  fingerprint: string;
  revision: number;
  accepted_entry_id: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

interface NotificationRow {
  id: string;
  entry_id: string | null;
  occurrence_key: string;
  title: string;
  body: string;
  scheduled_for: string;
  event_start_at: string | null;
  event_local_date: string | null;
  timezone: string;
  kind: 'reminder' | 'snoozed' | 'missed';
  read_at: string | null;
  dismissed_at: string | null;
  snoozed_until: string | null;
  created_at: string;
}

export interface ScheduleRealtimeEvent {
  type: 'schedule_changed' | 'notification_delivered' | 'proposal_changed';
  workspaceId: string;
  recipientUserId: string;
  resourceId: string;
  occurredAt: string;
  payload?: Record<string, unknown>;
}

const KNOWN_LEGACY_SEED_IDS = new Set([
  'ev-live-prev',
  'ev-live-now',
  'ev-live-next',
  'ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5', 'ev-6', 'ev-7', 'ev-8',
  'ev-9', 'ev-10', 'ev-11', 'ev-12', 'ev-13', 'ev-14', 'ev-15', 'ev-16',
]);

const DEFAULT_CATEGORY_LABELS: Record<string, string> = {
  'sales-rfq': 'Sales & RFQs',
  'client-meeting': 'Client Calls',
  'shipping-dispatch': 'Shipping',
  'product-ops': 'Catalog',
  'approval-gate': 'Approvals',
};

const RECURRING_HORIZON_DAYS = 60;
const MAX_RANGE_DAYS = 186;

function payloadHash(obj: unknown): string {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function lockKeyFromUuid(a: string, b: string): { hi: number; lo: number } {
  const digest = createHash('sha256').update(`${a}:${b}`).digest();
  return {
    hi: digest.readInt32BE(0),
    lo: digest.readInt32BE(4),
  };
}

function normalizeDateStr(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);
  private readonly realtimeBus = new EventEmitter();

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {
    this.realtimeBus.setMaxListeners(500);
  }

  /** Subscribe to recipient-scoped schedule/notification events for SSE fan-out. */
  subscribeRecipient(
    workspaceId: string,
    userId: string,
    listener: (ev: ScheduleRealtimeEvent) => void,
  ): () => void {
    const channel = `${workspaceId}:${userId}`;
    this.realtimeBus.on(channel, listener);
    return () => {
      this.realtimeBus.off(channel, listener);
    };
  }

  /** Called by SchedulesWorkerService or mutators after DB commit. */
  emitRealtime(ev: ScheduleRealtimeEvent): void {
    this.realtimeBus.emit(`${ev.workspaceId}:${ev.recipientUserId}`, ev);
  }

  getCapabilityReadiness(capabilities: readonly string[]): ScheduleCapabilityReadiness {
    return {
      schedulesBackendActive: true,
      canReadSchedules: capabilities.includes('schedules.read'),
      canManageOwnSchedules: capabilities.includes('schedules.manage_own'),
      canManageSharedSchedules: capabilities.includes('schedules.manage_shared'),
      inAppRemindersActive: true,
      externalCalendarSyncConnected: false,
      emailRemindersConnected: false,
      browserPushConnected: false,
      proactiveSuggestionsEnabled: isScheduleProactiveSuggestionsEnabled(),
      chatWritesEnabled: isScheduleChatWritesEnabled(),
    };
  }

  /* --------------------------------------------------------------------------
   * PREFERENCES
   * -------------------------------------------------------------------------- */

  async getPreferences(ws: string, userId: string, existingTx?: Tx): Promise<SchedulePreferencesView> {
    const run = async (tx: Tx): Promise<SchedulePreferencesView> => {
      const row = await one<{
        default_timezone: string;
        default_meeting_duration_minutes: number;
        default_reminder_offset_minutes: number;
        default_deadline_reminder_time: string;
        proactive_suggestions_enabled: boolean;
        in_app_reminders_enabled: boolean;
      }>(
        tx,
        sql`SELECT default_timezone, default_meeting_duration_minutes, default_reminder_offset_minutes,
                   default_deadline_reminder_time, proactive_suggestions_enabled, in_app_reminders_enabled
            FROM schedule_preferences
            WHERE workspace_id = ${ws} AND user_id = ${userId}`,
      );
      if (!row) {
        return {
          defaultTimezone: DEFAULT_SCHEDULE_TIMEZONE,
          defaultMeetingDurationMinutes: 30,
          defaultReminderOffsetMinutes: 15,
          defaultDeadlineReminderTime: '09:00',
          proactiveSuggestionsEnabled: true,
          inAppRemindersEnabled: true,
        };
      }
      return {
        defaultTimezone: row.default_timezone,
        defaultMeetingDurationMinutes: row.default_meeting_duration_minutes,
        defaultReminderOffsetMinutes: row.default_reminder_offset_minutes,
        defaultDeadlineReminderTime: row.default_deadline_reminder_time,
        proactiveSuggestionsEnabled: row.proactive_suggestions_enabled,
        inAppRemindersEnabled: row.in_app_reminders_enabled,
      };
    };

    if (existingTx) return run(existingTx);
    return this.database.withTenant(ws, run, { userId });
  }

  async updatePreferences(
    ws: string,
    userId: string,
    patch: Partial<SchedulePreferencesView>,
  ): Promise<SchedulePreferencesView> {
    if (patch.defaultTimezone && !isValidIanaTimezone(patch.defaultTimezone)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_timezone', `Unsupported IANA timezone "${patch.defaultTimezone}".`);
    }
    return this.database.withTenant(
      ws,
      async (tx) => {
        const cur = await this.getPreferences(ws, userId, tx);
        const next: SchedulePreferencesView = {
          defaultTimezone: patch.defaultTimezone ?? cur.defaultTimezone,
          defaultMeetingDurationMinutes: patch.defaultMeetingDurationMinutes ?? cur.defaultMeetingDurationMinutes,
          defaultReminderOffsetMinutes: patch.defaultReminderOffsetMinutes ?? cur.defaultReminderOffsetMinutes,
          defaultDeadlineReminderTime: patch.defaultDeadlineReminderTime ?? cur.defaultDeadlineReminderTime,
          proactiveSuggestionsEnabled: patch.proactiveSuggestionsEnabled ?? cur.proactiveSuggestionsEnabled,
          inAppRemindersEnabled: patch.inAppRemindersEnabled ?? cur.inAppRemindersEnabled,
        };
        await tx.execute(sql`
          INSERT INTO schedule_preferences (
            workspace_id, user_id, default_timezone, default_meeting_duration_minutes,
            default_reminder_offset_minutes, default_deadline_reminder_time,
            proactive_suggestions_enabled, in_app_reminders_enabled, updated_at
          ) VALUES (
            ${ws}, ${userId}, ${next.defaultTimezone}, ${next.defaultMeetingDurationMinutes},
            ${next.defaultReminderOffsetMinutes}, ${next.defaultDeadlineReminderTime},
            ${next.proactiveSuggestionsEnabled}, ${next.inAppRemindersEnabled}, now()
          )
          ON CONFLICT (workspace_id, user_id) DO UPDATE SET
            default_timezone = EXCLUDED.default_timezone,
            default_meeting_duration_minutes = EXCLUDED.default_meeting_duration_minutes,
            default_reminder_offset_minutes = EXCLUDED.default_reminder_offset_minutes,
            default_deadline_reminder_time = EXCLUDED.default_deadline_reminder_time,
            proactive_suggestions_enabled = EXCLUDED.proactive_suggestions_enabled,
            in_app_reminders_enabled = EXCLUDED.in_app_reminders_enabled,
            updated_at = now()`);
        return next;
      },
      { userId },
    );
  }

  /* --------------------------------------------------------------------------
   * CREATE ENTRY (Canonical Idempotent Command Handler)
   * -------------------------------------------------------------------------- */

  async createEntry(
    ws: string,
    actor: ScheduleActorContext,
    input: CreateScheduleInput,
    opts?: { existingTx?: Tx; nowUtc?: Date },
  ): Promise<{
    idempotentReplay: boolean;
    entry: ScheduleOccurrenceView;
    omittedPastDefaultReminder: boolean;
    conflicts: ScheduleConflictView[];
    scheduledReminderCount: number;
    nextReminderAt: string | null;
  }> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      throw apiError(HttpStatus.FORBIDDEN, 'schedule_permission_denied', 'You do not have permission to create schedules.');
    }
    if (input.privacy === 'workspace_shared' && !actor.capabilities.includes('schedules.manage_shared')) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'shared_schedule_permission_denied',
        'Shared workspace schedules require team calendar permissions.',
      );
    }
    if (!isValidIanaTimezone(input.timezone)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_timezone', `Invalid IANA timezone "${input.timezone}".`);
    }
    if (!parseIsoDate(input.localStartDate)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_date', `"${input.localStartDate}" is not a valid calendar date.`);
    }
    if (input.rrule) {
      try {
        parseRRule(input.rrule);
      } catch (err) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          'invalid_rrule',
          err instanceof Error ? err.message : 'Unsupported recurrence rule.',
        );
      }
    }

    const nowUtc = opts?.nowUtc ?? new Date();
    const categoryKey = input.categoryKey ?? 'client-meeting';
    const eventKind = input.eventKind ?? 'meeting';
    const platformKey = input.platformKey ?? (eventKind === 'reminder' ? 'reminder' : 'meet');
    const privacy = input.privacy ?? 'private';
    const origin = input.origin ?? 'manual';
    const timezone = input.timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
    const reminderEnabled = input.reminderEnabled ?? true;

    const isDateOnly = Boolean(input.dateOnly || input.allDay || !input.localStartTime);
    const durationMinutes =
      isDateOnly
        ? null
        : eventKind === 'reminder'
          ? 0
          : (input.durationMinutes ?? 30);

    let startAt: Date | null = null;
    let endAt: Date | null = null;
    let effectiveLocalTime: string | null = isDateOnly ? null : (input.localStartTime ?? null);

    if (!isDateOnly && effectiveLocalTime) {
      const converted = localDateTimeToUtc(input.localStartDate, effectiveLocalTime, timezone);
      if (converted.status === 'nonexistent_dst_gap' && !input.rrule) {
        throw apiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'nonexistent_dst_local_time',
          `${input.localStartDate} ${effectiveLocalTime} does not exist in ${timezone} due to a daylight-saving shift (next valid time: ${converted.adjustedLocalTime}).`,
          { adjustedLocalTime: converted.adjustedLocalTime },
        );
      }
      startAt = converted.utc;
      endAt = new Date(startAt.getTime() + (durationMinutes ?? 0) * 60_000);
      if (converted.adjustedLocalTime) effectiveLocalTime = converted.adjustedLocalTime;
    }

    const isBlocking =
      input.isBlocking !== undefined
        ? input.isBlocking
        : eventKind === 'meeting' || eventKind === 'dispatch';

    const categoryLabel =
      input.categoryLabel?.trim() || DEFAULT_CATEGORY_LABELS[categoryKey] || categoryKey;

    const reqKey = input.requestId ?? null;
    const reqHash = reqKey ? payloadHash({ ...input, requestId: undefined }) : null;

    const execute = async (tx: Tx) => {
      // 1) Idempotent command receipt check
      if (reqKey) {
        const existing = await one<{ payload_hash: string; result_json: Record<string, unknown> }>(
          tx,
          sql`SELECT payload_hash, result_json
              FROM schedule_command_receipts
              WHERE workspace_id = ${ws} AND actor_user_id = ${actor.userId}
                AND operation = 'create_schedule' AND request_key = ${reqKey}`,
        );
        if (existing) {
          if (existing.payload_hash !== reqHash) {
            throw apiError(
              HttpStatus.CONFLICT,
              'idempotency_payload_conflict',
              'This requestId was already used for a different schedule payload.',
            );
          }
          return {
            ...(existing.result_json as {
              entry: ScheduleOccurrenceView;
              omittedPastDefaultReminder: boolean;
              conflicts: ScheduleConflictView[];
              scheduledReminderCount: number;
              nextReminderAt: string | null;
            }),
            idempotentReplay: true,
          };
        }
      }

      // 2) Transaction advisory lock on (workspace, owner) for atomic conflict check
      const lock = lockKeyFromUuid(ws, actor.userId);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${lock.hi}, ${lock.lo})`);

      // 3) Check blocking conflicts on timed blocking events
      const conflicts: ScheduleConflictView[] = [];
      if (isBlocking && startAt && endAt && endAt.getTime() > startAt.getTime()) {
        const dayBefore = addCalendarDays(input.localStartDate, -1);
        const dayAfter = addCalendarDays(input.localStartDate, 1);
        const existingRows = await this.fetchVisibleEntriesInRange(tx, ws, actor.userId, dayBefore, dayAfter, false, true);
        const overrides = await this.fetchOverridesForEntries(tx, ws, existingRows.map((r) => r.id));

        for (const row of existingRows) {
          if (!row.is_blocking || row.status !== 'confirmed') continue;
          const occs = this.materializeEntryOccurrences(row, overrides, dayBefore, dayAfter, actor);
          for (const occ of occs) {
            if (occ.status !== 'confirmed' || !occ.startAt || !occ.endAt) continue;
            if (intervalsOverlap(startAt, endAt, new Date(occ.startAt), new Date(occ.endAt))) {
              const canSeeTitle = row.owner_user_id === actor.userId || row.privacy === 'workspace_shared';
              conflicts.push({
                entryId: occ.entryId,
                occurrenceKey: occ.occurrenceKey,
                startAt: occ.startAt,
                endAt: occ.endAt,
                isPrivate: !canSeeTitle,
                title: canSeeTitle ? occ.title : null,
              });
            }
          }
        }

        if (conflicts.length > 0 && !input.allowConflictOverlap) {
          const freeSlots = await this.computeFreeSlotsInTx(tx, ws, actor, {
            date: input.localStartDate,
            durationMinutes: durationMinutes ?? 30,
            timezone: input.timezone,
            limit: 4,
          });
          throw apiError(
            HttpStatus.CONFLICT,
            'schedule_conflict',
            'This time overlaps an existing blocking event on your schedule.',
            { conflicts, freeSlots },
          );
        }
      }

      // 4) Resolve reminder rules
      const prefs = await this.getPreferences(ws, actor.userId, tx);
      const reminderRules: ScheduleReminderRule[] =
        input.reminderRules && input.reminderRules.length > 0
          ? input.reminderRules
          : reminderEnabled
            ? [
                {
                  ruleKey: 'default_in_app',
                  channel: 'in_app',
                  offsetMinutes: isDateOnly
                    ? null
                    : eventKind === 'reminder'
                      ? 0
                      : prefs.defaultReminderOffsetMinutes,
                  absoluteTimeLocal: isDateOnly ? prefs.defaultDeadlineReminderTime : null,
                },
              ]
            : [];

      const localEndDate = isDateOnly
        ? input.localEndDate && input.localEndDate > input.localStartDate
          ? input.localEndDate
          : addCalendarDays(input.localStartDate, 1)
        : null;

      const horizonUntil = input.rrule
        ? new Date(nowUtc.getTime() + RECURRING_HORIZON_DAYS * 86_400_000)
        : null;

      const inserted = await one<ScheduleEntryRow>(
        tx,
        sql`INSERT INTO schedule_entries (
              workspace_id, owner_user_id, creator_user_id, title, notes,
              category_key, category_label, event_kind, platform_key, privacy,
              status, is_blocking, all_day, date_only, start_at, end_at,
              local_start_date, local_end_date, local_start_time, duration_minutes,
              timezone, rrule, location, meeting_link, client_label,
              source_kind, source_id, source_version, source_locator, origin,
              obligation_fingerprint, version, reminder_enabled, reminder_rules_json,
              horizon_expanded_until
            ) VALUES (
              ${ws}, ${actor.userId}, ${actor.userId}, ${input.title}, ${input.notes ?? null},
              ${categoryKey}, ${categoryLabel}, ${eventKind}, ${platformKey}, ${privacy},
              'confirmed', ${isBlocking}, ${Boolean(input.allDay)}, ${isDateOnly},
              ${startAt ? startAt.toISOString() : null}, ${endAt ? endAt.toISOString() : null},
              ${input.localStartDate}, ${localEndDate}, ${effectiveLocalTime}, ${durationMinutes},
              ${timezone}, ${input.rrule ?? null}, ${input.location ?? null}, ${input.meetingLink ?? null},
              ${input.clientLabel ?? null},
              ${input.sourceRef?.sourceKind ?? null}, ${input.sourceRef?.sourceId ?? null},
              ${input.sourceRef?.sourceVersion ?? null}, ${input.sourceRef?.sourceLocator ?? null},
              ${origin}, ${input.obligationFingerprint ?? null}, 1,
              ${reminderEnabled}, ${jsonb(reminderRules)},
              ${horizonUntil ? horizonUntil.toISOString() : null}
            )
            RETURNING *`,
      );
      if (!inserted) {
        throw apiError(HttpStatus.INTERNAL_SERVER_ERROR, 'schedule_insert_failed', 'Failed to save schedule entry.');
      }

      // 5) Insert authorized internal participants if supplied (kept strictly distinct from clientLabel)
      if (input.participantMemberIds && input.participantMemberIds.length > 0) {
        const validMembers = await q<{ user_id: string; display_name: string | null }>(
          tx,
          sql`SELECT m.user_id, u.display_name
              FROM workspace_memberships m
              JOIN users u ON u.id = m.user_id
              WHERE m.workspace_id = ${ws}
                AND m.user_id = ANY(${uuidArray(input.participantMemberIds)})`,
        );
        for (const m of validMembers) {
          await tx.execute(sql`
            INSERT INTO schedule_participants (workspace_id, entry_id, member_user_id, display_label, access_role)
            VALUES (${ws}, ${inserted.id}, ${m.user_id}, ${m.display_name || 'Member'}, 'viewer')`);
        }
      }

      // 6) Enqueue durable reminder jobs atomically inside the SAME transaction!
      const remOutcome = await this.scheduleReminderJobsForEntry(tx, ws, inserted, nowUtc, prefs);

      const occurrenceKey = buildOccurrenceKey(input.localStartDate, effectiveLocalTime);
      const entryView = this.rowToOccurrenceView(inserted, occurrenceKey, startAt, endAt, actor, remOutcome.nextReminderAt);

      const responsePayload = {
        entry: entryView,
        omittedPastDefaultReminder: remOutcome.omittedPastDefaultReminder,
        conflicts,
        scheduledReminderCount: remOutcome.scheduledCount,
        nextReminderAt: remOutcome.nextReminderAt,
      };

      if (reqKey && reqHash) {
        await tx.execute(sql`
          INSERT INTO schedule_command_receipts (
            workspace_id, actor_user_id, operation, request_key, payload_hash,
            resource_type, resource_id, resource_revision, result_json
          ) VALUES (
            ${ws}, ${actor.userId}, 'create_schedule', ${reqKey}, ${reqHash},
            'schedule_entry', ${inserted.id}, ${inserted.version}, ${jsonb(responsePayload)}
          )
          ON CONFLICT (workspace_id, actor_user_id, operation, request_key) DO NOTHING`);
      }

      await audit(tx, {
        workspaceId: ws,
        userId: actor.userId,
        action: 'schedule.entry.created',
        targetType: 'schedule_entry',
        targetId: inserted.id,
        metadata: {
          eventKind: inserted.event_kind,
          origin: inserted.origin,
          privacy: inserted.privacy,
          version: inserted.version,
          scheduledReminderCount: remOutcome.scheduledCount,
        },
      });

      return { ...responsePayload, idempotentReplay: false };
    };

    const result = opts?.existingTx
      ? await execute(opts.existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    if (!result.idempotentReplay) {
      this.emitRealtime({
        type: 'schedule_changed',
        workspaceId: ws,
        recipientUserId: actor.userId,
        resourceId: result.entry.entryId,
        occurredAt: new Date().toISOString(),
        payload: { action: 'created', version: result.entry.version },
      });
    }

    return result;
  }

  /* --------------------------------------------------------------------------
   * SPARSE PATCH / RESCHEDULE (single / this_and_future / series)
   * -------------------------------------------------------------------------- */

  async patchEntry(
    ws: string,
    actor: ScheduleActorContext,
    entryId: string,
    input: PatchScheduleInput,
    opts?: { existingTx?: Tx; nowUtc?: Date },
  ): Promise<{
    entry: ScheduleOccurrenceView;
    omittedPastDefaultReminder: boolean;
    nextReminderAt: string | null;
  }> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      throw apiError(HttpStatus.FORBIDDEN, 'schedule_permission_denied', 'You do not have permission to edit schedules.');
    }
    if (input.timezone && !isValidIanaTimezone(input.timezone)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_timezone', `Invalid IANA timezone "${input.timezone}".`);
    }
    if (input.localStartDate && !parseIsoDate(input.localStartDate)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_date', `"${input.localStartDate}" is not a valid calendar date.`);
    }
    if (input.rrule) {
      try {
        parseRRule(input.rrule);
      } catch (err) {
        throw apiError(HttpStatus.BAD_REQUEST, 'invalid_rrule', err instanceof Error ? err.message : 'Invalid RRULE.');
      }
    }

    const nowUtc = opts?.nowUtc ?? new Date();

    const execute = async (tx: Tx) => {
      const row = await one<ScheduleEntryRow>(
        tx,
        sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${entryId} FOR UPDATE`,
      );
      if (!row) {
        throw apiError(HttpStatus.NOT_FOUND, 'schedule_not_found', 'Schedule entry not found.');
      }
      this.assertCanEditRow(row, actor);

      if (row.version !== input.expectedVersion) {
        throw apiError(
          HttpStatus.CONFLICT,
          'schedule_version_conflict',
          `This schedule entry was updated (current version ${row.version}, expected ${input.expectedVersion}). Refresh and try again.`,
          { currentVersion: row.version },
        );
      }

      if (input.privacy === 'workspace_shared' && !actor.capabilities.includes('schedules.manage_shared')) {
        throw apiError(HttpStatus.FORBIDDEN, 'shared_schedule_permission_denied', 'Shared calendar editing is not permitted.');
      }

      const prefs = await this.getPreferences(ws, actor.userId, tx);

      // Single-occurrence override on a recurring series
      if (row.rrule && input.scope === 'single' && input.occurrenceKey) {
        const occDate = input.localStartDate ?? input.occurrenceKey.slice(0, 10);
        const occTime =
          input.localStartTime !== undefined
            ? input.localStartTime
            : (row.local_start_time ?? null);
        const occTz = input.timezone ?? row.timezone;
        const occDur = input.durationMinutes !== undefined ? input.durationMinutes : row.duration_minutes;

        let revStart: Date | null = null;
        let revEnd: Date | null = null;
        if (!row.date_only && occTime) {
          const conv = localDateTimeToUtc(occDate, occTime, occTz);
          revStart = conv.utc;
          revEnd = new Date(revStart.getTime() + (occDur ?? 0) * 60_000);
        }

        await tx.execute(sql`
          INSERT INTO schedule_occurrence_overrides (
            workspace_id, entry_id, occurrence_key, override_status,
            revised_title, revised_notes, revised_start_at, revised_end_at,
            revised_local_date, revised_local_time, revised_duration_minutes,
            revised_timezone, revised_location, revised_meeting_link, created_by, updated_at
          ) VALUES (
            ${ws}, ${row.id}, ${input.occurrenceKey}, 'modified',
            ${input.title ?? null}, ${input.notes ?? null},
            ${revStart ? revStart.toISOString() : null}, ${revEnd ? revEnd.toISOString() : null},
            ${occDate}, ${occTime}, ${occDur ?? null},
            ${occTz}, ${input.location ?? null}, ${input.meetingLink ?? null}, ${actor.userId}, now()
          )
          ON CONFLICT (workspace_id, entry_id, occurrence_key) DO UPDATE SET
            override_status = 'modified',
            revised_title = COALESCE(EXCLUDED.revised_title, schedule_occurrence_overrides.revised_title),
            revised_notes = COALESCE(EXCLUDED.revised_notes, schedule_occurrence_overrides.revised_notes),
            revised_start_at = COALESCE(EXCLUDED.revised_start_at, schedule_occurrence_overrides.revised_start_at),
            revised_end_at = COALESCE(EXCLUDED.revised_end_at, schedule_occurrence_overrides.revised_end_at),
            revised_local_date = COALESCE(EXCLUDED.revised_local_date, schedule_occurrence_overrides.revised_local_date),
            revised_local_time = COALESCE(EXCLUDED.revised_local_time, schedule_occurrence_overrides.revised_local_time),
            revised_duration_minutes = COALESCE(EXCLUDED.revised_duration_minutes, schedule_occurrence_overrides.revised_duration_minutes),
            revised_timezone = COALESCE(EXCLUDED.revised_timezone, schedule_occurrence_overrides.revised_timezone),
            revised_location = COALESCE(EXCLUDED.revised_location, schedule_occurrence_overrides.revised_location),
            revised_meeting_link = COALESCE(EXCLUDED.revised_meeting_link, schedule_occurrence_overrides.revised_meeting_link),
            updated_at = now()`);

        const bumped = await one<ScheduleEntryRow>(
          tx,
          sql`UPDATE schedule_entries SET version = version + 1, updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${row.id} RETURNING *`,
        );

        const timingChanged =
          input.localStartDate !== undefined ||
          input.localStartTime !== undefined ||
          input.durationMinutes !== undefined ||
          input.timezone !== undefined;
        let nextRem: string | null = null;
        let omittedPast = false;
        if (timingChanged && bumped) {
          await tx.execute(sql`
            UPDATE schedule_reminder_jobs
            SET status = 'superseded', updated_at = now()
            WHERE workspace_id = ${ws} AND entry_id = ${row.id}
              AND occurrence_key = ${input.occurrenceKey}
              AND status IN ('pending', 'failed')`);
          if (bumped.reminder_enabled && revStart) {
            const singleRes = await this.enqueueJobsForOccurrence(
              tx,
              ws,
              bumped,
              input.occurrenceKey,
              occDate,
              revStart,
              nowUtc,
              prefs,
            );
            nextRem = singleRes.nextReminderAt;
            omittedPast = singleRes.omittedPastDefaultReminder;
          }
        }

        const view = this.rowToOccurrenceView(
          bumped ?? row,
          input.occurrenceKey,
          revStart,
          revEnd,
          actor,
          nextRem,
        );
        view.title = input.title ?? row.title;
        view.localStartDate = occDate;
        view.localStartTime = occTime;
        return { entry: view, omittedPastDefaultReminder: omittedPast, nextReminderAt: nextRem };
      }

      // Safe split for `this_and_future` on a recurring series
      if (row.rrule && input.scope === 'this_and_future' && input.occurrenceKey) {
        const splitDate = input.occurrenceKey.slice(0, 10);
        const dayBeforeSplit = addCalendarDays(splitDate, -1);
        const truncatedRRule = setRRuleUntilDate(row.rrule, dayBeforeSplit);

        await tx.execute(sql`
          UPDATE schedule_entries
          SET rrule = ${truncatedRRule}, version = version + 1, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${row.id}`);

        // Cancel future pending jobs on old parent series from splitDate onwards
        await tx.execute(sql`
          UPDATE schedule_reminder_jobs
          SET status = 'superseded', updated_at = now()
          WHERE workspace_id = ${ws} AND entry_id = ${row.id}
            AND occurrence_key >= ${splitDate}
            AND status IN ('pending', 'failed')`);

        const createdChild = await this.createEntry(
          ws,
          actor,
          {
            title: input.title ?? row.title,
            notes: input.notes !== undefined ? input.notes : row.notes,
            categoryKey: input.categoryKey ?? row.category_key,
            categoryLabel: input.categoryLabel ?? row.category_label,
            eventKind: input.eventKind ?? row.event_kind,
            platformKey: input.platformKey ?? row.platform_key,
            privacy: input.privacy ?? row.privacy,
            isBlocking: input.isBlocking ?? row.is_blocking,
            allDay: input.allDay ?? row.all_day,
            dateOnly: input.dateOnly ?? row.date_only,
            localStartDate: input.localStartDate ?? splitDate,
            localEndDate: input.localEndDate ?? normalizeDateStr(row.local_end_date),
            localStartTime: input.localStartTime !== undefined ? input.localStartTime : row.local_start_time,
            durationMinutes: input.durationMinutes !== undefined ? input.durationMinutes : row.duration_minutes,
            timezone: input.timezone ?? row.timezone,
            rrule: input.rrule !== undefined ? input.rrule : row.rrule,
            location: input.location !== undefined ? input.location : row.location,
            meetingLink: input.meetingLink !== undefined ? input.meetingLink : row.meeting_link,
            clientLabel: input.clientLabel !== undefined ? input.clientLabel : row.client_label,
            reminderEnabled: input.reminderEnabled ?? row.reminder_enabled,
            reminderRules: input.reminderRules ?? row.reminder_rules_json,
            origin: row.origin,
            allowConflictOverlap: input.allowConflictOverlap,
          },
          { existingTx: tx, nowUtc },
        );
        return {
          entry: createdChild.entry,
          omittedPastDefaultReminder: createdChild.omittedPastDefaultReminder,
          nextReminderAt: createdChild.nextReminderAt,
        };
      }

      // Standard sparse patch on series / non-recurring entry
      const nextDateOnly = input.dateOnly ?? input.allDay ?? row.date_only;
      const nextLocalDate = input.localStartDate ?? normalizeDateStr(row.local_start_date)!;
      const nextLocalTime = nextDateOnly
        ? null
        : input.localStartTime !== undefined
          ? input.localStartTime
          : row.local_start_time;
      const nextTz = input.timezone ?? row.timezone;
      const nextDuration = nextDateOnly
        ? null
        : input.durationMinutes !== undefined
          ? input.durationMinutes
          : row.duration_minutes;

      let nextStartAt: Date | null = row.start_at ? new Date(row.start_at) : null;
      let nextEndAt: Date | null = row.end_at ? new Date(row.end_at) : null;
      const timingChanged =
        input.localStartDate !== undefined ||
        input.localStartTime !== undefined ||
        input.durationMinutes !== undefined ||
        input.timezone !== undefined ||
        input.dateOnly !== undefined ||
        input.allDay !== undefined ||
        input.rrule !== undefined;

      if (timingChanged) {
        if (!nextDateOnly && nextLocalTime) {
          const conv = localDateTimeToUtc(nextLocalDate, nextLocalTime, nextTz);
          nextStartAt = conv.utc;
          nextEndAt = new Date(nextStartAt.getTime() + (nextDuration ?? 0) * 60_000);
        } else {
          nextStartAt = null;
          nextEndAt = null;
        }
      }

      const nextReminderEnabled = input.reminderEnabled ?? row.reminder_enabled;
      const nextReminderRules = input.reminderRules ?? row.reminder_rules_json ?? [];
      const reminderChanged =
        input.reminderEnabled !== undefined || input.reminderRules !== undefined;

      const updated = await one<ScheduleEntryRow>(
        tx,
        sql`UPDATE schedule_entries
            SET title = ${input.title ?? row.title},
                notes = ${input.notes !== undefined ? input.notes : row.notes},
                category_key = ${input.categoryKey ?? row.category_key},
                category_label = ${input.categoryLabel ?? (input.categoryKey ? (DEFAULT_CATEGORY_LABELS[input.categoryKey] ?? input.categoryKey) : row.category_label)},
                event_kind = ${input.eventKind ?? row.event_kind},
                platform_key = ${input.platformKey ?? row.platform_key},
                privacy = ${input.privacy ?? row.privacy},
                is_blocking = ${input.isBlocking ?? row.is_blocking},
                all_day = ${input.allDay ?? row.all_day},
                date_only = ${nextDateOnly},
                start_at = ${nextStartAt ? nextStartAt.toISOString() : null},
                end_at = ${nextEndAt ? nextEndAt.toISOString() : null},
                local_start_date = ${nextLocalDate},
                local_end_date = ${input.localEndDate !== undefined ? input.localEndDate : normalizeDateStr(row.local_end_date)},
                local_start_time = ${nextLocalTime},
                duration_minutes = ${nextDuration},
                timezone = ${nextTz},
                rrule = ${input.rrule !== undefined ? input.rrule : row.rrule},
                location = ${input.location !== undefined ? input.location : row.location},
                meeting_link = ${input.meetingLink !== undefined ? input.meetingLink : row.meeting_link},
                client_label = ${input.clientLabel !== undefined ? input.clientLabel : row.client_label},
                reminder_enabled = ${nextReminderEnabled},
                reminder_rules_json = ${jsonb(nextReminderRules)},
                version = version + 1,
                updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${row.id}
            RETURNING *`,
      );
      if (!updated) {
        throw apiError(HttpStatus.INTERNAL_SERVER_ERROR, 'schedule_update_failed', 'Failed to update schedule.');
      }

      // Title-only edits MUST NOT supersede or re-fire already delivered/pending alerts!
      let nextReminderAt: string | null = null;
      let omittedPast = false;
      if (timingChanged || reminderChanged) {
        await tx.execute(sql`
          UPDATE schedule_reminder_jobs
          SET status = 'superseded', updated_at = now()
          WHERE workspace_id = ${ws} AND entry_id = ${row.id}
            AND status IN ('pending', 'failed')`);
        if (updated.reminder_enabled) {
          const remRes = await this.scheduleReminderJobsForEntry(tx, ws, updated, nowUtc, prefs);
          nextReminderAt = remRes.nextReminderAt;
          omittedPast = remRes.omittedPastDefaultReminder;
        }
      } else {
        const nextJob = await one<{ scheduled_for: string }>(
          tx,
          sql`SELECT scheduled_for FROM schedule_reminder_jobs
              WHERE workspace_id = ${ws} AND entry_id = ${row.id} AND status = 'pending'
              ORDER BY scheduled_for ASC LIMIT 1`,
        );
        nextReminderAt = nextJob?.scheduled_for ?? null;
      }

      await audit(tx, {
        workspaceId: ws,
        userId: actor.userId,
        action: timingChanged ? 'schedule.entry.rescheduled' : 'schedule.entry.updated',
        targetType: 'schedule_entry',
        targetId: updated.id,
        metadata: { version: updated.version, timingChanged, reminderChanged },
      });

      const occKey = buildOccurrenceKey(nextLocalDate, nextLocalTime);
      return {
        entry: this.rowToOccurrenceView(updated, occKey, nextStartAt, nextEndAt, actor, nextReminderAt),
        omittedPastDefaultReminder: omittedPast,
        nextReminderAt,
      };
    };

    const res = opts?.existingTx
      ? await execute(opts.existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    this.emitRealtime({
      type: 'schedule_changed',
      workspaceId: ws,
      recipientUserId: actor.userId,
      resourceId: res.entry.entryId,
      occurredAt: new Date().toISOString(),
      payload: { action: 'updated', version: res.entry.version },
    });

    return res;
  }

  /* --------------------------------------------------------------------------
   * CANCEL, COMPLETE, SNOOZE, UNDO
   * -------------------------------------------------------------------------- */

  async cancelEntry(
    ws: string,
    actor: ScheduleActorContext,
    entryId: string,
    input: { expectedVersion: number; scope?: 'single' | 'this_and_future' | 'series'; occurrenceKey?: string },
    existingTx?: Tx,
  ): Promise<{ entryId: string; status: 'cancelled'; version: number }> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      throw apiError(HttpStatus.FORBIDDEN, 'schedule_permission_denied', 'Permission denied.');
    }

    const execute = async (tx: Tx) => {
      const row = await one<ScheduleEntryRow>(
        tx,
        sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${entryId} FOR UPDATE`,
      );
      if (!row) throw apiError(HttpStatus.NOT_FOUND, 'schedule_not_found', 'Schedule entry not found.');
      this.assertCanEditRow(row, actor);
      if (row.version !== input.expectedVersion) {
        throw apiError(HttpStatus.CONFLICT, 'schedule_version_conflict', 'Schedule entry changed; refresh first.', {
          currentVersion: row.version,
        });
      }

      if (row.rrule && input.scope === 'single' && input.occurrenceKey) {
        await tx.execute(sql`
          INSERT INTO schedule_occurrence_overrides (workspace_id, entry_id, occurrence_key, override_status, created_by)
          VALUES (${ws}, ${row.id}, ${input.occurrenceKey}, 'cancelled', ${actor.userId})
          ON CONFLICT (workspace_id, entry_id, occurrence_key) DO UPDATE SET override_status = 'cancelled', updated_at = now()`);
        await tx.execute(sql`
          UPDATE schedule_reminder_jobs
          SET status = 'cancelled', updated_at = now()
          WHERE workspace_id = ${ws} AND entry_id = ${row.id}
            AND occurrence_key = ${input.occurrenceKey}
            AND status IN ('pending', 'failed', 'claimed')`);
        const bumped = await one<{ version: number }>(
          tx,
          sql`UPDATE schedule_entries SET version = version + 1, updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${row.id} RETURNING version`,
        );
        return { entryId: row.id, status: 'cancelled' as const, version: bumped?.version ?? row.version + 1 };
      }

      const updated = await one<{ version: number }>(
        tx,
        sql`UPDATE schedule_entries
            SET status = 'cancelled', cancelled_at = now(), version = version + 1, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${row.id}
            RETURNING version`,
      );
      await tx.execute(sql`
        UPDATE schedule_reminder_jobs
        SET status = 'cancelled', updated_at = now()
        WHERE workspace_id = ${ws} AND entry_id = ${row.id}
          AND status IN ('pending', 'failed', 'claimed')`);

      await audit(tx, {
        workspaceId: ws,
        userId: actor.userId,
        action: 'schedule.entry.cancelled',
        targetType: 'schedule_entry',
        targetId: row.id,
        metadata: { version: updated?.version ?? row.version + 1 },
      });

      return { entryId: row.id, status: 'cancelled' as const, version: updated?.version ?? row.version + 1 };
    };

    const res = existingTx
      ? await execute(existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    this.emitRealtime({
      type: 'schedule_changed',
      workspaceId: ws,
      recipientUserId: actor.userId,
      resourceId: res.entryId,
      occurredAt: new Date().toISOString(),
      payload: { action: 'cancelled', version: res.version },
    });

    return res;
  }

  async completeEntry(
    ws: string,
    actor: ScheduleActorContext,
    entryId: string,
    input: { expectedVersion: number; scope?: 'single' | 'this_and_future' | 'series'; occurrenceKey?: string },
  ): Promise<{ entryId: string; status: 'completed'; version: number }> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      throw apiError(HttpStatus.FORBIDDEN, 'schedule_permission_denied', 'Permission denied.');
    }

    const res = await this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<ScheduleEntryRow>(
          tx,
          sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${entryId} FOR UPDATE`,
        );
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'schedule_not_found', 'Schedule entry not found.');
        this.assertCanEditRow(row, actor);
        if (row.version !== input.expectedVersion) {
          throw apiError(HttpStatus.CONFLICT, 'schedule_version_conflict', 'Schedule entry changed; refresh first.', {
            currentVersion: row.version,
          });
        }

        if (row.rrule && input.scope === 'single' && input.occurrenceKey) {
          await tx.execute(sql`
            INSERT INTO schedule_occurrence_overrides (workspace_id, entry_id, occurrence_key, override_status, created_by)
            VALUES (${ws}, ${row.id}, ${input.occurrenceKey}, 'completed', ${actor.userId})
            ON CONFLICT (workspace_id, entry_id, occurrence_key) DO UPDATE SET override_status = 'completed', updated_at = now()`);
          await tx.execute(sql`
            UPDATE schedule_reminder_jobs
            SET status = 'cancelled', updated_at = now()
            WHERE workspace_id = ${ws} AND entry_id = ${row.id}
              AND occurrence_key = ${input.occurrenceKey}
              AND status IN ('pending', 'failed')`);
          const bumped = await one<{ version: number }>(
            tx,
            sql`UPDATE schedule_entries SET version = version + 1, updated_at = now()
                WHERE workspace_id = ${ws} AND id = ${row.id} RETURNING version`,
          );
          return { entryId: row.id, status: 'completed' as const, version: bumped?.version ?? row.version + 1 };
        }

        const updated = await one<{ version: number }>(
          tx,
          sql`UPDATE schedule_entries
              SET status = 'completed', completed_at = now(), version = version + 1, updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${row.id}
              RETURNING version`,
        );
        await tx.execute(sql`
          UPDATE schedule_reminder_jobs
          SET status = 'cancelled', updated_at = now()
          WHERE workspace_id = ${ws} AND entry_id = ${row.id}
            AND status IN ('pending', 'failed')`);
        return { entryId: row.id, status: 'completed' as const, version: updated?.version ?? row.version + 1 };
      },
      { userId: actor.userId },
    );

    this.emitRealtime({
      type: 'schedule_changed',
      workspaceId: ws,
      recipientUserId: actor.userId,
      resourceId: res.entryId,
      occurredAt: new Date().toISOString(),
      payload: { action: 'completed', version: res.version },
    });

    return res;
  }

  /**
   * Personal snooze: creates ONE deliberate future reminder job for actor ONLY,
   * preserving the event itself and everyone else's reminders.
   */
  async snoozePersonalReminder(
    ws: string,
    actor: ScheduleActorContext,
    entryId: string,
    input: { occurrenceKey?: string; snoozeMinutes: number },
    nowUtc: Date = new Date(),
  ): Promise<{ entryId: string; snoozedUntil: string }> {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<ScheduleEntryRow>(
          tx,
          sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${entryId}`,
        );
        if (!row || !this.canViewRow(row, actor)) {
          throw apiError(HttpStatus.NOT_FOUND, 'schedule_not_found', 'Schedule entry not found.');
        }
        if (row.status !== 'confirmed') {
          throw apiError(HttpStatus.CONFLICT, 'schedule_not_active', 'Cannot snooze a cancelled or completed schedule.');
        }
        const snoozedUntil = new Date(nowUtc.getTime() + input.snoozeMinutes * 60_000);
        const occKey =
          input.occurrenceKey ??
          buildOccurrenceKey(normalizeDateStr(row.local_start_date)!, row.local_start_time);
        const ruleKey = `snooze_${snoozedUntil.getTime()}`;

        await tx.execute(sql`
          INSERT INTO schedule_reminder_jobs (
            workspace_id, entry_id, occurrence_key, recipient_user_id,
            entry_version, rule_key, channel, scheduled_for,
            event_start_at, event_local_date, status
          ) VALUES (
            ${ws}, ${row.id}, ${occKey}, ${actor.userId},
            ${row.version}, ${ruleKey}, 'in_app', ${snoozedUntil.toISOString()},
            ${row.start_at}, ${normalizeDateStr(row.local_start_date)}, 'pending'
          )
          ON CONFLICT (workspace_id, entry_id, occurrence_key, recipient_user_id, rule_key, entry_version)
          DO NOTHING`);

        return { entryId: row.id, snoozedUntil: snoozedUntil.toISOString() };
      },
      { userId: actor.userId },
    );
  }

  /* --------------------------------------------------------------------------
   * READ QUERIES (Range, Detail, Upcoming, Availability)
   * -------------------------------------------------------------------------- */

  async getEntryDetail(
    ws: string,
    actor: ScheduleActorContext,
    entryId: string,
    occurrenceKey?: string,
  ): Promise<ScheduleOccurrenceView> {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<ScheduleEntryRow>(
          tx,
          sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${entryId}`,
        );
        if (!row || !this.canViewRow(row, actor)) {
          throw apiError(HttpStatus.NOT_FOUND, 'schedule_not_found', 'Schedule entry not found.');
        }
        const nextJob = await one<{ scheduled_for: string }>(
          tx,
          sql`SELECT scheduled_for FROM schedule_reminder_jobs
              WHERE workspace_id = ${ws} AND entry_id = ${row.id}
                AND recipient_user_id = ${actor.userId} AND status = 'pending'
              ORDER BY scheduled_for ASC LIMIT 1`,
        );
        const key =
          occurrenceKey ??
          buildOccurrenceKey(normalizeDateStr(row.local_start_date)!, row.local_start_time);
        return this.rowToOccurrenceView(
          row,
          key,
          row.start_at ? new Date(row.start_at) : null,
          row.end_at ? new Date(row.end_at) : null,
          actor,
          nextJob?.scheduled_for ?? null,
        );
      },
      { userId: actor.userId },
    );
  }

  async listRange(
    ws: string,
    actor: ScheduleActorContext,
    query: {
      from: string;
      to: string;
      categoryKey?: string;
      includeCancelled?: boolean;
      includeShared?: boolean;
    },
  ): Promise<{ from: string; to: string; items: ScheduleOccurrenceView[] }> {
    const f = parseIsoDate(query.from);
    const t = parseIsoDate(query.to);
    if (!f || !t || query.from > query.to) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_range', 'Invalid date range.');
    }
    const spanDays = Math.round(
      (Date.UTC(t.year, t.month - 1, t.day) - Date.UTC(f.year, f.month - 1, f.day)) / 86_400_000,
    );
    if (spanDays > MAX_RANGE_DAYS) {
      throw apiError(HttpStatus.BAD_REQUEST, 'range_too_large', `Date range cannot exceed ${MAX_RANGE_DAYS} days.`);
    }

    return this.database.withTenant(
      ws,
      async (tx) => {
        const rows = await this.fetchVisibleEntriesInRange(
          tx,
          ws,
          actor.userId,
          query.from,
          query.to,
          Boolean(query.includeCancelled),
          query.includeShared !== false,
          query.categoryKey,
        );
        const overrides = await this.fetchOverridesForEntries(tx, ws, rows.map((r) => r.id));
        const pendingMap = await this.fetchNextPendingRemindersMap(tx, ws, actor.userId, rows.map((r) => r.id));

        const items: ScheduleOccurrenceView[] = [];
        for (const row of rows) {
          const occs = this.materializeEntryOccurrences(row, overrides, query.from, query.to, actor, pendingMap);
          for (const occ of occs) {
            if (!query.includeCancelled && occ.status === 'cancelled') continue;
            items.push(occ);
          }
        }

        items.sort((a, b) => {
          const ka = a.startAt ?? `${a.localStartDate}T00:00:00Z`;
          const kb = b.startAt ?? `${b.localStartDate}T00:00:00Z`;
          return ka.localeCompare(kb);
        });

        return { from: query.from, to: query.to, items };
      },
      { userId: actor.userId },
    );
  }

  async listUpcoming(
    ws: string,
    actor: ScheduleActorContext,
    limit = 15,
    nowUtc: Date = new Date(),
  ): Promise<{
    upcoming: ScheduleOccurrenceView[];
    unreadNotifications: ScheduleNotificationView[];
    pendingProposals: ScheduleProposalView[];
    cursor: string;
  }> {
    const prefs = await this.getPreferences(ws, actor.userId);
    const localNow = utcToZonedParts(nowUtc, prefs.defaultTimezone);
    const todayIso = formatIsoDate(localNow.year, localNow.month, localNow.day);
    const horizonIso = addCalendarDays(todayIso, 30);

    const range = await this.listRange(ws, actor, {
      from: todayIso,
      to: horizonIso,
      includeCancelled: false,
      includeShared: true,
    });

    const nowMs = nowUtc.getTime();
    const upcoming = range.items
      .filter((item) => {
        if (item.status !== 'confirmed') return false;
        if (item.endAt) return new Date(item.endAt).getTime() >= nowMs;
        if (item.startAt) return new Date(item.startAt).getTime() >= nowMs - 60_000;
        return item.localStartDate >= todayIso;
      })
      .slice(0, Math.min(limit, 50));

    const [inbox, proposals] = await Promise.all([
      this.listInbox(ws, actor.userId, 20, true),
      this.listProposals(ws, actor.userId, 'active'),
    ]);

    return {
      upcoming,
      unreadNotifications: inbox.notifications,
      pendingProposals: proposals,
      cursor: new Date().toISOString(),
    };
  }

  async findFreeSlots(
    ws: string,
    actor: ScheduleActorContext,
    query: { date: string; durationMinutes: number; timezone: string; limit: number },
  ): Promise<{ date: string; timezone: string; slots: Array<{ startTime: string; endTime: string; startAt: string; endAt: string }> }> {
    if (!parseIsoDate(query.date)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_date', `Invalid date "${query.date}".`);
    }
    if (!isValidIanaTimezone(query.timezone)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_timezone', `Invalid timezone "${query.timezone}".`);
    }
    const slots = await this.database.withTenant(
      ws,
      (tx) => this.computeFreeSlotsInTx(tx, ws, actor, query),
      { userId: actor.userId },
    );
    return { date: query.date, timezone: query.timezone, slots };
  }

  /* --------------------------------------------------------------------------
   * PROPOSALS (Proactive & Clarification Consent Lifecycle)
   * -------------------------------------------------------------------------- */

  async createProposal(
    ws: string,
    actor: ScheduleActorContext,
    input: {
      threadId?: string | null;
      originatingTurnId?: string | null;
      intent: string;
      origin: string;
      state: 'awaiting_details' | 'pending_consent';
      reasonSummary: string;
      candidate: ScheduleProposalCandidate;
      missingFields?: string[];
      sourceRef?: ScheduleSourceRef | null;
      evidenceVersion?: string | null;
      fingerprint: string;
      ttlHours?: number;
    },
    existingTx?: Tx,
  ): Promise<{ created: boolean; suppressedReason: string | null; proposal: ScheduleProposalView | null }> {
    const execute = async (tx: Tx) => {
      // Novelty gate: suppress if same obligation already exists as an active event or was previously dismissed!
      const existingEvent = await one<{ id: string }>(
        tx,
        sql`SELECT id FROM schedule_entries
            WHERE workspace_id = ${ws} AND owner_user_id = ${actor.userId}
              AND obligation_fingerprint = ${input.fingerprint}
              AND status != 'cancelled'
            LIMIT 1`,
      );
      if (existingEvent) {
        return { created: false, suppressedReason: 'already_scheduled', proposal: null };
      }

      const existingProp = await one<ProposalRow>(
        tx,
        sql`SELECT * FROM schedule_proposals
            WHERE workspace_id = ${ws} AND actor_user_id = ${actor.userId}
              AND fingerprint = ${input.fingerprint}
              AND state IN ('pending_consent', 'awaiting_details', 'dismissed', 'accepted')
            ORDER BY updated_at DESC LIMIT 1`,
      );
      if (existingProp) {
        if (existingProp.state === 'dismissed') {
          return { created: false, suppressedReason: 'previously_dismissed', proposal: null };
        }
        if (existingProp.state === 'accepted') {
          return { created: false, suppressedReason: 'already_accepted', proposal: null };
        }
        if (new Date(existingProp.expires_at).getTime() > Date.now()) {
          return { created: false, suppressedReason: null, proposal: this.rowToProposalView(existingProp) };
        }
      }

      const expiresAt = new Date(Date.now() + (input.ttlHours ?? 72) * 3_600_000);
      const inserted = await one<ProposalRow>(
        tx,
        sql`INSERT INTO schedule_proposals (
              workspace_id, actor_user_id, thread_id, originating_turn_id,
              intent, origin, state, reason_summary, candidate_json,
              missing_fields_json, source_ref_json, evidence_version,
              fingerprint, revision, expires_at
            ) VALUES (
              ${ws}, ${actor.userId}, ${input.threadId ?? null}, ${input.originatingTurnId ?? null},
              ${input.intent}, ${input.origin}, ${input.state}, ${input.reasonSummary},
              ${jsonb(input.candidate)}, ${jsonb(input.missingFields ?? [])},
              ${input.sourceRef ? jsonb(input.sourceRef) : null}, ${input.evidenceVersion ?? null},
              ${input.fingerprint}, 1, ${expiresAt.toISOString()}
            )
            RETURNING *`,
      );
      return {
        created: true,
        suppressedReason: null,
        proposal: inserted ? this.rowToProposalView(inserted) : null,
      };
    };

    const res = existingTx
      ? await execute(existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    if (res.created && res.proposal) {
      this.emitRealtime({
        type: 'proposal_changed',
        workspaceId: ws,
        recipientUserId: actor.userId,
        resourceId: res.proposal.id,
        occurredAt: new Date().toISOString(),
        payload: { state: res.proposal.state },
      });
    }
    return res;
  }

  async listProposals(
    ws: string,
    userId: string,
    filter: 'active' | 'all' = 'active',
  ): Promise<ScheduleProposalView[]> {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const rows = await q<ProposalRow>(
          tx,
          filter === 'active'
            ? sql`SELECT * FROM schedule_proposals
                  WHERE workspace_id = ${ws} AND actor_user_id = ${userId}
                    AND state IN ('pending_consent', 'awaiting_details')
                    AND expires_at > now()
                  ORDER BY created_at DESC LIMIT 20`
            : sql`SELECT * FROM schedule_proposals
                  WHERE workspace_id = ${ws} AND actor_user_id = ${userId}
                  ORDER BY created_at DESC LIMIT 30`,
        );
        return rows.map((r) => this.rowToProposalView(r));
      },
      { userId },
    );
  }

  async acceptProposal(
    ws: string,
    actor: ScheduleActorContext,
    proposalId: string,
    input: {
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
    },
    opts?: { existingTx?: Tx; nowUtc?: Date },
  ): Promise<{
    idempotentReplay: boolean;
    proposal: ScheduleProposalView;
    entry: ScheduleOccurrenceView;
    nextReminderAt: string | null;
  }> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      throw apiError(HttpStatus.FORBIDDEN, 'schedule_permission_denied', 'Permission denied.');
    }

    const execute = async (tx: Tx) => {
      const prop = await one<ProposalRow>(
        tx,
        sql`SELECT * FROM schedule_proposals WHERE workspace_id = ${ws} AND id = ${proposalId} FOR UPDATE`,
      );
      if (!prop || prop.actor_user_id !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'proposal_not_found', 'Schedule suggestion not found.');
      }

      // Idempotent double-click replay on already-accepted proposal!
      if (prop.state === 'accepted' && prop.accepted_entry_id) {
        const existingEntry = await one<ScheduleEntryRow>(
          tx,
          sql`SELECT * FROM schedule_entries WHERE workspace_id = ${ws} AND id = ${prop.accepted_entry_id}`,
        );
        if (existingEntry) {
          const occKey = buildOccurrenceKey(
            normalizeDateStr(existingEntry.local_start_date)!,
            existingEntry.local_start_time,
          );
          return {
            idempotentReplay: true,
            proposal: this.rowToProposalView(prop),
            entry: this.rowToOccurrenceView(
              existingEntry,
              occKey,
              existingEntry.start_at ? new Date(existingEntry.start_at) : null,
              existingEntry.end_at ? new Date(existingEntry.end_at) : null,
              actor,
              null,
            ),
            nextReminderAt: null,
          };
        }
      }

      if (prop.state === 'dismissed' || prop.state === 'superseded') {
        throw apiError(HttpStatus.CONFLICT, 'proposal_no_longer_active', `This suggestion was already ${prop.state}.`);
      }
      if (new Date(prop.expires_at).getTime() <= (opts?.nowUtc ?? new Date()).getTime()) {
        await tx.execute(sql`UPDATE schedule_proposals SET state = 'expired', updated_at = now() WHERE id = ${prop.id}`);
        throw apiError(HttpStatus.GONE, 'proposal_expired', 'This schedule suggestion has expired.');
      }
      if (input.expectedRevision !== undefined && prop.revision !== input.expectedRevision) {
        throw apiError(HttpStatus.CONFLICT, 'proposal_stale', 'This suggestion changed; review the latest version.', {
          currentRevision: prop.revision,
        });
      }

      const ov = input.overrides ?? {};
      const cand = prop.candidate_json;
      const localStartDate = ov.localStartDate ?? cand.localStartDate;
      const localStartTime = ov.localStartTime !== undefined ? ov.localStartTime : cand.localStartTime;
      if (!localStartDate) {
        throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'missing_date', 'Please choose a date before saving.');
      }
      if (!cand.dateOnly && !localStartTime) {
        throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'missing_time', 'Please choose a time before saving.');
      }

      const remOffset = ov.reminderOffsetMinutes ?? cand.reminderOffsetMinutes;
      const created = await this.createEntry(
        ws,
        actor,
        {
          requestId: input.requestId ?? `accept-proposal-${prop.id}`,
          title: ov.title ?? cand.title,
          notes: ov.notes !== undefined ? ov.notes : cand.notes,
          categoryKey: cand.categoryKey || 'client-meeting',
          categoryLabel: cand.categoryLabel,
          eventKind: cand.eventKind,
          platformKey: cand.platformKey,
          privacy: 'private',
          allDay: cand.allDay,
          dateOnly: cand.dateOnly || !localStartTime,
          localStartDate,
          localStartTime: localStartTime ?? null,
          durationMinutes: ov.durationMinutes !== undefined ? ov.durationMinutes : cand.durationMinutes,
          timezone: ov.timezone ?? cand.timezone ?? DEFAULT_SCHEDULE_TIMEZONE,
          rrule: cand.rrule,
          location: cand.location,
          clientLabel: cand.clientLabel,
          reminderEnabled: ov.reminderEnabled ?? cand.reminderEnabled,
          reminderRules:
            remOffset !== null && remOffset !== undefined
              ? [{ ruleKey: 'default_in_app', channel: 'in_app', offsetMinutes: remOffset, absoluteTimeLocal: null }]
              : undefined,
          origin: (prop.origin as ScheduleOrigin) || 'chat_inferred',
          sourceRef: prop.source_ref_json,
          obligationFingerprint: prop.fingerprint,
          allowConflictOverlap: Boolean(ov.allowConflictOverlap),
        },
        { existingTx: tx, nowUtc: opts?.nowUtc },
      );

      const updatedProp = await one<ProposalRow>(
        tx,
        sql`UPDATE schedule_proposals
            SET state = 'accepted', accepted_entry_id = ${created.entry.entryId},
                revision = revision + 1, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${prop.id}
            RETURNING *`,
      );

      return {
        idempotentReplay: false,
        proposal: this.rowToProposalView(updatedProp ?? prop),
        entry: created.entry,
        nextReminderAt: created.nextReminderAt,
      };
    };

    const res = opts?.existingTx
      ? await execute(opts.existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    if (!res.idempotentReplay) {
      this.emitRealtime({
        type: 'proposal_changed',
        workspaceId: ws,
        recipientUserId: actor.userId,
        resourceId: proposalId,
        occurredAt: new Date().toISOString(),
        payload: { state: 'accepted', entryId: res.entry.entryId },
      });
    }

    return res;
  }

  async dismissProposal(
    ws: string,
    actor: ScheduleActorContext,
    proposalId: string,
    existingTx?: Tx,
  ): Promise<{ id: string; state: 'dismissed' }> {
    const execute = async (tx: Tx) => {
      const prop = await one<ProposalRow>(
        tx,
        sql`SELECT * FROM schedule_proposals WHERE workspace_id = ${ws} AND id = ${proposalId} FOR UPDATE`,
      );
      if (!prop || prop.actor_user_id !== actor.userId) {
        throw apiError(HttpStatus.NOT_FOUND, 'proposal_not_found', 'Schedule suggestion not found.');
      }
      if (prop.state !== 'dismissed') {
        await tx.execute(sql`
          UPDATE schedule_proposals
          SET state = 'dismissed', revision = revision + 1, updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${prop.id}`);
      }
      return { id: prop.id, state: 'dismissed' as const };
    };

    const res = existingTx
      ? await execute(existingTx)
      : await this.database.withTenant(ws, execute, { userId: actor.userId });

    this.emitRealtime({
      type: 'proposal_changed',
      workspaceId: ws,
      recipientUserId: actor.userId,
      resourceId: proposalId,
      occurredAt: new Date().toISOString(),
      payload: { state: 'dismissed' },
    });
    return res;
  }

  /* --------------------------------------------------------------------------
   * RECIPIENT-SCOPED NOTIFICATION INBOX & CURSOR CHANGES
   * -------------------------------------------------------------------------- */

  async listInbox(
    ws: string,
    userId: string,
    limit = 30,
    unreadOnly = false,
  ): Promise<{ notifications: ScheduleNotificationView[]; unreadCount: number; cursor: string }> {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const rows = await q<NotificationRow>(
          tx,
          unreadOnly
            ? sql`SELECT id, entry_id, occurrence_key, title, body, scheduled_for, event_start_at,
                         event_local_date, timezone, kind, read_at, dismissed_at, snoozed_until, created_at
                  FROM schedule_notifications
                  WHERE workspace_id = ${ws} AND recipient_user_id = ${userId}
                    AND dismissed_at IS NULL AND read_at IS NULL
                  ORDER BY created_at DESC LIMIT ${Math.min(limit, 100)}`
            : sql`SELECT id, entry_id, occurrence_key, title, body, scheduled_for, event_start_at,
                         event_local_date, timezone, kind, read_at, dismissed_at, snoozed_until, created_at
                  FROM schedule_notifications
                  WHERE workspace_id = ${ws} AND recipient_user_id = ${userId}
                    AND dismissed_at IS NULL
                  ORDER BY created_at DESC LIMIT ${Math.min(limit, 100)}`,
        );
        const countRow = await one<{ cnt: number }>(
          tx,
          sql`SELECT count(*)::int AS cnt FROM schedule_notifications
              WHERE workspace_id = ${ws} AND recipient_user_id = ${userId}
                AND dismissed_at IS NULL AND read_at IS NULL`,
        );
        return {
          notifications: rows.map((r) => ({
            id: r.id,
            entryId: r.entry_id,
            occurrenceKey: r.occurrence_key,
            title: r.title,
            body: r.body,
            scheduledFor: r.scheduled_for,
            eventStartAt: r.event_start_at,
            eventLocalDate: normalizeDateStr(r.event_local_date),
            timezone: r.timezone,
            kind: r.kind,
            readAt: r.read_at,
            dismissedAt: r.dismissed_at,
            snoozedUntil: r.snoozed_until,
            createdAt: r.created_at,
          })),
          unreadCount: countRow?.cnt ?? 0,
          cursor: new Date().toISOString(),
        };
      },
      { userId },
    );
  }

  async markNotificationRead(ws: string, userId: string, notificationId: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const updated = await one<{ id: string }>(
          tx,
          sql`UPDATE schedule_notifications
              SET read_at = COALESCE(read_at, now())
              WHERE workspace_id = ${ws} AND recipient_user_id = ${userId} AND id = ${notificationId}
              RETURNING id`,
        );
        if (!updated) throw apiError(HttpStatus.NOT_FOUND, 'notification_not_found', 'Notification not found.');
        return { id: updated.id, read: true };
      },
      { userId },
    );
  }

  async dismissNotification(ws: string, userId: string, notificationId: string) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const updated = await one<{ id: string }>(
          tx,
          sql`UPDATE schedule_notifications
              SET dismissed_at = COALESCE(dismissed_at, now()), read_at = COALESCE(read_at, now())
              WHERE workspace_id = ${ws} AND recipient_user_id = ${userId} AND id = ${notificationId}
              RETURNING id`,
        );
        if (!updated) throw apiError(HttpStatus.NOT_FOUND, 'notification_not_found', 'Notification not found.');
        return { id: updated.id, dismissed: true };
      },
      { userId },
    );
  }

  async snoozeNotification(
    ws: string,
    actor: ScheduleActorContext,
    notificationId: string,
    snoozeMinutes: number,
  ) {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<{ id: string; entry_id: string | null; occurrence_key: string }>(
          tx,
          sql`SELECT id, entry_id, occurrence_key FROM schedule_notifications
              WHERE workspace_id = ${ws} AND recipient_user_id = ${actor.userId} AND id = ${notificationId}`,
        );
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'notification_not_found', 'Notification not found.');
        const snoozedUntil = new Date(Date.now() + snoozeMinutes * 60_000);
        await tx.execute(sql`
          UPDATE schedule_notifications
          SET snoozed_until = ${snoozedUntil.toISOString()}, read_at = COALESCE(read_at, now())
          WHERE id = ${row.id}`);
        if (row.entry_id) {
          await this.snoozePersonalReminder(ws, actor, row.entry_id, {
            occurrenceKey: row.occurrence_key,
            snoozeMinutes,
          });
        }
        return { id: row.id, snoozedUntil: snoozedUntil.toISOString() };
      },
      { userId: actor.userId },
    );
  }

  async getChangesSince(
    ws: string,
    userId: string,
    sinceIso: string | null,
  ): Promise<{ changed: boolean; latestNotifications: ScheduleNotificationView[]; cursor: string }> {
    const since = sinceIso && !Number.isNaN(Date.parse(sinceIso)) ? new Date(sinceIso) : new Date(Date.now() - 60_000);
    return this.database.withTenant(
      ws,
      async (tx) => {
        const changedEntry = await one<{ id: string }>(
          tx,
          sql`SELECT id FROM schedule_entries
              WHERE workspace_id = ${ws}
                AND (owner_user_id = ${userId} OR privacy = 'workspace_shared')
                AND updated_at > ${since.toISOString()}
              LIMIT 1`,
        );
        const notifs = await q<NotificationRow>(
          tx,
          sql`SELECT id, entry_id, occurrence_key, title, body, scheduled_for, event_start_at,
                     event_local_date, timezone, kind, read_at, dismissed_at, snoozed_until, created_at
              FROM schedule_notifications
              WHERE workspace_id = ${ws} AND recipient_user_id = ${userId}
                AND dismissed_at IS NULL AND created_at > ${since.toISOString()}
              ORDER BY created_at ASC LIMIT 20`,
        );
        return {
          changed: Boolean(changedEntry) || notifs.length > 0,
          latestNotifications: notifs.map((r) => ({
            id: r.id,
            entryId: r.entry_id,
            occurrenceKey: r.occurrence_key,
            title: r.title,
            body: r.body,
            scheduledFor: r.scheduled_for,
            eventStartAt: r.event_start_at,
            eventLocalDate: normalizeDateStr(r.event_local_date),
            timezone: r.timezone,
            kind: r.kind,
            readAt: r.read_at,
            dismissedAt: r.dismissed_at,
            snoozedUntil: r.snoozed_until,
            createdAt: r.created_at,
          })),
          cursor: new Date().toISOString(),
        };
      },
      { userId },
    );
  }

  /* --------------------------------------------------------------------------
   * SAFE LEGACY LOCALSTORAGE IMPORT (Exclude Seed/Demo Data, Quarantine Ambiguous)
   * -------------------------------------------------------------------------- */

  previewLegacyImport(input: {
    timezone: string;
    items: Array<{
      legacyId: string;
      sourceKey: 'schedule_v4' | 'schedule_v3' | 'reminders_v1';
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
    }>;
  }) {
    const tz = isValidIanaTimezone(input.timezone) ? input.timezone : DEFAULT_SCHEDULE_TIMEZONE;
    const ready: Array<{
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
    }> = [];
    const skippedSeeds: string[] = [];
    const quarantined: Array<{ legacyId: string; title: string; reason: string; rawDateTime?: string }> = [];

    for (const item of input.items) {
      if (
        KNOWN_LEGACY_SEED_IDS.has(item.legacyId) ||
        /^rem-demo-/i.test(item.legacyId) ||
        /^ev-live-/i.test(item.legacyId)
      ) {
        skippedSeeds.push(item.legacyId);
        continue;
      }

      if (item.dateKey && parseIsoDate(item.dateKey)) {
        const localTime =
          item.startHour !== undefined
            ? `${pad2(item.startHour)}:${pad2(item.startMinute ?? 0)}`
            : null;
        ready.push({
          legacyId: item.legacyId,
          title: item.title.trim(),
          localStartDate: item.dateKey,
          localStartTime: localTime,
          durationMinutes: localTime ? (item.durationMinutes ?? 60) : null,
          timezone: tz,
          categoryKey: item.categoryKey ?? 'client-meeting',
          platformKey: (['meet', 'zoom', 'teams', 'phone', 'in-person', 'dispatch', 'warehouse', 'rfq-review', 'audit', 'reminder'].includes(item.platformKey ?? '')
            ? item.platformKey
            : 'meet') as SchedulePlatformKey,
          reminderEnabled: Boolean(item.reminderSet),
          notes: item.notes?.trim() || null,
        });
      } else {
        quarantined.push({
          legacyId: item.legacyId,
          title: item.title,
          reason: 'Ambiguous or missing date/time string — confirm date and time before importing.',
          rawDateTime: item.dateTimeLabel ?? item.dateKey,
        });
      }
    }

    return { assumedTimezone: tz, ready, skippedSeeds, quarantined };
  }

  async commitLegacyImport(
    ws: string,
    actor: ScheduleActorContext,
    input: Parameters<SchedulesService['previewLegacyImport']>[0],
  ) {
    const preview = this.previewLegacyImport(input);
    const importedIds: string[] = [];
    let replayedCount = 0;

    for (const item of preview.ready) {
      const res = await this.createEntry(ws, actor, {
        requestId: `legacy-import:${item.legacyId}`,
        title: item.title,
        notes: item.notes,
        categoryKey: item.categoryKey,
        eventKind: item.localStartTime ? 'meeting' : 'reminder',
        platformKey: item.platformKey,
        privacy: 'private',
        allDay: !item.localStartTime,
        dateOnly: !item.localStartTime,
        localStartDate: item.localStartDate,
        localStartTime: item.localStartTime,
        durationMinutes: item.durationMinutes,
        timezone: item.timezone,
        reminderEnabled: item.reminderEnabled,
        origin: 'legacy_import',
        allowConflictOverlap: true,
      });
      if (res.idempotentReplay) replayedCount += 1;
      importedIds.push(res.entry.entryId);
    }

    return {
      importedCount: importedIds.length,
      replayedCount,
      skippedSeedCount: preview.skippedSeeds.length,
      quarantined: preview.quarantined,
      importedIds,
    };
  }

  /* --------------------------------------------------------------------------
   * INTERNAL HELPERS (Visibility, Reminder Job Materialization, Free Slots)
   * -------------------------------------------------------------------------- */

  private canViewRow(row: ScheduleEntryRow, actor: ScheduleActorContext): boolean {
    if (row.owner_user_id === actor.userId) return true;
    return row.privacy === 'workspace_shared';
  }

  private assertCanEditRow(row: ScheduleEntryRow, actor: ScheduleActorContext): void {
    if (row.owner_user_id === actor.userId) return;
    if (row.privacy === 'workspace_shared' && actor.capabilities.includes('schedules.manage_shared')) return;
    throw apiError(
      HttpStatus.FORBIDDEN,
      'schedule_edit_forbidden',
      'Only the calendar owner (or an authorized shared-calendar manager) can modify this event.',
    );
  }

  async scheduleReminderJobsForEntry(
    tx: Tx,
    ws: string,
    row: ScheduleEntryRow,
    nowUtc: Date,
    prefs: SchedulePreferencesView,
  ): Promise<{ scheduledCount: number; omittedPastDefaultReminder: boolean; nextReminderAt: string | null }> {
    if (!row.reminder_enabled || row.status !== 'confirmed') {
      return { scheduledCount: 0, omittedPastDefaultReminder: false, nextReminderAt: null };
    }

    const startLocalDate = normalizeDateStr(row.local_start_date)!;
    const rangeToDate = row.rrule
      ? formatIsoDate(
          utcToZonedParts(new Date(nowUtc.getTime() + RECURRING_HORIZON_DAYS * 86_400_000), row.timezone).year,
          utcToZonedParts(new Date(nowUtc.getTime() + RECURRING_HORIZON_DAYS * 86_400_000), row.timezone).month,
          utcToZonedParts(new Date(nowUtc.getTime() + RECURRING_HORIZON_DAYS * 86_400_000), row.timezone).day,
        )
      : startLocalDate;

    const occs = expandScheduleOccurrences({
      localStartDate: startLocalDate,
      localEndDate: normalizeDateStr(row.local_end_date),
      localStartTime: row.local_start_time,
      durationMinutes: row.duration_minutes,
      timezone: row.timezone,
      dateOnly: row.date_only,
      allDay: row.all_day,
      rrule: row.rrule,
      rangeFromDate: startLocalDate,
      rangeToDate,
      maxOccurrences: 64,
    });

    let scheduledCount = 0;
    let omittedPastDefaultReminder = false;
    let earliest: Date | null = null;

    for (const occ of occs) {
      const res = await this.enqueueJobsForOccurrence(
        tx,
        ws,
        row,
        occ.occurrenceKey,
        occ.localStartDate,
        occ.startAt,
        nowUtc,
        prefs,
      );
      scheduledCount += res.scheduledCount;
      if (res.omittedPastDefaultReminder) omittedPastDefaultReminder = true;
      if (res.nextReminderAt) {
        const dt = new Date(res.nextReminderAt);
        if (!earliest || dt.getTime() < earliest.getTime()) earliest = dt;
      }
    }

    return {
      scheduledCount,
      omittedPastDefaultReminder,
      nextReminderAt: earliest ? earliest.toISOString() : null,
    };
  }

  private async enqueueJobsForOccurrence(
    tx: Tx,
    ws: string,
    row: ScheduleEntryRow,
    occurrenceKey: string,
    occLocalDate: string,
    occStartAt: Date | null,
    nowUtc: Date,
    prefs: SchedulePreferencesView,
  ): Promise<{ scheduledCount: number; omittedPastDefaultReminder: boolean; nextReminderAt: string | null }> {
    const rules: ScheduleReminderRule[] =
      Array.isArray(row.reminder_rules_json) && row.reminder_rules_json.length > 0
        ? row.reminder_rules_json
        : [
            {
              ruleKey: 'default_in_app',
              channel: 'in_app',
              offsetMinutes: row.date_only ? null : row.event_kind === 'reminder' ? 0 : prefs.defaultReminderOffsetMinutes,
              absoluteTimeLocal: row.date_only ? prefs.defaultDeadlineReminderTime : null,
            },
          ];

    let scheduledCount = 0;
    let omittedPastDefaultReminder = false;
    let earliest: Date | null = null;

    for (const rule of rules) {
      let scheduledFor: Date | null = null;
      if (occStartAt) {
        const offsetMin = rule.offsetMinutes ?? 0;
        scheduledFor = new Date(occStartAt.getTime() - offsetMin * 60_000);
      } else if (rule.absoluteTimeLocal) {
        // Date-only deadline with explicit separate reminder time (never invented midnight alert!)
        scheduledFor = localDateTimeToUtc(occLocalDate, rule.absoluteTimeLocal, row.timezone).utc;
      }

      if (!scheduledFor) continue;

      // If an event starts sooner than the default lead time, omit the already-past default alert
      if (scheduledFor.getTime() < nowUtc.getTime() - 30_000) {
        if (rule.ruleKey === 'default_in_app' && (rule.offsetMinutes ?? 0) > 0) {
          omittedPastDefaultReminder = true;
          continue;
        }
        // For point reminders explicitly set to "now", allow immediate delivery; skip ancient past occurrences
        if (scheduledFor.getTime() < nowUtc.getTime() - 5 * 60_000) continue;
      }

      await tx.execute(sql`
        INSERT INTO schedule_reminder_jobs (
          workspace_id, entry_id, occurrence_key, recipient_user_id,
          entry_version, rule_key, channel, scheduled_for,
          event_start_at, event_local_date, status
        ) VALUES (
          ${ws}, ${row.id}, ${occurrenceKey}, ${row.owner_user_id},
          ${row.version}, ${rule.ruleKey}, ${rule.channel}, ${scheduledFor.toISOString()},
          ${occStartAt ? occStartAt.toISOString() : null}, ${occLocalDate}, 'pending'
        )
        ON CONFLICT (workspace_id, entry_id, occurrence_key, recipient_user_id, rule_key, entry_version)
        DO NOTHING`);

      scheduledCount += 1;
      if (!earliest || scheduledFor.getTime() < earliest.getTime()) earliest = scheduledFor;
    }

    return {
      scheduledCount,
      omittedPastDefaultReminder,
      nextReminderAt: earliest ? earliest.toISOString() : null,
    };
  }

  private async fetchVisibleEntriesInRange(
    tx: Tx,
    ws: string,
    userId: string,
    fromDate: string,
    toDate: string,
    includeCancelled: boolean,
    includeShared: boolean,
    categoryKey?: string,
  ): Promise<ScheduleEntryRow[]> {
    const statusClause = includeCancelled ? sql`` : sql`AND status != 'cancelled'`;
    const visClause = includeShared
      ? sql`AND (owner_user_id = ${userId} OR privacy = 'workspace_shared')`
      : sql`AND owner_user_id = ${userId}`;
    const catClause = categoryKey ? sql`AND category_key = ${categoryKey}` : sql``;
    const prevDate = addCalendarDays(fromDate, -1);

    return q<ScheduleEntryRow>(
      tx,
      sql`SELECT * FROM schedule_entries
          WHERE workspace_id = ${ws}
            ${visClause}
            ${statusClause}
            ${catClause}
            AND (
              (rrule IS NOT NULL AND local_start_date <= ${toDate})
              OR (rrule IS NULL AND local_start_date <= ${toDate} AND COALESCE(local_end_date, local_start_date) >= ${prevDate})
            )
          ORDER BY local_start_date ASC, start_at ASC NULLS FIRST
          LIMIT 500`,
    );
  }

  private async fetchOverridesForEntries(
    tx: Tx,
    ws: string,
    entryIds: string[],
  ): Promise<Map<string, OccurrenceOverrideRow>> {
    const map = new Map<string, OccurrenceOverrideRow>();
    if (entryIds.length === 0) return map;
    const rows = await q<OccurrenceOverrideRow>(
      tx,
      sql`SELECT entry_id, occurrence_key, override_status, revised_title, revised_notes,
                 revised_start_at, revised_end_at, revised_local_date, revised_local_time,
                 revised_duration_minutes, revised_timezone, revised_location, revised_meeting_link
          FROM schedule_occurrence_overrides
          WHERE workspace_id = ${ws} AND entry_id = ANY(${uuidArray(entryIds)})`,
    );
    for (const r of rows) {
      map.set(`${r.entry_id}:${r.occurrence_key}`, r);
    }
    return map;
  }

  private async fetchNextPendingRemindersMap(
    tx: Tx,
    ws: string,
    userId: string,
    entryIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (entryIds.length === 0) return map;
    const rows = await q<{ entry_id: string; occurrence_key: string; scheduled_for: string }>(
      tx,
      sql`SELECT DISTINCT ON (entry_id, occurrence_key) entry_id, occurrence_key, scheduled_for
          FROM schedule_reminder_jobs
          WHERE workspace_id = ${ws} AND recipient_user_id = ${userId}
            AND entry_id = ANY(${uuidArray(entryIds)}) AND status = 'pending'
          ORDER BY entry_id, occurrence_key, scheduled_for ASC`,
    );
    for (const r of rows) {
      map.set(`${r.entry_id}:${r.occurrence_key}`, r.scheduled_for);
    }
    return map;
  }

  private materializeEntryOccurrences(
    row: ScheduleEntryRow,
    overrides: Map<string, OccurrenceOverrideRow>,
    fromDate: string,
    toDate: string,
    actor: ScheduleActorContext,
    pendingMap?: Map<string, string>,
  ): ScheduleOccurrenceView[] {
    const expanded = expandScheduleOccurrences({
      localStartDate: normalizeDateStr(row.local_start_date)!,
      localEndDate: normalizeDateStr(row.local_end_date),
      localStartTime: row.local_start_time,
      durationMinutes: row.duration_minutes,
      timezone: row.timezone,
      dateOnly: row.date_only,
      allDay: row.all_day,
      rrule: row.rrule,
      rangeFromDate: fromDate,
      rangeToDate: toDate,
    });

    const out: ScheduleOccurrenceView[] = [];
    for (const occ of expanded) {
      const ov = overrides.get(`${row.id}:${occ.occurrenceKey}`);
      const nextRem = pendingMap?.get(`${row.id}:${occ.occurrenceKey}`) ?? null;
      const view = this.rowToOccurrenceView(row, occ.occurrenceKey, occ.startAt, occ.endAt, actor, nextRem);
      view.localStartDate = occ.localStartDate;
      view.localEndDate = occ.localEndDate;
      view.localStartTime = occ.localStartTime;
      if (ov) {
        if (ov.override_status === 'cancelled') view.status = 'cancelled';
        if (ov.override_status === 'completed') view.status = 'completed';
        if (ov.revised_title) view.title = ov.revised_title;
        if (ov.revised_notes !== null) view.notes = ov.revised_notes;
        if (ov.revised_start_at) view.startAt = ov.revised_start_at;
        if (ov.revised_end_at) view.endAt = ov.revised_end_at;
        if (ov.revised_local_date) view.localStartDate = normalizeDateStr(ov.revised_local_date)!;
        if (ov.revised_local_time) view.localStartTime = ov.revised_local_time;
        if (ov.revised_duration_minutes !== null) view.durationMinutes = ov.revised_duration_minutes;
        if (ov.revised_timezone) view.timezone = ov.revised_timezone;
        if (ov.revised_location !== null) view.location = ov.revised_location;
        if (ov.revised_meeting_link !== null) view.meetingLink = ov.revised_meeting_link;
      }
      out.push(view);
    }
    return out;
  }

  private async computeFreeSlotsInTx(
    tx: Tx,
    ws: string,
    actor: ScheduleActorContext,
    query: { date: string; durationMinutes: number; timezone: string; limit: number },
  ): Promise<Array<{ startTime: string; endTime: string; startAt: string; endAt: string }>> {
    const rows = await this.fetchVisibleEntriesInRange(tx, ws, actor.userId, query.date, query.date, false, true);
    const overrides = await this.fetchOverridesForEntries(tx, ws, rows.map((r) => r.id));

    const busy: Array<{ start: number; end: number }> = [];
    for (const row of rows) {
      if (!row.is_blocking || row.status !== 'confirmed') continue;
      const occs = this.materializeEntryOccurrences(row, overrides, query.date, query.date, actor);
      for (const occ of occs) {
        if (occ.status !== 'confirmed' || !occ.startAt || !occ.endAt) continue;
        busy.push({ start: new Date(occ.startAt).getTime(), end: new Date(occ.endAt).getTime() });
      }
    }

    const slots: Array<{ startTime: string; endTime: string; startAt: string; endAt: string }> = [];
    // Offer practical 30-min stepped daytime windows between 09:00 and 18:30 local
    for (let min = 9 * 60; min + query.durationMinutes <= 18 * 60 + 30; min += 30) {
      const sh = Math.floor(min / 60);
      const sm = min % 60;
      const eh = Math.floor((min + query.durationMinutes) / 60);
      const em = (min + query.durationMinutes) % 60;
      const sTime = `${pad2(sh)}:${pad2(sm)}`;
      const eTime = `${pad2(eh)}:${pad2(em)}`;
      const sUtc = localDateTimeToUtc(query.date, sTime, query.timezone).utc;
      const eUtc = new Date(sUtc.getTime() + query.durationMinutes * 60_000);
      const overlaps = busy.some((b) => intervalsOverlap(sUtc.getTime(), eUtc.getTime(), b.start, b.end));
      if (!overlaps) {
        slots.push({
          startTime: sTime,
          endTime: eTime,
          startAt: sUtc.toISOString(),
          endAt: eUtc.toISOString(),
        });
        if (slots.length >= query.limit) break;
      }
    }
    return slots;
  }

  private rowToOccurrenceView(
    row: ScheduleEntryRow,
    occurrenceKey: string,
    startAt: Date | null,
    endAt: Date | null,
    actor: ScheduleActorContext,
    nextReminderAt: string | null,
  ): ScheduleOccurrenceView {
    const isOwner = row.owner_user_id === actor.userId;
    const canEdit =
      isOwner ||
      (row.privacy === 'workspace_shared' && actor.capabilities.includes('schedules.manage_shared'));
    return {
      entryId: row.id,
      occurrenceKey,
      title: row.title,
      notes: isOwner || row.privacy === 'workspace_shared' ? row.notes : null,
      categoryKey: row.category_key,
      categoryLabel: row.category_label,
      eventKind: row.event_kind,
      platformKey: row.platform_key,
      privacy: row.privacy,
      status: row.status,
      isBlocking: row.is_blocking,
      allDay: row.all_day,
      dateOnly: row.date_only,
      startAt: startAt ? startAt.toISOString() : null,
      endAt: endAt ? endAt.toISOString() : null,
      localStartDate: normalizeDateStr(row.local_start_date)!,
      localEndDate: normalizeDateStr(row.local_end_date),
      localStartTime: row.local_start_time,
      durationMinutes: row.duration_minutes,
      timezone: row.timezone,
      isRecurring: Boolean(row.rrule),
      rrule: row.rrule,
      location: row.location,
      meetingLink: row.meeting_link,
      clientLabel: row.client_label,
      sourceKind: row.source_kind,
      sourceId: row.source_id,
      sourceLocator: row.source_locator,
      origin: row.origin,
      version: row.version,
      reminderEnabled: row.reminder_enabled,
      reminderRules: Array.isArray(row.reminder_rules_json) ? row.reminder_rules_json : [],
      nextReminderAt,
      isOwner,
      canEdit,
      updatedAt: row.updated_at,
    };
  }

  private rowToProposalView(row: ProposalRow): ScheduleProposalView {
    return {
      id: row.id,
      intent: row.intent,
      origin: row.origin,
      state: row.state,
      reasonSummary: row.reason_summary,
      candidate: row.candidate_json,
      missingFields: Array.isArray(row.missing_fields_json) ? row.missing_fields_json : [],
      sourceRef: row.source_ref_json,
      evidenceVersion: row.evidence_version,
      revision: row.revision,
      acceptedEntryId: row.accepted_entry_id,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  }

  /** Helper for generating a stable idempotency key for chat turns. */
  buildTurnRequestKey(turnId: string, ordinal = 0): string {
    return `turn:${turnId}:${ordinal}:${randomUUID().slice(0, 6)}`;
  }
}
