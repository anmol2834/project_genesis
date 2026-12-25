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

export type JobHandler = (job: KnowledgeJob, ctx: { extendLease: () => Promise<boolean> }) => Promise<Record<string, unknown> | void>;

const LEASE_SECONDS = 300;
const HEARTBEAT_MS = 60_000;

export function backoffMs(attempts: number): number {
  const base = Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
  return base + Math.floor(Math.random() * 1_000);
}

@Injectable()
export class KnowledgeJobsService implements OnApplicationShutdown {
  private readonly logger = new Logger(KnowledgeJobsService.name);
  private readonly owner = `kw-${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly handlers = new Map<KnowledgeJobKind, JobHandler>();
  private readonly startHooks: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;
  private baseIntervalMs = 1_000;
  private currentPollMs = 1_000;
  private readonly maxIdlePollMs = 15_000;
  private running = 0;
  private claiming = false;
  private stopping = false;
  private lastTickAtMs: number | null = null;
  private activeWorkersInProcess = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  onStart(cb: () => void): void {
    this.startHooks.push(cb);
    if (this.activeWorkersInProcess && !this.stopping) cb();
  }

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
    if (this.activeWorkersInProcess && !this.stopping) return;
    this.stopping = false;
    this.activeWorkersInProcess = true;
    this.baseIntervalMs = Math.max(250, intervalMs);
    this.currentPollMs = this.baseIntervalMs;
    this.lastTickAtMs = Date.now();
    this.scheduleNextPoll(this.baseIntervalMs);
    this.logger.log(`Knowledge worker started (${this.owner}, concurrency ${this.concurrency}, adaptive poll ${this.baseIntervalMs}..${this.maxIdlePollMs}ms)`);
    for (const cb of this.startHooks) {
      try {
        cb();
      } catch (err) {
        this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Knowledge worker start hook failed');
      }
    }
  }

  private scheduleNextPoll(delayMs: number): void {
    if (this.stopping || !this.activeWorkersInProcess) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick()
        .then((claimed) => {
          if (claimed > 0) {
            this.currentPollMs = this.baseIntervalMs;
          } else {
            this.currentPollMs = Math.min(this.maxIdlePollMs, Math.round(this.currentPollMs * 1.8));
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

  /**
   * Immediately nudges the in-process worker after a job commits so newly
   * enqueued parse / index jobs start right away instead of waiting up to
   * one full polling interval. No-op when this process does not run a worker.
   */
  wake(): void {
    if (!this.activeWorkersInProcess || this.stopping) return;
    this.currentPollMs = this.baseIntervalMs;
    setImmediate(() => void this.tick());
  }

  stop(): void {
    this.stopping = true;
    this.activeWorkersInProcess = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  get concurrency(): number {
    return Math.max(1, this.config.get<number>('knowledge.workerConcurrency', 2));
  }

  /** One polling round: claim up to the free slots and run them. Exposed for tests. */
  async tick(kind?: KnowledgeJobKind): Promise<number> {
    if (this.stopping || this.claiming) return 0;
    this.lastTickAtMs = Date.now();
    const free = this.concurrency - this.running;
    if (free <= 0 || !this.database.isConfigured) return 0;
    let jobs: KnowledgeJob[];
    this.claiming = true;
    let runPromises: Promise<void>[];
    try {
      jobs = await this.claim(free, kind);
      runPromises = jobs.map((job) => this.execute(job));
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Knowledge job claim failed');
      return 0;
    } finally {
      this.claiming = false;
    }
    await Promise.all(runPromises);
    return jobs.length;
  }

  /** Runs until no claimable job is left (tests and the CLI drain command). */
  async drain(maxRounds = 200, kind?: KnowledgeJobKind): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxRounds; i += 1) {
      const n = await this.tick(kind);
      total += n;
      if (n === 0) break;
    }
    return total;
  }

  /** Aggregate safe operational telemetry (no tenant IDs, prompts, or secrets). */
  async getOperationalMetrics() {
    const base = {
      workerInApi: this.config.get<boolean>('knowledge.workerInApi', false),
      inProcessWorkerRunning: this.activeWorkersInProcess,
      lastTickAt: this.lastTickAtMs ? new Date(this.lastTickAtMs).toISOString() : null,
      inFlightInProcess: this.running,
    };
    if (!this.database.isConfigured || typeof this.database.getDb !== 'function') {
      return { ...base, databaseReachable: false, queue: null, indexLag: null };
    }
    try {
      const db = this.database.getDb();
      if (!db || typeof db.transaction !== 'function') {
        return { ...base, databaseReachable: false, queue: null, indexLag: null };
      }
      const stats = await withSystemWorkerContext(db, async (tx) => {
        const [agg] = await q<{
          queued_count: number;
          running_count: number;
          failed_count: number;
          dead_count: number;
          oldest_queued_age_sec: number | null;
          succeeded_last_5m: number;
          recent_worker_lease_at: string | null;
        }>(
          tx,
          sql`SELECT
                count(*) FILTER (WHERE status = 'queued')::int AS queued_count,
                count(*) FILTER (WHERE status = 'running')::int AS running_count,
                count(*) FILTER (WHERE status = 'failed')::int AS failed_count,
                count(*) FILTER (WHERE status = 'dead')::int AS dead_count,
                MAX(EXTRACT(EPOCH FROM now() - run_after)) FILTER (WHERE status = 'queued')::int AS oldest_queued_age_sec,
                count(*) FILTER (WHERE status = 'succeeded' AND finished_at > now() - interval '5 minutes')::int AS succeeded_last_5m,
                MAX(COALESCE(started_at, finished_at))::text AS recent_worker_lease_at
              FROM knowledge_jobs`,
        );
        const [lag] = await q<{ building_generations: number; failed_generations: number; active_sources_unindexed: number }>(
          tx,
          sql`SELECT
                (SELECT count(*)::int FROM knowledge_index_generations WHERE status IN ('building','ready')) AS building_generations,
                (SELECT count(*)::int FROM knowledge_index_generations WHERE status = 'failed') AS failed_generations,
                (SELECT count(*)::int FROM knowledge_sources WHERE deleted_at IS NULL AND active_version_id IS NOT NULL AND active_generation = 0) AS active_sources_unindexed`,
        );
        return { agg, lag };
      });
      return {
        ...base,
        databaseReachable: true,
        queue: {
          queued: stats.agg?.queued_count ?? 0,
          running: stats.agg?.running_count ?? 0,
          failed: stats.agg?.failed_count ?? 0,
          dead: stats.agg?.dead_count ?? 0,
          oldestQueuedAgeSec: stats.agg?.oldest_queued_age_sec ?? 0,
          succeededLast5m: stats.agg?.succeeded_last_5m ?? 0,
          lastActivityAt: stats.agg?.recent_worker_lease_at ?? base.lastTickAt,
        },
        indexLag: {
          buildingGenerations: stats.lag?.building_generations ?? 0,
          failedGenerations: stats.lag?.failed_generations ?? 0,
          activeSourcesUnindexed: stats.lag?.active_sources_unindexed ?? 0,
        },
      };
    } catch {
      return { ...base, databaseReachable: false, queue: null, indexLag: null };
    }
  }

  private async claim(limit: number, kind?: KnowledgeJobKind): Promise<KnowledgeJob[]> {
    // Lock directly on knowledge_jobs (never wrap FOR UPDATE SKIP LOCKED around
    // a WindowAgg CTE — Postgres silently drops LockRows on subquery window plans,
    // allowing concurrent claimers to pick and execute the same job twice).
    return withSystemWorkerContext(this.database.getDb(), (tx) =>
      q<KnowledgeJob>(
        tx,
        sql`WITH pick AS (
              SELECT id
              FROM knowledge_jobs
              WHERE ((status = 'queued' AND run_after <= now())
                 OR (status = 'running' AND lease_until < now()))
                ${kind ? sql`AND kind = ${kind}` : sql``}
              ORDER BY run_after ASC, created_at ASC
              LIMIT ${limit}
              FOR UPDATE SKIP LOCKED
            )
            UPDATE knowledge_jobs j
            SET status = 'running', lease_owner = ${this.owner}, lease_until = now() + make_interval(secs => ${LEASE_SECONDS}),
                attempts = j.attempts + 1, started_at = COALESCE(j.started_at, now())
            FROM pick
            WHERE j.id = pick.id
              AND ((j.status = 'queued' AND j.run_after <= now())
                OR (j.status = 'running' AND j.lease_until < now()))
            RETURNING j.id, j.workspace_id, j.kind, j.ref_id, j.dedupe_key, j.payload, j.attempts, j.max_attempts, j.checkpoint, j.created_at,
                      (extract(epoch FROM now() - j.run_after) * 1000)::int AS queue_lag_ms`,
      ),
    );
  }

  private async execute(job: KnowledgeJob): Promise<void> {
    this.running += 1;
    const started = Date.now();
    const handler = this.handlers.get(job.kind);
    let leaseLost = false;
    const heartbeat = setInterval(() => {
      void this.extendLease(job.id)
        .then((ok) => {
          if (!ok) {
            leaseLost = true;
            this.logger.warn({ job: redact(job.id), workspace: redact(job.workspace_id), kind: job.kind }, 'Knowledge job lease lost during execution');
          }
        })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
    try {
      if (!handler) throw new PermanentJobError('no_handler', `No handler for ${job.kind}`);
      const metrics = await handler(job, { extendLease: () => this.extendLease(job.id) });
      if (leaseLost) {
        this.logger.warn({ job: redact(job.id), workspace: redact(job.workspace_id), kind: job.kind }, 'Skipping job finish because lease was lost');
        return;
      }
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
      clearInterval(heartbeat);
      this.running -= 1;
    }
  }

  private async finish(job: KnowledgeJob, status: 'succeeded' | 'failed' | 'dead', error: string | null, metrics: Record<string, unknown>): Promise<boolean> {
    try {
      const updated = await withSystemWorkerContext(this.database.getDb(), (tx) =>
        one<{ id: string }>(
          tx,
          sql`UPDATE knowledge_jobs SET status = ${status}, finished_at = now(), lease_owner = NULL, lease_until = NULL,
                last_error = ${error}, metrics = ${jsonb(metrics)}
              WHERE id = ${job.id} AND workspace_id = ${job.workspace_id} AND lease_owner = ${this.owner}
              RETURNING id`,
        ),
      );
      if (!updated) {
        this.logger.warn({ job: redact(job.id), status }, 'Job finish fenced out because lease owner changed');
        return false;
      }
      return true;
    } catch (e) {
      this.logger.warn({ job: redact(job.id), err: e instanceof Error ? e.message : 'unknown' }, 'Could not record job result');
      return false;
    }
  }

  private async extendLease(jobId: string): Promise<boolean> {
    const row = await withSystemWorkerContext(this.database.getDb(), (tx) =>
      one<{ id: string }>(
        tx,
        sql`UPDATE knowledge_jobs SET lease_until = now() + make_interval(secs => ${LEASE_SECONDS})
            WHERE id = ${jobId} AND lease_owner = ${this.owner}
            RETURNING id`,
      ),
    );
    return Boolean(row);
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
