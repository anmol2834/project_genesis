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

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @InjectQueue(DIAGNOSTIC_QUEUE) private readonly diagnosticQueue: Queue,
  ) {}

  onModuleInit(): void {
    this.diagnosticQueue.on('error', (error: Error) => {
      this.logger.warn({ err: error }, 'BullMQ queue client error');
    });
  }

  startPolling(intervalMs = 1000): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.flushPending().catch((error: unknown) => {
        this.logger.warn({ err: error }, 'Outbox relay flush cycle failed');
      });
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async flushPending(limit = 20): Promise<number> {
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
        let publishedCount = 0;

        for (const row of pending) {
          const payload = row.payload_json ?? {};
          const idempotencyKey =
            typeof payload.idempotencyKey === 'string'
              ? payload.idempotencyKey
              : row.id;
          const sanitizedJobId = `${row.workspace_id}__${idempotencyKey}`.replace(
            /:/g,
            '_',
          );

          try {
            await this.diagnosticQueue.add(
              row.topic || DIAGNOSTIC_JOB_NAME,
              payload,
              {
                ...DEFAULT_JOB_OPTIONS,
                jobId: sanitizedJobId,
              },
            );

            await tx.execute(sql`
              UPDATE outbox_events
              SET published_at = now(), attempts = attempts + 1, last_error = NULL
              WHERE id = ${row.id}::uuid
            `);
            publishedCount++;
          } catch (error) {
            const msg =
              error instanceof Error ? error.message : 'Unknown relay error';
            await tx.execute(sql`
              UPDATE outbox_events
              SET attempts = attempts + 1, last_error = ${msg}
              WHERE id = ${row.id}::uuid
            `);
          }
        }

        return publishedCount;
      });
    } finally {
      this.isFlushing = false;
    }
  }
}
