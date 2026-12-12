/**
 * Small SQL helpers for the knowledge module. Every query in this module
 * filters by workspace_id explicitly (the runtime role may bypass RLS), and
 * runs inside DatabaseService.withTenant so RLS still applies as a second
 * layer wherever the least-privilege role is used.
 *
 * Arrays and bulk rows are always passed as ONE jsonb parameter: drizzle's
 * `sql` template would otherwise expand a JS array into a parameter list.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { AppDatabase } from '../../infrastructure/database/rls/tenant-context.js';

export type Tx = AppDatabase;

export async function q<T>(tx: Tx, query: SQL): Promise<T[]> {
  const result = (await tx.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

export async function one<T>(tx: Tx, query: SQL): Promise<T | null> {
  const rows = await q<T>(tx, query);
  return rows[0] ?? null;
}

export const jsonb = (value: unknown): SQL => sql`${JSON.stringify(value ?? null)}::jsonb`;

export const textArray = (values: readonly string[]): SQL =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))::text[]`;

export const uuidArray = (values: readonly string[]): SQL =>
  sql`ARRAY(SELECT (jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))::uuid)`;

/** Splits a list into slices so a single statement never carries an unbounded payload. */
export function slices<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Redacted id for logs: enough to correlate, never a full identifier. */
export const redact = (id: string | null | undefined): string => (id ? `${id.slice(0, 8)}…` : '-');

export async function audit(
  tx: Tx,
  input: { workspaceId: string; userId: string | null; action: string; targetType: string; targetId: string; metadata?: Record<string, unknown>; requestId?: string },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata, request_id)
    VALUES (${input.workspaceId}, ${input.userId}, ${input.action}, ${input.targetType}, ${input.targetId}, ${jsonb(input.metadata ?? {})}, ${input.requestId ?? null})`);
}

/** Per-phase durations for job metrics and logs (release metrics, slow-import diagnosis). */
export function phaseTimer() {
  const started = Date.now();
  let last = started;
  const phases: Record<string, number> = {};
  return {
    mark(name: string) {
      const now = Date.now();
      phases[name] = (phases[name] ?? 0) + (now - last);
      last = now;
    },
    result(): Record<string, number> {
      return { ...phases, totalMs: Date.now() - started };
    },
  };
}
