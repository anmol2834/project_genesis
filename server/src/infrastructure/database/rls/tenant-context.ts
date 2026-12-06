import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as coreSchema from '../schema/core.schema.js';

export type AppDatabase = NodePgDatabase<typeof coreSchema>;

/**
 * Transaction-local request context read by the RLS policies. Every value is
 * set with `set_config(..., true)`, so it vanishes at COMMIT/ROLLBACK and can
 * never leak to the next borrower of a pooled connection.
 */
export interface RequestDbContext {
  userId?: string;
  workspaceId?: string;
  oidcIssuer?: string;
  oidcSubject?: string;
  invitationTokenHash?: string;
  verifiedEmail?: string;
}

const CONTEXT_SETTINGS: Record<keyof RequestDbContext, string> = {
  userId: 'app.user_id',
  workspaceId: 'app.workspace_id',
  oidcIssuer: 'app.oidc_issuer',
  oidcSubject: 'app.oidc_subject',
  invitationTokenHash: 'app.invitation_token_hash',
  verifiedEmail: 'app.verified_email',
};

/** Sets (or replaces) context values on the current transaction. */
export async function applyDbContext(
  tx: AppDatabase,
  context: RequestDbContext,
): Promise<void> {
  const assignments: SQL[] = [];
  for (const [key, setting] of Object.entries(CONTEXT_SETTINGS) as Array<
    [keyof RequestDbContext, string]
  >) {
    const value = context[key];
    if (value !== undefined) {
      assignments.push(sql`set_config(${setting}, ${value}, true)`);
    }
  }
  if (assignments.length > 0) {
    await tx.execute(sql`SELECT ${sql.join(assignments, sql`, `)}`);
  }
}

export async function withDbContext<T>(
  db: AppDatabase,
  context: RequestDbContext,
  fn: (tx: AppDatabase) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const scoped = tx as unknown as AppDatabase;
    await applyDbContext(scoped, context);
    return fn(scoped);
  });
}

export async function withWorkspaceContext<T>(
  db: AppDatabase,
  workspaceId: string,
  fn: (tx: AppDatabase) => Promise<T>,
  options: { userId?: string } = {},
): Promise<T> {
  return withDbContext(db, { workspaceId, userId: options.userId }, fn);
}

export async function withSystemWorkerContext<T>(
  db: AppDatabase,
  fn: (tx: AppDatabase) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.system_worker', 'true', true)`);
    return fn(tx as unknown as AppDatabase);
  });
}

/** Postgres error helpers (node-postgres surfaces `code` and `constraint`). */
export function pgErrorOf(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code)) {
      return {
        code: candidate.code,
        constraint:
          typeof candidate.constraint === 'string' ? candidate.constraint : undefined,
      };
    }
    current = candidate.cause;
  }
  return {};
}
