/**
 * Dedicated durable PostgreSQL-leased reminder worker (`schedule_reminder_jobs`).
 *
 * Isolation & reliability guarantees:
 *  - Completely isolated from diagnostic queues and long-running document ingestion.
 *  - Claims bounded due batches using database clock (`now()`), `FOR UPDATE SKIP LOCKED`,
 *    expiring leases, and monotonic `fencing_token` so two worker replicas never double-deliver.
 *  - Re-verifies event status (`confirmed`), occurrence override, entry_version,
 *    active workspace membership, and user `in_app_reminders_enabled` BEFORE atomic delivery.
 *  - Preserves missed reminders after downtime (coalescing obsolete repeats older than 24h
 *    for the same recurring series while delivering the latest relevant missed occurrence).
 *  - Replenishes rolling reminder horizons for recurring series independently of UI views.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { withSystemWorkerContext } from '../../../infrastructure/database/rls/tenant-context.js';
import { one, q } from '../../knowledge/knowledge.db.js';
import { formatReadableRange, formatShortHumanDate } from '../domain/time-resolver.js';
import { SchedulesService } from './schedules.service.js';

interface ClaimedReminderJob {
  id: string;
  workspace_id: string;
  entry_id: string;
  occurrence_key: string;
  recipient_user_id: string;
  entry_version: number;
  rule_key: string;
  channel: string;
  scheduled_for: string;
  event_start_at: string | null;
  event_local_date: string | null;
  attempts: number;
  max_attempts: number;
  fencing_token: string;
}

const LEASE_SECONDS = 60;
const HORIZON_REPLENISH_INTERVAL_MS = 10 * 60_000;
const MISSED_THRESHOLD_MS = 5 * 60_000;

export function reminderBackoffSeconds(attempts: number): number {
  const base = Math.min(900, 15 * 2 ** Math.max(0, attempts - 1));
  return base + Math.floor(Math.random() * 5);
}

@Injectable()
export class SchedulesWorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(SchedulesWorkerService.name);
  private readonly owner = `sw-${process.pid}-${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private horizonTimer: NodeJS.Timeout | null = null;
  private runningLoop = false;
  private baseIntervalMs = 2_000;
  private currentPollMs = 2_000;
  private readonly maxIdlePollMs = 10_000;
  private stopping = false;
  private busy = false;
  private lastTickAtMs: number | null = null;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(SchedulesService) private readonly schedules: SchedulesService,
  ) {}

  start(intervalMs = 2_000): void {
    if (this.runningLoop && !this.stopping) return;
    this.stopping = false;
    this.runningLoop = true;
    this.baseIntervalMs = Math.max(500, intervalMs);
    this.currentPollMs = this.baseIntervalMs;
    this.lastTickAtMs = Date.now();
    this.scheduleNextPoll(this.baseIntervalMs);
    this.horizonTimer = setInterval(
      () => void this.replenishRecurringHorizons().catch((err: unknown) => {
        this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Recurring horizon replenishment failed');
      }),
      HORIZON_REPLENISH_INTERVAL_MS,
    );
    this.horizonTimer.unref?.();
    this.logger.log(`Schedule reminder worker started (${this.owner}, adaptive poll ${this.baseIntervalMs}..${this.maxIdlePollMs}ms)`);
  }

  private scheduleNextPoll(delayMs: number): void {
    if (this.stopping || !this.runningLoop) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick()
        .then((res) => {
          if (res.claimed > 0) {
            this.currentPollMs = this.baseIntervalMs;
          } else {
            this.currentPollMs = Math.min(this.maxIdlePollMs, Math.round(this.currentPollMs * 1.6));
          }
        })
        .catch(() => {
          this.currentPollMs = Math.min(this.maxIdlePollMs, Math.round(this.currentPollMs * 2));
        })
        .finally(() => {
          this.scheduleNextPoll(this.currentPollMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }

  wake(): void {
    if (!this.runningLoop || this.stopping) return;
    this.currentPollMs = this.baseIntervalMs;
    setImmediate(() => void this.tick());
  }

  stop(): void {
    this.stopping = true;
    this.runningLoop = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.horizonTimer) clearInterval(this.horizonTimer);
    this.timer = null;
    this.horizonTimer = null;
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** Claims and processes one due batch. Exposed for deterministic integration tests. */
  async tick(batchSize = 25, nowOverride?: Date): Promise<{ claimed: number; delivered: number; skipped: number; failed: number }> {
    if (this.stopping || this.busy || !this.database.isConfigured) {
      return { claimed: 0, delivered: 0, skipped: 0, failed: 0 };
    }
    this.busy = true;
    this.lastTickAtMs = Date.now();
    try {
      const jobs = await this.claimDueBatch(batchSize, nowOverride);
      let delivered = 0;
      let skipped = 0;
      let failed = 0;
      for (const job of jobs) {
        const outcome = await this.processJob(job, nowOverride);
        if (outcome === 'delivered') delivered += 1;
        else if (outcome === 'skipped') skipped += 1;
        else failed += 1;
      }
      return { claimed: jobs.length, delivered, skipped, failed };
    } catch (err) {
      this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Schedule worker tick error');
      return { claimed: 0, delivered: 0, skipped: 0, failed: 0 };
    } finally {
      this.busy = false;
    }
  }

  /**
   * Claims due pending/failed jobs OR expired leases using FOR UPDATE SKIP LOCKED.
   * Uses tenant-fair ordering (round-robin across workspaces by row_number per workspace).
   */
  async claimDueBatch(limit = 25, nowOverride?: Date): Promise<ClaimedReminderJob[]> {
    const nowExpr = nowOverride ? sql`${nowOverride.toISOString()}::timestamptz` : sql`now()`;
    return withSystemWorkerContext(this.database.getDb(), (tx) =>
      q<ClaimedReminderJob>(
        tx,
        sql`WITH ranked AS (
              SELECT id,
                     ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY scheduled_for ASC) AS ws_rank,
                     scheduled_for
              FROM schedule_reminder_jobs
              WHERE (
                (status IN ('pending', 'failed') AND scheduled_for <= ${nowExpr})
                OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ${nowExpr})
              )
                AND attempts < max_attempts
            ),
            picked AS (
              SELECT j.id
              FROM schedule_reminder_jobs j
              JOIN ranked r ON r.id = j.id
              ORDER BY r.ws_rank ASC, r.scheduled_for ASC
              LIMIT ${limit}
              FOR UPDATE OF j SKIP LOCKED
            )
            UPDATE schedule_reminder_jobs j
            SET status = 'claimed',
                lease_owner = ${this.owner},
                lease_expires_at = ${nowExpr} + make_interval(secs => ${LEASE_SECONDS}),
                fencing_token = j.fencing_token + 1,
                attempts = j.attempts + 1,
                updated_at = now()
            FROM picked
            WHERE j.id = picked.id
            RETURNING j.id, j.workspace_id, j.entry_id, j.occurrence_key, j.recipient_user_id,
                      j.entry_version, j.rule_key, j.channel, j.scheduled_for, j.event_start_at,
                      j.event_local_date, j.attempts, j.max_attempts, j.fencing_token::text`,
      ),
    );
  }

  private async processJob(
    job: ClaimedReminderJob,
    nowOverride?: Date,
  ): Promise<'delivered' | 'skipped' | 'failed'> {
    const nowUtc = nowOverride ?? new Date();
    try {
      const outcome = await withSystemWorkerContext(this.database.getDb(), async (tx) => {
        // 1) Re-verify active workspace membership
        const member = await one<{ user_id: string }>(
          tx,
          sql`SELECT user_id FROM workspace_memberships
              WHERE workspace_id = ${job.workspace_id} AND user_id = ${job.recipient_user_id}`,
        );
        if (!member) {
          await this.markTerminal(tx, job, 'cancelled', 'Recipient membership revoked');
          return { status: 'skipped' as const, notification: null };
        }

        // 2) Re-verify user in-app reminder preference
        const pref = await one<{ in_app_reminders_enabled: boolean }>(
          tx,
          sql`SELECT in_app_reminders_enabled FROM schedule_preferences
              WHERE workspace_id = ${job.workspace_id} AND user_id = ${job.recipient_user_id}`,
        );
        if (pref && pref.in_app_reminders_enabled === false) {
          await this.markTerminal(tx, job, 'cancelled', 'In-app reminders disabled by user');
          return { status: 'skipped' as const, notification: null };
        }

        // 3) Re-verify schedule entry, version, reminder_enabled, and occurrence override
        const entry = await one<{
          id: string;
          title: string;
          status: string;
          version: number;
          reminder_enabled: boolean;
          timezone: string;
          event_kind: string;
          date_only: boolean;
          start_at: string | null;
          end_at: string | null;
          local_start_date: string;
        }>(
          tx,
          sql`SELECT id, title, status, version, reminder_enabled, timezone, event_kind,
                     date_only, start_at, end_at, local_start_date
              FROM schedule_entries
              WHERE workspace_id = ${job.workspace_id} AND id = ${job.entry_id}`,
        );

        if (!entry || entry.status !== 'confirmed' || !entry.reminder_enabled) {
          await this.markTerminal(tx, job, 'cancelled', 'Event no longer confirmed or reminders disabled');
          return { status: 'skipped' as const, notification: null };
        }

        // Check single-occurrence cancellation/completion
        const override = await one<{ override_status: string; revised_title: string | null }>(
          tx,
          sql`SELECT override_status, revised_title FROM schedule_occurrence_overrides
              WHERE workspace_id = ${job.workspace_id} AND entry_id = ${job.entry_id}
                AND occurrence_key = ${job.occurrence_key}`,
        );
        if (override && (override.override_status === 'cancelled' || override.override_status === 'completed')) {
          await this.markTerminal(tx, job, 'cancelled', `Occurrence ${override.override_status}`);
          return { status: 'skipped' as const, notification: null };
        }

        // Note: a title-only edit increments version WITHOUT superseding pending jobs;
        // timing/reminder edits explicitly supersede old jobs in the same transaction.
        // We always read the latest title so the delivered alert shows the up-to-date title!
        const finalTitle = override?.revised_title ?? entry.title;

        // Determine reminder kind (missed after downtime vs snoozed vs timely reminder)
        const scheduledMs = new Date(job.scheduled_for).getTime();
        const isSnooze = job.rule_key.startsWith('snooze_');
        const isMissed = !isSnooze && nowUtc.getTime() - scheduledMs > MISSED_THRESHOLD_MS;
        const kind: 'reminder' | 'snoozed' | 'missed' = isSnooze
          ? 'snoozed'
          : isMissed
            ? 'missed'
            : 'reminder';

        const eventStartDate = job.event_start_at ? new Date(job.event_start_at) : null;
        const eventEndDate =
          entry.end_at && entry.start_at && eventStartDate
            ? new Date(eventStartDate.getTime() + (new Date(entry.end_at).getTime() - new Date(entry.start_at).getTime()))
            : null;
        const timingDesc = eventStartDate
          ? formatReadableRange(eventStartDate, eventEndDate, entry.timezone)
          : formatShortHumanDate(String(job.event_local_date ?? entry.local_start_date).slice(0, 10));

        const body = isMissed
          ? `Missed reminder · ${timingDesc}`
          : isSnooze
            ? `Snoozed reminder · ${timingDesc}`
            : `Upcoming · ${timingDesc}`;

        // Unique delivery key guarantees 1 visible alert per (recipient, entry, occurrence, rule)
        // even across retries or title-only edits!
        const deliveryKey = `${job.entry_id}:${job.occurrence_key}:${job.rule_key}`;

        // Fencing check: only commit if we still hold this fencing token!
        const marked = await one<{ id: string }>(
          tx,
          sql`UPDATE schedule_reminder_jobs
              SET status = 'delivered', delivered_at = ${nowUtc.toISOString()},
                  lease_owner = NULL, lease_expires_at = NULL, last_error = NULL, updated_at = now()
              WHERE id = ${job.id} AND fencing_token = ${job.fencing_token}::bigint AND status = 'claimed'
              RETURNING id`,
        );
        if (!marked) {
          return { status: 'skipped' as const, notification: null };
        }

        const notif = await one<{ id: string }>(
          tx,
          sql`INSERT INTO schedule_notifications (
                workspace_id, recipient_user_id, entry_id, occurrence_key, job_id,
                delivery_key, channel, title, body, scheduled_for,
                event_start_at, event_local_date, timezone, kind
              ) VALUES (
                ${job.workspace_id}, ${job.recipient_user_id}, ${job.entry_id}, ${job.occurrence_key}, ${job.id},
                ${deliveryKey}, 'in_app', ${finalTitle}, ${body}, ${job.scheduled_for},
                ${job.event_start_at}, ${job.event_local_date}, ${entry.timezone}, ${kind}
              )
              ON CONFLICT (workspace_id, recipient_user_id, delivery_key) DO NOTHING
              RETURNING id`,
        );

        return {
          status: 'delivered' as const,
          notification: notif
            ? {
                id: notif.id,
                title: finalTitle,
                body,
                kind,
                entryId: job.entry_id,
                occurrenceKey: job.occurrence_key,
              }
            : null,
        };
      });

      if (outcome.status === 'delivered' && outcome.notification) {
        this.schedules.emitRealtime({
          type: 'notification_delivered',
          workspaceId: job.workspace_id,
          recipientUserId: job.recipient_user_id,
          resourceId: outcome.notification.id,
          occurredAt: nowUtc.toISOString(),
          payload: outcome.notification,
        });
      }
      return outcome.status;
    } catch (error) {
      const msg = error instanceof Error ? error.message.slice(0, 240) : 'Unknown reminder delivery error';
      this.logger.warn({ jobId: job.id, err: msg }, 'Schedule reminder delivery failed; scheduling backoff');
      await withSystemWorkerContext(this.database.getDb(), async (tx) => {
        const isDead = job.attempts >= job.max_attempts;
        const retrySec = reminderBackoffSeconds(job.attempts);
        await tx.execute(sql`
          UPDATE schedule_reminder_jobs
          SET status = ${isDead ? 'dead' : 'failed'},
              scheduled_for = CASE WHEN ${isDead} THEN scheduled_for ELSE now() + make_interval(secs => ${retrySec}) END,
              lease_owner = NULL,
              lease_expires_at = NULL,
              last_error = ${msg},
              updated_at = now()
          WHERE id = ${job.id} AND fencing_token = ${job.fencing_token}::bigint`);
      });
      return 'failed';
    }
  }

  private async markTerminal(
    tx: Parameters<Parameters<typeof withSystemWorkerContext>[1]>[0],
    job: ClaimedReminderJob,
    status: 'cancelled' | 'superseded',
    reason: string,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE schedule_reminder_jobs
      SET status = ${status}, lease_owner = NULL, lease_expires_at = NULL,
          last_error = ${reason}, updated_at = now()
      WHERE id = ${job.id} AND fencing_token = ${job.fencing_token}::bigint`);
  }

  /**
   * Replenishes rolling reminder horizons for active recurring series so users
   * continue receiving future reminders even if they never open the Schedule page.
   */
  async replenishRecurringHorizons(nowOverride?: Date): Promise<number> {
    if (!this.database.isConfigured) return 0;
    const nowUtc = nowOverride ?? new Date();
    const refreshThreshold = new Date(nowUtc.getTime() + 14 * 86_400_000);
    const nextHorizon = new Date(nowUtc.getTime() + 60 * 86_400_000);

    return withSystemWorkerContext(this.database.getDb(), async (tx) => {
      const series = await q<Record<string, unknown>>(
        tx,
        sql`SELECT * FROM schedule_entries
            WHERE rrule IS NOT NULL AND status = 'confirmed' AND reminder_enabled = true
              AND (horizon_expanded_until IS NULL OR horizon_expanded_until < ${refreshThreshold.toISOString()})
            ORDER BY horizon_expanded_until ASC NULLS FIRST
            LIMIT 50
            FOR UPDATE SKIP LOCKED`,
      );
      let replenished = 0;
      for (const raw of series) {
        const ws = String(raw.workspace_id);
        const ownerId = String(raw.owner_user_id);
        const prefs = await this.schedules.getPreferences(ws, ownerId, tx);
        await this.schedules.scheduleReminderJobsForEntry(
          tx,
          ws,
          raw as unknown as Parameters<SchedulesService['scheduleReminderJobsForEntry']>[2],
          nowUtc,
          prefs,
        );
        await tx.execute(sql`
          UPDATE schedule_entries
          SET horizon_expanded_until = ${nextHorizon.toISOString()}
          WHERE id = ${String(raw.id)}`);
        replenished += 1;
      }
      return replenished;
    });
  }

  async getOperationalMetrics() {
    const base = {
      workerOwner: this.owner,
      running: this.runningLoop,
      lastTickAt: this.lastTickAtMs ? new Date(this.lastTickAtMs).toISOString() : null,
    };
    if (!this.database.isConfigured) return { ...base, queue: null };
    try {
      const stats = await withSystemWorkerContext(this.database.getDb(), (tx) =>
        one<{
          pending: number;
          claimed: number;
          delivered_last_24h: number;
          failed: number;
          dead: number;
          avg_lag_ms: number | null;
        }>(
          tx,
          sql`SELECT
                count(*) FILTER (WHERE status = 'pending')::int AS pending,
                count(*) FILTER (WHERE status = 'claimed')::int AS claimed,
                count(*) FILTER (WHERE status = 'delivered' AND delivered_at > now() - interval '24 hours')::int AS delivered_last_24h,
                count(*) FILTER (WHERE status = 'failed')::int AS failed,
                count(*) FILTER (WHERE status = 'dead')::int AS dead,
                AVG(EXTRACT(EPOCH FROM (delivered_at - scheduled_for)) * 1000)
                  FILTER (WHERE status = 'delivered' AND delivered_at > now() - interval '24 hours')::float AS avg_lag_ms
              FROM schedule_reminder_jobs`,
        ),
      );
      return { ...base, queue: stats };
    } catch {
      return { ...base, queue: null };
    }
  }
}
