/**
 * Real PostgreSQL 18 end-to-end integration, FORCE RLS, worker concurrency,
 * crash recovery, migration rollback, and latency benchmark suite.
 *
 * Runs when SCHEDULES_TEST_DATABASE_URL (non-superuser proxipilot_app) and
 * SCHEDULES_TEST_OWNER_URL (migration owner) are set. Skips cleanly otherwise
 * so unit test runs without a live database stay fast.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { DatabaseService, TenantTx } from '../../infrastructure/database/database.service.js';
import { SchedulesService } from './services/schedules.service.js';
import { SchedulesWorkerService } from './services/schedules-worker.service.js';
import { ScheduleChatOrchestrator } from './services/schedule-chat-orchestrator.js';
import { planScheduleFromTurn } from './domain/schedule-planner.js';

const OWNER_URL = process.env.SCHEDULES_TEST_OWNER_URL;
const APP_URL = process.env.SCHEDULES_TEST_DATABASE_URL;
const RUN_LIVE_PG = Boolean(OWNER_URL && APP_URL);

function splitSqlStatements(rawSql: string): string[] {
  return rawSql
    .split(/-->\s*statement-breakpoint/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('--') || /CREATE|ALTER|DROP|GRANT|INSERT|UPDATE|DELETE|DO\s+\$\$/i.test(s));
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx] * 100) / 100;
}

describe.skipIf(!RUN_LIVE_PG)('Schedules PostgreSQL 18 Live Integration, FORCE RLS, Worker & Benchmarks', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let dbService: DatabaseService;
  let schedules: SchedulesService;
  let workerA: SchedulesWorkerService;
  let workerB: SchedulesWorkerService;
  let orchestrator: ScheduleChatOrchestrator;

  const wsA = randomUUID();
  const wsB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const userRevoked = randomUUID();

  const migrationUpPath = path.resolve(
    import.meta.dirname,
    '../../infrastructure/database/migrations/0013_schedules_and_reminders.sql',
  );
  const migrationDownPath = path.resolve(
    import.meta.dirname,
    '../../infrastructure/database/migrations/rollback/0013_schedules_and_reminders.down.sql',
  );

  beforeAll(async () => {
    ownerPool = new Pool({ connectionString: OWNER_URL, max: 5 });
    appPool = new Pool({ connectionString: APP_URL, max: 10 });

    // 1) Prerequisite base tables (matching migrations 0000..0012 FKs) + proxipilot_app grants
    await ownerPool.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;

      CREATE TABLE IF NOT EXISTS "users" (
        "id" uuid PRIMARY KEY,
        "email" text NOT NULL UNIQUE,
        "display_name" text
      );
      CREATE TABLE IF NOT EXISTS "workspaces" (
        "id" uuid PRIMARY KEY,
        "slug" text NOT NULL UNIQUE,
        "name" text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS "workspace_memberships" (
        "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "role" text NOT NULL DEFAULT 'member',
        "status" text NOT NULL DEFAULT 'active',
        PRIMARY KEY ("workspace_id", "user_id")
      );
      CREATE TABLE IF NOT EXISTS "conversation_threads" (
        "id" uuid PRIMARY KEY,
        "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS "conversation_turns" (
        "id" uuid PRIMARY KEY,
        "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
        "thread_id" uuid NOT NULL REFERENCES "conversation_threads"("id") ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS "audit_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
        "actor_user_id" uuid,
        "action" text NOT NULL,
        "target_type" text NOT NULL,
        "target_id" text,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "request_id" text,
        "created_at" timestamptz NOT NULL DEFAULT now()
      );
      GRANT USAGE ON SCHEMA public TO proxipilot_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON "users", "workspaces", "workspace_memberships", "conversation_threads", "conversation_turns", "audit_events" TO proxipilot_app;
    `);

    // 2) Apply verbatim 0013 UP -> verify -> DOWN -> verify -> re-apply UP
    const upSql = readFileSync(migrationUpPath, 'utf8');
    const downSql = readFileSync(migrationDownPath, 'utf8');

    for (const stmt of splitSqlStatements(upSql)) {
      await ownerPool.query(stmt);
    }

    // Verify all 8 tables exist with relrowsecurity & relforcerowsecurity = true
    const rlsCheck = await ownerPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname IN (
        'schedule_preferences','schedule_entries','schedule_occurrence_overrides',
        'schedule_participants','schedule_proposals','schedule_reminder_jobs',
        'schedule_notifications','schedule_command_receipts'
      )
      ORDER BY relname
    `);
    expect(rlsCheck.rows).toHaveLength(8);
    for (const r of rlsCheck.rows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
    }

    // Test rollback cleanly
    await ownerPool.query(downSql);
    const afterDown = await ownerPool.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt FROM pg_class
      WHERE relname IN (
        'schedule_preferences','schedule_entries','schedule_occurrence_overrides',
        'schedule_participants','schedule_proposals','schedule_reminder_jobs',
        'schedule_notifications','schedule_command_receipts'
      )
    `);
    expect(Number(afterDown.rows[0].cnt)).toBe(0);

    // Re-apply UP for live runtime tests
    for (const stmt of splitSqlStatements(upSql)) {
      await ownerPool.query(stmt);
    }

    // Seed isolated test tenants & users
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, 'a@test.local', 'User A'), ($2, 'b@test.local', 'User B'), ($3, 'revoked@test.local', 'Revoked User')`,
      [userA, userB, userRevoked],
    );
    await ownerPool.query(
      `INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-a', 'Workspace A'), ($2, 'ws-b', 'Workspace B')`,
      [wsA, wsB],
    );
    await ownerPool.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role, status)
       VALUES ($1, $3, 'owner', 'active'), ($1, $4, 'admin', 'active'), ($1, $5, 'member', 'active'), ($2, $4, 'owner', 'active')`,
      [wsA, wsB, userA, userB, userRevoked],
    );

    // Build real Drizzle DatabaseService wrapper over non-superuser proxipilot_app pool!
    const appDb = drizzle(appPool);
    dbService = {
      isConfigured: true,
      getDb: () => appDb,
      withTenant: async <T>(workspaceId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
        return appDb.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);
          await tx.execute(sql`SELECT set_config('app.system_worker', 'off', true)`);
          return fn(tx as unknown as TenantTx);
        });
      },
      withSystemWorker: async <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
        return appDb.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.system_worker', 'on', true)`);
          return fn(tx as unknown as TenantTx);
        });
      },
    } as unknown as DatabaseService;

    schedules = new SchedulesService(dbService);
    workerA = new SchedulesWorkerService(dbService, schedules);
    workerB = new SchedulesWorkerService(dbService, schedules);
    orchestrator = new ScheduleChatOrchestrator(schedules);
  });

  afterAll(async () => {
    await appPool?.end();
    await ownerPool?.end();
  });

  it('enforces FORCE RLS cross-workspace isolation and private-calendar isolation against admins', async () => {
    // Confirm we are running as non-superuser proxipilot_app without BYPASSRLS
    const roleInfo = await appPool.query<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    expect(roleInfo.rows[0].current_user).toBe('proxipilot_app');
    expect(roleInfo.rows[0].rolsuper).toBe(false);
    expect(roleInfo.rows[0].rolbypassrls).toBe(false);

    // User A creates a PRIVATE event in Workspace A
    const priv = await schedules.createEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own', 'schedules.manage_shared'] },
      {
        title: 'User A Private Call',
        localStartDate: '2026-12-22',
        localStartTime: '11:00',
        durationMinutes: 30,
        timezone: 'Asia/Kolkata',
        privacy: 'private',
      },
    );

    // User B (admin in Workspace A) must NOT see User A's private event
    const adminList = await schedules.listRange(
      wsA,
      { userId: userB, capabilities: ['schedules.read', 'schedules.manage_own', 'schedules.manage_shared'] },
      { from: '2026-12-20', to: '2026-12-25' },
    );
    expect(adminList.items.some((i) => i.entryId === priv.entry.entryId)).toBe(false);

    // User B cannot patch User A's private event
    await expect(
      schedules.patchEntry(
        wsA,
        { userId: userB, capabilities: ['schedules.read', 'schedules.manage_own', 'schedules.manage_shared'] },
        priv.entry.entryId,
        { expectedVersion: 1, title: 'Hijacked' },
      ),
    ).rejects.toThrow();

    // Workspace B (RLS) sees ZERO rows from Workspace A even via raw query under proxipilot_app
    const wsBCount = await dbService.withTenant(wsB, async (tx) => {
      const r = await tx.execute(sql`SELECT count(*)::int AS c FROM schedule_entries`);
      return Number((r.rows as Array<{ c: number }>)[0]?.c ?? 0);
    });
    expect(wsBCount).toBe(0);
  });

  it('executes full E2E trace (chat turn -> DB event -> concurrent workers -> inbox -> snooze -> title edit non-refire -> reschedule -> cancel -> revoked membership -> cascade)', async () => {
    const frozenNow = new Date('2026-12-20T04:30:00.000Z'); // 20 Dec 2026, 10:00 IST
    const turnMessage =
      'Kal 3:30 PM Rishi ke saath 30 min ki meeting schedule karo, 15 min pehle remind karna.';
    const plan = planScheduleFromTurn({
      message: turnMessage,
      attachmentIds: [],
      anchorNowUtc: frozenNow,
      timezone: 'Asia/Kolkata',
    });
    expect(plan.decision).toBe('commit');

    const threadId = randomUUID();
    const turnId = randomUUID();
    await ownerPool.query(`INSERT INTO conversation_threads (id, workspace_id) VALUES ($1, $2)`, [threadId, wsA]);
    await ownerPool.query(`INSERT INTO conversation_turns (id, workspace_id, thread_id) VALUES ($1, $2, $3)`, [
      turnId,
      wsA,
      threadId,
    ]);

    // 1) Chat orchestrator commits inside tenant transaction
    const chatOutcome = await dbService.withTenant(wsA, (tx) =>
      orchestrator.executeActionPlanInTx(
        tx,
        wsA,
        { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
        {
          threadId,
          turnId,
          requestId: `chat-e2e-${turnId}`,
          language: plan.language,
          nowUtc: frozenNow,
          prevFocus: null,
        },
        plan,
      ),
    );
    const receiptBlock = chatOutcome.blocks.find((b) => b.type === 'schedule_receipt');
    expect(receiptBlock).toBeDefined();
    const receipt = receiptBlock as { entryId: string; occurrenceKey: string; version: number };
    expect(chatOutcome.answerText).toContain('3:30');
    expect(chatOutcome.answerText).toContain('3:15');

    // 2) Verify idempotency on replay with same requestId
    const replay = await schedules.createEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      {
        requestId: 'idem-test-001',
        title: 'Idempotent Dispatch Check',
        localStartDate: '2026-12-23',
        localStartTime: '14:00',
        durationMinutes: 30,
        timezone: 'Asia/Kolkata',
      },
    );
    const replay2 = await schedules.createEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      {
        requestId: 'idem-test-001',
        title: 'Idempotent Dispatch Check',
        localStartDate: '2026-12-23',
        localStartTime: '14:00',
        durationMinutes: 30,
        timezone: 'Asia/Kolkata',
      },
    );
    expect(replay.idempotentReplay).toBe(false);
    expect(replay2.idempotentReplay).toBe(true);
    expect(replay2.entry.entryId).toBe(replay.entry.entryId);

    // 3) Advance time to 21 Dec 2026 03:16 PM IST (2026-12-21T09:46:00Z) and race TWO workers concurrently!
    const dueNow = new Date('2026-12-21T09:46:00.000Z');
    const [resA, resB] = await Promise.all([
      workerA.tick(25, dueNow),
      workerB.tick(25, dueNow),
    ]);
    expect(resA.delivered + resB.delivered).toBe(1);

    // Verify exactly ONE inbox notification exists for User A
    const inbox = await schedules.listInbox(wsA, userA);
    const entryNotifs = inbox.notifications.filter((n) => n.entryId === receipt.entryId);
    expect(entryNotifs).toHaveLength(1);
    expect(entryNotifs[0].title).toContain('Rishi');

    // 4) Title-only edit must NOT re-fire a duplicate delivered reminder!
    const patchedTitle = await schedules.patchEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      receipt.entryId,
      { expectedVersion: receipt.version, title: 'Rishi Strategy Meeting (Updated)' },
    );
    const afterTitleBatch = await workerA.tick(25, new Date('2026-12-21T09:47:00.000Z'));
    expect(afterTitleBatch.delivered).toBe(0);

    // 5) Reschedule to 5:00 PM IST -> creates new reminder at 4:45 PM IST (11:15Z)
    const rescheduled = await schedules.patchEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      receipt.entryId,
      { expectedVersion: patchedTitle.entry.version, localStartTime: '17:00' },
    );
    expect(rescheduled.nextReminderAt).toBe('2026-12-21T11:15:00.000Z');

    // 6) Snooze creates a personal snoozed reminder without moving event time
    const snoozed = await schedules.snoozePersonalReminder(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      receipt.entryId,
      { occurrenceKey: receipt.occurrenceKey, snoozeMinutes: 15 },
    );
    expect(snoozed.snoozedUntil).toBeTruthy();

    // 7) Crash recovery: simulate a stuck claimed job whose lease expired 5 minutes ago
    await ownerPool.query(
      `UPDATE schedule_reminder_jobs
       SET status = 'claimed', lease_owner = 'dead-worker-99', lease_expires_at = $1, scheduled_for = $1
       WHERE entry_id = $2 AND status = 'pending'`,
      [new Date('2026-12-21T11:10:00.000Z').toISOString(), receipt.entryId],
    );
    const recovered = await workerA.tick(25, new Date('2026-12-21T11:16:00.000Z'));
    expect(recovered.delivered).toBeGreaterThanOrEqual(1);

    // 8) Cancel suppresses all remaining pending jobs
    const cancelled = await schedules.cancelEntry(
      wsA,
      { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] },
      receipt.entryId,
      { expectedVersion: rescheduled.entry.version, scope: 'series' },
    );
    expect(cancelled.status).toBe('cancelled');
    const pendingAfterCancel = await ownerPool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM schedule_reminder_jobs WHERE entry_id = $1 AND status IN ('pending','claimed')`,
      [receipt.entryId],
    );
    expect(Number(pendingAfterCancel.rows[0].c)).toBe(0);

    // 9) Revoked membership stops reminder delivery safely
    const revEntry = await schedules.createEntry(
      wsA,
      { userId: userRevoked, capabilities: ['schedules.read', 'schedules.manage_own'] },
      {
        title: 'Revoked Member Reminder',
        localStartDate: '2026-12-24',
        localStartTime: '10:00',
        durationMinutes: 15,
        timezone: 'Asia/Kolkata',
        reminderEnabled: true,
        reminderRules: [{ ruleKey: 'primary', channel: 'in_app', offsetMinutes: 15 }],
      },
    );
    await ownerPool.query(`DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`, [
      wsA,
      userRevoked,
    ]);
    const revBatch = await workerA.tick(25, new Date('2026-12-24T04:20:00.000Z'));
    expect(revBatch.skipped).toBeGreaterThanOrEqual(1);
    const revNotifCount = await ownerPool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM schedule_notifications WHERE entry_id = $1`,
      [revEntry.entry.entryId],
    );
    expect(Number(revNotifCount.rows[0].c)).toBe(0);

    // 10) Record complete E2E trace summary
    console.log(
      JSON.stringify({
        e2eTrace: {
          input: turnMessage,
          threadId,
          turnId,
          entryId: receipt.entryId,
          reply: chatOutcome.answerText,
          concurrentWorkersDelivered: resA.delivered + resB.delivered,
          notificationId: entryNotifs[0].id,
          notificationTitle: entryNotifs[0].title,
          rescheduledNextReminderAt: rescheduled.nextReminderAt,
          recoveredExpiredLeaseDelivered: recovered.delivered,
          cancelledPendingJobsRemaining: Number(pendingAfterCancel.rows[0].c),
          revokedMemberNotificationsDelivered: Number(revNotifCount.rows[0].c),
        },
      }),
    );
  });

  it('measures p50/p95 latency on live PostgreSQL 18 against 200-entry workspace workload', async () => {
    const actor = { userId: userA, capabilities: ['schedules.read', 'schedules.manage_own'] };

    // Seed 200 entries across 30 days
    for (let i = 0; i < 200; i += 1) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      const hr = String(8 + (i % 10)).padStart(2, '0');
      await schedules.createEntry(wsA, actor, {
        title: `Workload Entry ${i + 1}`,
        localStartDate: `2027-01-${day}`,
        localStartTime: `${hr}:00`,
        durationMinutes: 30,
        timezone: 'Asia/Kolkata',
        reminderEnabled: i < 30,
        reminderRules: i < 30 ? [{ ruleKey: 'primary', channel: 'in_app', offsetMinutes: 15 }] : [],
        allowConflictOverlap: true,
      });
    }

    // Measure 30 direct schedule create commands
    const createLatencies: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      await schedules.createEntry(wsA, actor, {
        title: `Benchmark Create ${i}`,
        localStartDate: '2027-02-10',
        localStartTime: `${String(9 + (i % 8)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`,
        durationMinutes: 30,
        timezone: 'Asia/Kolkata',
        reminderEnabled: true,
        reminderRules: [{ ruleKey: 'primary', channel: 'in_app', offsetMinutes: 15 }],
        allowConflictOverlap: true,
      });
      createLatencies.push(performance.now() - t0);
    }

    // Measure 30 indexed 30-day calendar range queries
    const rangeLatencies: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      const res = await schedules.listRange(wsA, actor, { from: '2027-01-01', to: '2027-01-31' });
      expect(res.items.length).toBeGreaterThanOrEqual(200);
      rangeLatencies.push(performance.now() - t0);
    }

    // Measure due reminder batch claim -> inbox delivery latency
    const tWorker0 = performance.now();
    const workerRes = await workerA.tick(50, new Date('2027-02-01T00:00:00.000Z'));
    const workerBatchMs = Math.round((performance.now() - tWorker0) * 100) / 100;
    expect(workerRes.delivered).toBeGreaterThanOrEqual(20);

    const metrics = {
      workload: 'PostgreSQL 18 (local isolated instance, FORCE RLS, proxipilot_app, 200+ active entries)',
      createCommandMs: {
        samples: createLatencies.length,
        p50: percentile(createLatencies, 50),
        p95: percentile(createLatencies, 95),
        targetP95: 500,
      },
      calendarRange30dMs: {
        samples: rangeLatencies.length,
        p50: percentile(rangeLatencies, 50),
        p95: percentile(rangeLatencies, 95),
        targetP95: 300,
      },
      workerDeliveryBatchMs: {
        deliveredCount: workerRes.delivered,
        batchTotalMs: workerBatchMs,
        targetDueToInboxMs: 10000,
      },
    };
    console.log(JSON.stringify({ benchmarkMetrics: metrics }));

    expect(metrics.createCommandMs.p95).toBeLessThan(500);
    expect(metrics.calendarRange30dMs.p95).toBeLessThan(300);
    expect(workerBatchMs).toBeLessThan(10000);

    // Final cleanup test: workspace cascade deletes all schedule rows cleanly
    await ownerPool.query(`DELETE FROM workspaces WHERE id = $1`, [wsA]);
    const leftovers = await ownerPool.query<{ c: string }>(
      `SELECT (
        (SELECT count(*) FROM schedule_entries WHERE workspace_id = $1) +
        (SELECT count(*) FROM schedule_reminder_jobs WHERE workspace_id = $1) +
        (SELECT count(*) FROM schedule_notifications WHERE workspace_id = $1)
      )::text AS c`,
      [wsA],
    );
    expect(Number(leftovers.rows[0].c)).toBe(0);
  });
});
