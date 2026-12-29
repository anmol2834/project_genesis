import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  type AppDatabase,
  type RequestDbContext,
  withDbContext,
  withWorkspaceContext,
} from './rls/tenant-context.js';
import * as coreSchema from './schema/core.schema.js';
import { installDnsFallback } from '../network/dns-fallback.js';

export interface SchemaStatus {
  /** Migration tags shipped with this build that the database has not applied. */
  pending: string[];
  appliedCount: number;
  expectedCount: number;
}

/** The journal ships next to the compiled service (nest-cli assets) or in src during tests. */
function readMigrationJournal(): { tag: string; when: number }[] {
  const candidates = [
    resolve(import.meta.dirname, 'migrations', 'meta', '_journal.json'),
    resolve(import.meta.dirname, '..', '..', '..', 'src', 'infrastructure', 'database', 'migrations', 'meta', '_journal.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) return [];
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { entries?: { tag: string; when: number }[] };
  return journal.entries ?? [];
}

@Injectable()
export class DatabaseService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private pool: Pool | null = null;
  private dbInstance: AppDatabase | null = null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  get isConfigured(): boolean {
    const url = this.configService.get<string>('database.url');
    return typeof url === 'string' && url.trim().length > 0;
  }

  getPool(): Pool {
    if (this.pool) {
      return this.pool;
    }

    const connectionString = this.configService.get<string>('database.url');
    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }

    installDnsFallback();
    const isSupabaseSessionPooler = /pooler\.supabase\.com:5432\b/i.test(connectionString);
    const configuredPoolMax = this.configService.get<number>('database.poolMax', 16);
    // Supabase Session Pooler hard-caps total clients at 15; keep app pool safely under ceiling so bursts queue cleanly in-process.
    const poolMax = isSupabaseSessionPooler ? Math.min(configuredPoolMax, 10) : configuredPoolMax;
    const poolMin = Math.min(this.configService.get<number>('database.poolMin', isSupabaseSessionPooler ? 1 : 2), poolMax);
    const configuredIdleMs = this.configService.get<number>('database.poolIdleTimeoutMs', 60_000);
    this.pool = new Pool({
      connectionString,
      max: poolMax,
      min: poolMin,
      // Recycle idle connections before serverless Postgres proxies silently drop them.
      idleTimeoutMillis: Math.min(configuredIdleMs, isSupabaseSessionPooler ? 15_000 : 60_000),
      maxLifetimeSeconds: 15 * 60,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      // Allow enough budget for serverless cold wake-up and parallel TLS handshakes on refresh.
      connectionTimeoutMillis: 20_000,
      // Hard ceiling on runaway SQL queries & lock waits so 1 slow query can NEVER starve 10k concurrent users.
      statement_timeout: 20_000,
      lock_timeout: 6_000,
      query_timeout: 25_000,
    });

    this.pool.on('error', (error) => {
      this.logger.error({ err: error }, 'PostgreSQL pool error');
    });
    // The pool listener covers idle connections only. A connection that is
    // checked out (inside a transaction) and dropped by the network (e.g. a
    // serverless Postgres reset) emits 'error' on the client itself; without a
    // listener Node exits the whole process. The failed query still rejects,
    // and the broken connection is discarded when it is released.
    this.pool.on('connect', (client) => {
      client.on('error', (error) => {
        this.logger.warn({ err: { message: error.message, code: (error as { code?: string }).code } }, 'PostgreSQL connection dropped');
      });
    });

    return this.pool;
  }

  getDb(): AppDatabase {
    if (this.dbInstance) {
      return this.dbInstance;
    }

    this.dbInstance = drizzle(this.getPool(), { schema: coreSchema });
    return this.dbInstance;
  }

  getPoolMetrics(): { total: number; idle: number; waiting: number; max: number } {
    if (!this.pool) {
      return { total: 0, idle: 0, waiting: 0, max: 0 };
    }
    return {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
      max: this.pool.options.max ?? 0,
    };
  }

  /**
   * Detects transient PostgreSQL / PgBouncer / Supabase pooler connection-layer errors
   * AND safe-to-retry concurrency errors (40001 serialization failure, 40P01 deadlock, 55P03 lock timeout).
   */
  private isTransientConnectionError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { code?: string; message?: string; cause?: unknown };
    const code = e.code ?? (e.cause && typeof e.cause === 'object' ? (e.cause as { code?: string }).code : undefined);
    const msg = `${e.message ?? ''} ${e.cause && typeof e.cause === 'object' ? String((e.cause as { message?: string }).message ?? '') : ''}`;
    if (
      code === '53300' ||
      code === '53400' ||
      code === '08003' ||
      code === '08006' ||
      code === '08001' ||
      code === '57P01' ||
      code === '57P03' ||
      code === '40001' ||
      code === '40P01' ||
      code === '55P03'
    ) {
      return true;
    }
    return /(?:EMAXCONNSESSION|max\s+clients\s+reached|too\s+many\s+clients|remaining\s+connection\s+slots|connection\s+terminated\s+unexpectedly|client\s+has\s+encountered\s+a\s+connection\s+error|ECONNRESET|ETIMEDOUT|timeout\s+exceeded\s+when\s+trying\s+to\s+connect|deadlock\s+detected|could\s+not\s+serialize\s+access)/i.test(
      msg,
    );
  }

  private async withTransientRetry<T>(op: () => Promise<T>): Promise<T> {
    const maxAttempts = 4;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await op();
      } catch (err) {
        lastErr = err;
        if (attempt >= maxAttempts || !this.isTransientConnectionError(err)) {
          throw err;
        }
        // Full-jitter exponential backoff avoids synchronized pool-reconnect storms under burst traffic
        const base = Math.min(2_000, 120 * 2 ** (attempt - 1));
        const delayMs = Math.floor(Math.random() * base) + 40;
        this.logger.warn(
          { attempt, maxAttempts, delayMs, pool: this.getPoolMetrics(), err: err instanceof Error ? err.message : 'unknown' },
          'Transient PostgreSQL connection/concurrency error; retrying transaction',
        );
        await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
      }
    }
    throw lastErr;
  }

  /**
   * Runs `fn` in one transaction on one pooled connection with the workspace
   * (and optionally the acting user) bound for RLS.
   */
  async withTenant<T>(
    workspaceId: string,
    fn: (tx: AppDatabase) => Promise<T>,
    options: { userId?: string } = {},
  ): Promise<T> {
    return this.withTransientRetry(() => withWorkspaceContext(this.getDb(), workspaceId, fn, options));
  }

  async withUserContext<T>(
    userId: string,
    fn: (tx: AppDatabase) => Promise<T>,
  ): Promise<T> {
    return this.withTransientRetry(() => withDbContext(this.getDb(), { userId }, fn));
  }

  async withContext<T>(
    context: RequestDbContext,
    fn: (tx: AppDatabase) => Promise<T>,
  ): Promise<T> {
    return this.withTransientRetry(() => withDbContext(this.getDb(), context, fn));
  }

  async ping(timeoutMs = 1500): Promise<void> {
    const pool = this.getPool();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`PostgreSQL ping timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Compares the migrations shipped with this build with the ones the
   * database has applied (Drizzle records each journal entry's timestamp).
   */
  async schemaStatus(): Promise<SchemaStatus> {
    const journal = readMigrationJournal();
    let applied: number[] = [];
    try {
      const result = await this.getPool().query<{ created_at: string }>(
        'SELECT created_at FROM drizzle.__drizzle_migrations',
      );
      applied = result.rows.map((row) => Number(row.created_at));
    } catch (error) {
      // 42P01/3F000: the migrations table or schema does not exist yet, so nothing is applied.
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
    }
    const latest = applied.length ? Math.max(...applied) : 0;
    return {
      pending: journal.filter((entry) => entry.when > latest).map((entry) => entry.tag),
      appliedCount: applied.length,
      expectedCount: journal.length,
    };
  }

  /**
   * Fails fast in production when the schema is behind the code, instead of
   * surfacing as opaque 5xx errors on the first request that touches a new
   * table. In other environments it logs one clear instruction.
   */
  /** Opens the warm connections up front so the first requests don't pay the handshake. */
  private async warmPool(): Promise<void> {
    const pool = this.getPool();
    const count = Math.min(this.configService.get<number>('database.poolMin', 2), pool.options.max ?? 10);
    if (count < 1) return;
    const clients = await Promise.allSettled(Array.from({ length: count }, () => pool.connect()));
    for (const client of clients) {
      if (client.status === 'fulfilled') client.value.release();
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.isConfigured) return;
    await this.warmPool().catch(() => undefined);
    const production = this.configService.get<string>('app.nodeEnv') === 'production' || process.env.NODE_ENV === 'production';
    let status: SchemaStatus;
    try {
      status = await this.schemaStatus();
    } catch (error) {
      this.logger.warn(
        { code: (error as { code?: string }).code, err: error instanceof Error ? error.name : 'unknown' },
        'Could not read the database migration status at startup',
      );
      return;
    }
    if (status.pending.length > 0) {
      const message = `Database schema is behind this build: ${status.pending.length} pending migration(s) (${status.pending.join(', ')}). Run "npm run build && npm run db:migrate" against MIGRATION_DATABASE_URL.`;
      if (production) throw new Error(message);
      this.logger.error({ pending: status.pending }, message);
    }
    let unsafeRoleName: string | null = null;
    try {
      const role = await this.getPool().query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
        'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
      );
      const current = role.rows[0];
      if (current && (current.rolsuper || current.rolbypassrls)) {
        unsafeRoleName = current.rolname;
      }
    } catch {
      /* role inspection query failure is advisory when pg_roles is restricted */
    }
    if (unsafeRoleName) {
      const message =
        'DATABASE_URL connects as a superuser or BYPASSRLS role, so row-level security is NOT enforced. Use a dedicated least-privilege role (e.g. proxipilot_app) for the runtime connection.';
      // Fail closed in production so tenant-serving traffic can never bypass RLS; warn in local dev.
      if (production) {
        this.logger.error({ role: unsafeRoleName }, message);
        throw new Error(message);
      }
      this.logger.warn({ role: unsafeRoleName }, message);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.dbInstance = null;
    }
  }
}
