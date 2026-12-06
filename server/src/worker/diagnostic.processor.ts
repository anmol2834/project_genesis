import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../infrastructure/database/database.service.js';
import {
  jobs,
  realtimeJobFeed,
} from '../infrastructure/database/schema/core.schema.js';
import { JobEventsService } from '../infrastructure/queue/job-events.service.js';
import { DIAGNOSTIC_QUEUE } from '../infrastructure/queue/queue.constants.js';
import { withExtractedTraceContext } from '../infrastructure/telemetry/telemetry.js';

interface DiagnosticJobPayload {
  jobId: string;
  workspaceId: string;
  idempotencyKey: string;
  label: string;
  traceId?: string | null;
  traceCarrier?: Record<string, unknown>;
}

@Processor(DIAGNOSTIC_QUEUE, {
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
})
export class DiagnosticProcessor extends WorkerHost {
  private readonly logger = new Logger(DiagnosticProcessor.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JobEventsService) private readonly jobEvents: JobEventsService,
  ) {
    super();
  }

  async process(job: Job<DiagnosticJobPayload>): Promise<Record<string, unknown>> {
    const data = job.data;

    return withExtractedTraceContext(
      data.traceCarrier,
      'worker.diagnostic.process',
      async () => {
        this.logger.log({
          msg: 'Processing diagnostic worker job',
          jobId: data.jobId,
          workspaceId: data.workspaceId,
          traceId: data.traceId,
          attempt: job.attemptsMade + 1,
        });

        await job.updateProgress(25);
        await this.database.withTenant(data.workspaceId, async (tx) => {
          await tx
            .update(jobs)
            .set({
              status: 'running',
              attempts: job.attemptsMade + 1,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(jobs.workspaceId, data.workspaceId),
                eq(jobs.id, data.jobId),
              ),
            );

          await tx
            .update(realtimeJobFeed)
            .set({
              status: 'running',
              updatedAt: sql`now()`,
            })
            .where(eq(realtimeJobFeed.jobId, data.jobId));
        });

        await this.jobEvents.publish({
          jobId: data.jobId,
          workspaceId: data.workspaceId,
          status: 'running',
          step: 'worker-started',
          traceId: data.traceId ?? undefined,
          timestamp: new Date().toISOString(),
        });

        const resultPayload = {
          processedBy: 'proxipilot-worker',
          label: data.label,
          traceId: data.traceId ?? null,
          completedAt: new Date().toISOString(),
        };

        await job.updateProgress(100);
        await this.database.withTenant(data.workspaceId, async (tx) => {
          await tx
            .update(jobs)
            .set({
              status: 'completed',
              resultJson: resultPayload,
              completedAt: sql`now()`,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(jobs.workspaceId, data.workspaceId),
                eq(jobs.id, data.jobId),
              ),
            );

          await tx
            .update(realtimeJobFeed)
            .set({
              status: 'completed',
              summary: `completed:${data.label}`,
              updatedAt: sql`now()`,
            })
            .where(eq(realtimeJobFeed.jobId, data.jobId));
        });

        await this.jobEvents.publish({
          jobId: data.jobId,
          workspaceId: data.workspaceId,
          status: 'completed',
          step: 'worker-finished',
          traceId: data.traceId ?? undefined,
          result: resultPayload,
          timestamp: new Date().toISOString(),
        });

        return resultPayload;
      },
    );
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<DiagnosticJobPayload> | undefined, error: Error) {
    if (!job) return;
    this.logger.error({
      msg: 'Diagnostic job failed in worker',
      jobId: job.data.jobId,
      workspaceId: job.data.workspaceId,
      traceId: job.data.traceId,
      attemptsMade: job.attemptsMade,
      err: error.message,
    });

    if (this.database.isConfigured) {
      try {
        await this.database.withTenant(job.data.workspaceId, async (tx) => {
          await tx
            .update(jobs)
            .set({
              status: 'failed',
              attempts: job.attemptsMade,
              errorMessage: error.message,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(jobs.workspaceId, job.data.workspaceId),
                eq(jobs.id, job.data.jobId),
              ),
            );
        });
      } catch (dbErr) {
        this.logger.warn({ err: dbErr }, 'Failed recording worker job failure');
      }
    }

    await this.jobEvents.publish({
      jobId: job.data.jobId,
      workspaceId: job.data.workspaceId,
      status: 'failed',
      traceId: job.data.traceId ?? undefined,
      error: error.message,
      timestamp: new Date().toISOString(),
    });
  }
}
