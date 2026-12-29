import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service.js';
import { withSystemWorkerContext } from '../../database/rls/tenant-context.js';
import {
  DEFAULT_JOB_OPTIONS,
  DIAGNOSTIC_JOB_NAME,
  DIAGNOSTIC_QUEUE,
} from '../queue.constants.js';

interface PendingOutboxRow {
  id: string;
  workspace_id: string;
  job_id: string | null;
  topic: string;
  payload_json: Record<string, unknown>;
  attempts: number;
}

@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private pollTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private stopped = false;
  private currentDelayMs = 1_000;
  private readonly minBusyDelayMs = 250;
  private readonly maxIdleDelayMs = 15_000;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @InjectQueue(DIAGNOSTIC_QUEUE) private readonly diagnosticQueue: Queue,
  ) {}

  onModuleInit(): void {
    this.diagnosticQueue.on('error', (error: Error) => {
      this.logger.warn({ err: error }, 'BullMQ queue client error');
    });
  }

  /**
   * Adaptive exponential-backoff polling:
   *  - Snaps to 250ms under active burst traffic for low latency.
   *  - Backs off smoothly (1s -> 2s -> 4s -> 8s -> 15s) when idle or on transient DB pressure,
   *    cutting idle PostgreSQL connection usage by >90% so pooled connections stay free for live users!
   */
  startPolling(baseIntervalMs = 1_000): void {
    if (this.pollTimer) return;
    this.stopped = false;
    this.currentDelayMs = Math.max(250, baseIntervalMs);
    this.scheduleNext(this.currentDelayMs);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.flushPending()
        .then((count) => {
          this.currentDelayMs =
            count > 0
              ? this.minBusyDelayMs
              : Math.min(this.maxIdleDelayMs, Math.round(this.currentDelayMs * 1.8));
        })
        .catch((error: unknown) => {
          // Back off on DB/pool pressure instead of hammering the pool every second
          this.currentDelayMs = Math.min(this.maxIdleDelayMs, Math.max(3_000, this.currentDelayMs * 2));
          this.logger.warn({ err: error, nextDelayMs: this.currentDelayMs }, 'Outbox relay flush cycle failed');
        })
        .finally(() => {
          this.scheduleNext(this.currentDelayMs);
        });
    }, delayMs);
    this.pollTimer.unref?.();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async flushPending(limit = 50): Promise<number> {
    if (!this.database.isConfigured || this.isFlushing) {
      return 0;
    }

    this.isFlushing = true;
    try {
      return await withSystemWorkerContext(this.database.getDb(), async (tx) => {
        const rowsResult = await tx.execute(sql`
          SELECT id, workspace_id, job_id, topic, payload_json, attempts
          FROM outbox_events
          WHERE published_at IS NULL AND attempts < 10
          ORDER BY created_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `);

        const pending = rowsResult.rows as unknown as PendingOutboxRow[];
        if (pending.length === 0) return 0;

        // Publish to Redis/BullMQ in parallel and commit DB updates in 1 bulk query!
        const succeededIds: string[] = [];
        const failedRows: Array<{ id: string; msg: string }> = [];

        const results = await Promise.allSettled(
          pending.map(async (row) => {
            const payload = row.payload_json ?? {};
            const idempotencyKey =
              typeof payload.idempotencyKey === 'string'
                ? payload.idempotencyKey
                : row.id;
            const sanitizedJobId = `${row.workspace_id}__${idempotencyKey}`.replace(/:/g, '_');
            await this.diagnosticQueue.add(row.topic || DIAGNOSTIC_JOB_NAME, payload, {
              ...DEFAULT_JOB_OPTIONS,
              jobId: sanitizedJobId,
            });
            return row.id;
          }),
        );

        for (let i = 0; i < results.length; i += 1) {
          const r = results[i];
          if (r.status === 'fulfilled') {
            succeededIds.push(r.value);
          } else {
            failedRows.push({
              id: pending[i].id,
              msg: r.reason instanceof Error ? r.reason.message : 'Unknown relay error',
            });
          }
        }

        if (succeededIds.length > 0) {
          const idList = sql.join(
            succeededIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          );
          await tx.execute(sql`
            UPDATE outbox_events
            SET published_at = now(), attempts = attempts + 1, last_error = NULL
            WHERE id IN (${idList})
          `);
        }

        for (const f of failedRows) {
          await tx.execute(sql`
            UPDATE outbox_events
            SET attempts = attempts + 1, last_error = ${f.msg}
            WHERE id = ${f.id}::uuid
          `);
        }

        return succeededIds.length;
      });
    } finally {
      this.isFlushing = false;
    }
  }
}
