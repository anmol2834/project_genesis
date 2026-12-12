/**
 * Durable job queue for knowledge work, stored in `knowledge_jobs`.
 *
 * A job row is written in the SAME transaction as the state it describes
 * (finalized upload, committed publication), so it is the transactional
 * outbox: nothing is enqueued for work that rolled back, and nothing
 * committed is lost if the process dies. Workers claim with
 * FOR UPDATE SKIP LOCKED and a lease; an expired lease is reclaimable.
 * Failures back off exponentially; after max_attempts a job is 'dead' and
 * stays visible until an operator replays it.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { withSystemWorkerContext } from '../../../infrastructure/database/rls/tenant-context.js';
import { jsonb, one, q, redact, type Tx } from '../knowledge.db.js';

export type KnowledgeJobKind =
  | 'parse_import'
  | 'index_generation'
  | 'reindex_workspace'
  | 'enrich_capabilities'
  | 'process_rfq';

export interface KnowledgeJob {
  id: string;
  workspace_id: string;
  kind: KnowledgeJobKind;
  ref_id: string | null;
  dedupe_key: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  checkpoint: Record<string, unknown>;
  created_at: string;
  /** Time between becoming runnable and being claimed, on the database clock. */
  queue_lag_ms?: number | null;
}

/** Thrown by a handler for failures a retry cannot fix (bad file, missing source). */
export class PermanentJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PermanentJobError';
  }
}

export type JobHandler = (job: KnowledgeJob, ctx: { extendLease: () => Promise<void> }) => Promise<Record<string, unknown> | void>;

const LEASE_SECONDS = 300;

export function backoffMs(attempts: number): number {
  const base = Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
  return base + Math.floor(Math.random() * 1_000);
}

@Injectable()
export class KnowledgeJobsService implements OnApplicationShutdown {
  private readonly logger = new Logger(KnowledgeJobsService.name);
  private readonly owner = `kw-${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly handlers = new Map<KnowledgeJobKind, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running = 0;
  private stopping = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  register(kind: KnowledgeJobKind, handler: JobHandler): void {
    this.handlers.set(kind, handler);
  }

  /**
   * Enqueue inside the caller's transaction. Same dedupe key = same job:
   * a replayed request never creates a second job.
   */
  async enqueue(
    tx: Tx,
    input: { workspaceId: string; kind: KnowledgeJobKind; refId: string | null; dedupeKey: string; payload?: Record<string, unknown>; runAfterMs?: number },
  ): Promise<string> {
    const row = await one<{ id: string }>(
      tx,
      sql`INSERT INTO knowledge_jobs (workspace_id, kind, ref_id, dedupe_key, payload, run_after)
          VALUES (${input.workspaceId}, ${input.kind}, ${input.refId}, ${input.dedupeKey}, ${jsonb(input.payload ?? {})},
                  now() + make_interval(secs => ${(input.runAfterMs ?? 0) / 1000}))
          ON CONFLICT (workspace_id, dedupe_key) DO UPDATE SET dedupe_key = EXCLUDED.dedupe_key
          RETURNING id`,
    );
    return row!.id;
  }

  start(intervalMs = 1_000): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
    this.logger.log(`Knowledge worker started (${this.owner}, concurrency ${this.concurrency})`);
  }

  /**
   * Immediately nudges the in-process worker after a job commits so newly
   * enqueued parse / index jobs start right away instead of waiting up to
   * one full polling interval. No-op when this process does not run a worker.
   */
  wake(): void {
    if (!this.timer || this.stopping) return;
    setImmediate(() => void this.tick());
  }

  stop(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  get concurrency(): number {
    return Math.max(1, this.config.get<number>('knowledge.workerConcurrency', 2));
  }

  /** One polling round: claim up to the free slots and run them. Exposed for tests. */
  async tick(): Promise<number> {
    if (this.stopping) return 0;
    const free = this.concurrency - this.running;
    if (free <= 0 || !this.database.isConfigured) return 0;
    let jobs: KnowledgeJob[];
    try {
      jobs = await this.claim(free);
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Knowledge job claim failed');
      return 0;
    }
    await Promise.all(jobs.map((job) => this.execute(job)));
    return jobs.length;
  }

  /** Runs until no claimable job is left (tests and the CLI drain command). */
  async drain(maxRounds = 200): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxRounds; i += 1) {
      const n = await this.tick();
      total += n;
      if (n === 0) break;
    }
    return total;
  }

  private async claim(limit: number): Promise<KnowledgeJob[]> {
    return withSystemWorkerContext(this.database.getDb(), (tx) =>
      q<KnowledgeJob>(
        tx,
        sql`UPDATE knowledge_jobs j
            SET status = 'running', lease_owner = ${this.owner}, lease_until = now() + make_interval(secs => ${LEASE_SECONDS}),
                attempts = j.attempts + 1, started_at = COALESCE(j.started_at, now())
            WHERE j.id IN (
              SELECT id FROM knowledge_jobs
              WHERE (status = 'queued' AND run_after <= now())
                 OR (status = 'running' AND lease_until < now())
              ORDER BY run_after, created_at
              LIMIT ${limit}
              FOR UPDATE SKIP LOCKED)
            RETURNING j.id, j.workspace_id, j.kind, j.ref_id, j.dedupe_key, j.payload, j.attempts, j.max_attempts, j.checkpoint, j.created_at,
                      (extract(epoch FROM now() - j.run_after) * 1000)::int AS queue_lag_ms`,
      ),
    );
  }

  private async execute(job: KnowledgeJob): Promise<void> {
    this.running += 1;
    const started = Date.now();
    const handler = this.handlers.get(job.kind);
    try {
      if (!handler) throw new PermanentJobError('no_handler', `No handler for ${job.kind}`);
      const metrics = await handler(job, { extendLease: () => this.extendLease(job.id) });
      await this.finish(job, 'succeeded', null, { ...(metrics ?? {}), durationMs: Date.now() - started, queueLagMs: job.queue_lag_ms ?? null });
    } catch (error) {
      const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
      const causeMsg = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
      const rawMsg = error instanceof Error ? error.message : 'unknown error';
      const message = (causeMsg ? `${causeMsg} | ${rawMsg}` : rawMsg).slice(0, 500);
      const permanent = error instanceof PermanentJobError;
      const dead = !permanent && job.attempts >= job.max_attempts;
      this.logger.warn(
        { job: redact(job.id), workspace: redact(job.workspace_id), kind: job.kind, attempt: job.attempts, permanent, dead },
        `Knowledge job failed: ${message}`,
      );
      if (permanent || dead) {
        await this.finish(job, permanent ? 'failed' : 'dead', message, { durationMs: Date.now() - started });
      } else {
        await withSystemWorkerContext(this.database.getDb(), (tx) =>
          tx.execute(sql`UPDATE knowledge_jobs SET status = 'queued', lease_owner = NULL, lease_until = NULL, last_error = ${message},
                           run_after = now() + make_interval(secs => ${backoffMs(job.attempts) / 1000})
                         WHERE id = ${job.id} AND workspace_id = ${job.workspace_id} AND lease_owner = ${this.owner}`),
        ).catch(() => undefined);
      }
    } finally {
      this.running -= 1;
    }
  }

  private async finish(job: KnowledgeJob, status: 'succeeded' | 'failed' | 'dead', error: string | null, metrics: Record<string, unknown>): Promise<void> {
    await withSystemWorkerContext(this.database.getDb(), (tx) =>
      tx.execute(sql`UPDATE knowledge_jobs SET status = ${status}, finished_at = now(), lease_owner = NULL, lease_until = NULL,
                       last_error = ${error}, metrics = ${jsonb(metrics)}
                     WHERE id = ${job.id} AND workspace_id = ${job.workspace_id} AND lease_owner = ${this.owner}`),
    ).catch((e) => this.logger.warn({ job: redact(job.id), err: e instanceof Error ? e.message : 'unknown' }, 'Could not record job result'));
  }

  private async extendLease(jobId: string): Promise<void> {
    await withSystemWorkerContext(this.database.getDb(), (tx) =>
      tx.execute(sql`UPDATE knowledge_jobs SET lease_until = now() + make_interval(secs => ${LEASE_SECONDS})
                     WHERE id = ${jobId} AND lease_owner = ${this.owner}`),
    );
  }

  /** Operator replay: puts a failed/dead job back in the queue with a fresh attempt budget. */
  async replay(tx: Tx, workspaceId: string, jobId: string): Promise<boolean> {
    const row = await one<{ id: string }>(
      tx,
      sql`UPDATE knowledge_jobs SET status = 'queued', attempts = 0, run_after = now(), last_error = NULL, finished_at = NULL
          WHERE id = ${jobId} AND workspace_id = ${workspaceId} AND status IN ('failed','dead','cancelled') RETURNING id`,
    );
    return Boolean(row);
  }
}
