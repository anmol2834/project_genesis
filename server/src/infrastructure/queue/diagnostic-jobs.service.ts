import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import {
  jobs,
  outboxEvents,
  realtimeJobFeed,
} from '../database/schema/core.schema.js';
import { injectTraceCarrier } from '../telemetry/telemetry.js';
import { JobEventsService } from './job-events.service.js';
import { OutboxRelayService } from './outbox/outbox-relay.service.js';
import { DIAGNOSTIC_JOB_NAME, DIAGNOSTIC_QUEUE } from './queue.constants.js';

export interface EnqueueDiagnosticJobInput {
  workspaceId: string;
  idempotencyKey: string;
  label: string;
  traceId?: string;
}

export interface DiagnosticJobSummary {
  id: string;
  workspaceId: string;
  idempotencyKey: string;
  status: string;
  replayed: boolean;
  attempts: number;
  traceId: string | null;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
}

@Injectable()
export class DiagnosticJobsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(OutboxRelayService)
    private readonly outboxRelay: OutboxRelayService,
    @Inject(JobEventsService) private readonly jobEvents: JobEventsService,
  ) {}

  async enqueueDiagnosticJob(
    input: EnqueueDiagnosticJobInput,
  ): Promise<DiagnosticJobSummary> {
    const traceCarrier = injectTraceCarrier();

    const created = await this.database.withTenant(
      input.workspaceId,
      async (tx) => {
        const [inserted] = await tx
          .insert(jobs)
          .values({
            workspaceId: input.workspaceId,
            idempotencyKey: input.idempotencyKey,
            queueName: DIAGNOSTIC_QUEUE,
            jobName: DIAGNOSTIC_JOB_NAME,
            status: 'queued',
            payloadJson: {
              workspaceId: input.workspaceId,
              idempotencyKey: input.idempotencyKey,
              label: input.label,
              traceId: input.traceId ?? null,
              traceCarrier,
            },
            traceId: input.traceId ?? null,
          })
          .onConflictDoNothing({
            target: [jobs.workspaceId, jobs.idempotencyKey],
          })
          .returning();

        if (!inserted) {
          const [existing] = await tx
            .select()
            .from(jobs)
            .where(
              and(
                eq(jobs.workspaceId, input.workspaceId),
                eq(jobs.idempotencyKey, input.idempotencyKey),
              ),
            )
            .limit(1);

          return {
            job: existing,
            replayed: true,
          };
        }

        await tx.insert(outboxEvents).values({
          workspaceId: input.workspaceId,
          jobId: inserted.id,
          topic: DIAGNOSTIC_JOB_NAME,
          payloadJson: {
            jobId: inserted.id,
            workspaceId: input.workspaceId,
            idempotencyKey: input.idempotencyKey,
            label: input.label,
            traceId: input.traceId ?? null,
            traceCarrier,
          },
        });

        await tx
          .insert(realtimeJobFeed)
          .values({
            workspaceId: input.workspaceId,
            jobId: inserted.id,
            status: 'queued',
            summary: input.label,
          })
          .onConflictDoNothing({ target: realtimeJobFeed.jobId });

        return {
          job: inserted,
          replayed: false,
        };
      },
    );

    if (!created.replayed) {
      await this.outboxRelay.flushPending();
      await this.jobEvents.publish({
        jobId: created.job.id,
        workspaceId: input.workspaceId,
        status: 'queued',
        step: 'enqueued-via-outbox',
        traceId: input.traceId,
        timestamp: new Date().toISOString(),
      });
    }

    return {
      id: created.job.id,
      workspaceId: created.job.workspaceId,
      idempotencyKey: created.job.idempotencyKey,
      status: created.job.status,
      replayed: created.replayed,
      attempts: created.job.attempts,
      traceId: created.job.traceId,
      result: created.job.resultJson,
      errorMessage: created.job.errorMessage,
    };
  }

  async getJobStatus(
    workspaceId: string,
    jobId: string,
  ): Promise<DiagnosticJobSummary> {
    const row = await this.database.withTenant(workspaceId, async (tx) => {
      const [found] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)))
        .limit(1);
      return found;
    });

    if (!row) {
      throw new NotFoundException('Diagnostic job not found');
    }

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      idempotencyKey: row.idempotencyKey,
      status: row.status,
      replayed: false,
      attempts: row.attempts,
      traceId: row.traceId,
      result: row.resultJson,
      errorMessage: row.errorMessage,
    };
  }
}
