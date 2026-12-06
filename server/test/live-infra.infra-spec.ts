import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp, createFastifyAdapter } from '../src/app.setup.js';
import { AiService } from '../src/infrastructure/ai/ai.service.js';
import { DatabaseService } from '../src/infrastructure/database/database.service.js';
import { withWorkspaceContext } from '../src/infrastructure/database/rls/tenant-context.js';
import {
  jobs,
  memberships,
  users,
  outboxEvents,
  workspaceRecords,
  workspaces,
} from '../src/infrastructure/database/schema/core.schema.js';
import { DiagnosticJobsService } from '../src/infrastructure/queue/diagnostic-jobs.service.js';
import { RetrievalService } from '../src/infrastructure/retrieval/retrieval.service.js';
import { StorageService } from '../src/infrastructure/storage/storage.service.js';
import { SessionService } from '../src/modules/identity/services/session.service.js';
import { WorkerModule } from '../src/worker/worker.module.js';

const envPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

describe('Live Infrastructure Integration Smoke (Docker Postgres + Redis + MinIO / Neon)', () => {
  let migratorPool: Pool;
  let appPool: Pool;
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();

  beforeAll(async () => {
    const migrationUrl = process.env.MIGRATION_DATABASE_URL;
    const appUrl = process.env.DATABASE_URL;
    if (!migrationUrl || !appUrl) {
      throw new Error('MIGRATION_DATABASE_URL and DATABASE_URL must be set');
    }

    migratorPool = new Pool({ connectionString: migrationUrl, max: 2 });
    appPool = new Pool({ connectionString: appUrl, max: 4 });

    const migrationsFolder = resolve(
      import.meta.dirname,
      '..',
      'src',
      'infrastructure',
      'database',
      'migrations',
    );
    const migratorDb = drizzle(migratorPool);
    await migrate(migratorDb, { migrationsFolder });
    // Second run must be idempotent and clean
    await migrate(migratorDb, { migrationsFolder });

    await migratorDb.insert(workspaces).values([
      { id: workspaceA, slug: `ws-a-${workspaceA.slice(0, 8)}`, name: 'Tenant A' },
      { id: workspaceB, slug: `ws-b-${workspaceB.slice(0, 8)}`, name: 'Tenant B' },
    ]);
  });

  afterAll(async () => {
    await migratorPool?.end();
    await appPool?.end();
  });

  it('enforces RLS tenant isolation using restricted proxipilot_app credentials & runs exact/semantic retrieval', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const database = moduleRef.get(DatabaseService);
    const ai = moduleRef.get(AiService);
    const retrieval = moduleRef.get(RetrievalService);

    try {
      const roleCheck = await appPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
      );
      expect(roleCheck.rows[0]?.rolsuper).toBe(false);
      expect(roleCheck.rows[0]?.rolbypassrls).toBe(false);

      const vecA = await ai.embedText('flanged industrial valve actuator 48V');
      const vecB = await ai.embedText('stainless steel pipe coupling');

      await database.withTenant(workspaceA, async (tx) => {
        await tx.insert(workspaceRecords).values({
          workspaceId: workspaceA,
          code: 'ACT-48V-A',
          title: 'Industrial Actuator 48V Flange',
          searchText: 'heavy conveyor actuator iso flange mount',
          embedding: vecA.vector,
        });
      });

      await database.withTenant(workspaceB, async (tx) => {
        await tx.insert(workspaceRecords).values({
          workspaceId: workspaceB,
          code: 'PIPE-99-B',
          title: 'Stainless Pipe Coupling',
          searchText: 'high pressure flange coupling',
          embedding: vecB.vector,
        });
      });

      // Fail-closed: reading workspace_records without app.workspace_id returns 0 rows
      const noTenantResult = await withWorkspaceContext(
        database.getDb(),
        randomUUID(),
        async (tx) => tx.select().from(workspaceRecords),
      );
      expect(noTenantResult).toHaveLength(0);

      // Exact + semantic lookups remain strictly isolated per tenant
      const exactHit = await retrieval.findByExactCode(workspaceA, 'ACT-48V-A');
      expect(exactHit?.code).toBe('ACT-48V-A');

      const crossTenantMiss = await retrieval.findByExactCode(workspaceB, 'ACT-48V-A');
      expect(crossTenantMiss).toBeNull();

      const semanticHits = await retrieval.searchSemantic(
        workspaceA,
        'flanged industrial valve actuator 48V',
        5,
      );
      expect(semanticHits.some((h) => h.code === 'ACT-48V-A')).toBe(true);
      expect(semanticHits.some((h) => h.code === 'PIPE-99-B')).toBe(false);

      const lexicalHits = await retrieval.searchLexical(
        workspaceA,
        'conveyor actuator',
        5,
      );
      expect(lexicalHits.some((h) => h.code === 'ACT-48V-A')).toBe(true);
      expect(lexicalHits.some((h) => h.code === 'PIPE-99-B')).toBe(false);
    } finally {
      await moduleRef.close();
    }
  });

  it('uploads and reads a private S3 object via signed URLs and denies anonymous reads', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const storage = moduleRef.get(StorageService);
    const key = storage.buildWorkspaceObjectKey(workspaceA, 'smoke-fixture.txt');

    try {
      const uploadUrl = await storage.createPresignedUploadUrl(key, 'text/plain', 120);
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: 'proxipilot-private-s3-smoke-payload',
      });
      expect(putRes.ok).toBe(true);

      // Unsigned/anonymous direct URL must be denied
      const parsed = new URL(uploadUrl);
      const anonymousUrl = `${parsed.origin}${parsed.pathname}`;
      const anonRes = await fetch(anonymousUrl);
      expect([401, 403]).toContain(anonRes.status);

      const downloadUrl = await storage.createPresignedDownloadUrl(key, 120);
      const getRes = await fetch(downloadUrl);
      expect(getRes.ok).toBe(true);
      expect(await getRes.text()).toBe('proxipilot-private-s3-smoke-payload');

      // Internal worker client read path
      const workerBuffer = await storage.getObjectBuffer(key);
      expect(workerBuffer.toString('utf8')).toBe('proxipilot-private-s3-smoke-payload');
    } finally {
      await storage.deleteObject(key).catch(() => undefined);
      await moduleRef.close();
    }
  });

  it('publishes an outbox diagnostic job, processes it across worker restart, and idempotently replays', async () => {
    const apiModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await apiModule.init();

    const jobsService = apiModule.get(DiagnosticJobsService);
    const database = apiModule.get(DatabaseService);

    const idempotencyKey = `infra-smoke-${randomUUID()}`;
    const traceId = `req-${randomUUID()}`;

    const enqueued = await jobsService.enqueueDiagnosticJob({
      workspaceId: workspaceA,
      idempotencyKey,
      label: 'infra-outbox-smoke',
      traceId,
    });
    expect(enqueued.replayed).toBe(false);

    // Outbox relay already flushed immediately after transaction commit
    const [outboxRow] = await database.withTenant(workspaceA, async (tx) =>
      tx
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.jobId, enqueued.id))
        .limit(1),
    );
    expect(outboxRow).toBeTruthy();
    expect(outboxRow.publishedAt).toBeInstanceOf(Date);

    // Boot standalone worker context #1, close cleanly, then boot worker #2 (restart proof)
    const worker1Module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await worker1Module.init();
    await worker1Module.close();

    const worker2Module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await worker2Module.init();

    try {
      let finalStatus = await jobsService.getJobStatus(workspaceA, enqueued.id);
      const deadline = Date.now() + 15_000;
      while (finalStatus.status !== 'completed' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
        finalStatus = await jobsService.getJobStatus(workspaceA, enqueued.id);
      }

      expect(finalStatus.status).toBe('completed');
      expect(finalStatus.traceId).toBe(traceId);
      expect(finalStatus.result).toMatchObject({
        processedBy: 'proxipilot-worker',
        traceId,
      });

      // Replay with same idempotencyKey must yield the single recorded job
      const replayed = await jobsService.enqueueDiagnosticJob({
        workspaceId: workspaceA,
        idempotencyKey,
        label: 'infra-outbox-smoke',
        traceId,
      });
      expect(replayed.id).toBe(enqueued.id);
      expect(replayed.replayed).toBe(true);

      const jobRows = await database.withTenant(workspaceA, async (tx) =>
        tx.select().from(jobs),
      );
      expect(jobRows.filter((r) => r.idempotencyKey === idempotencyKey)).toHaveLength(1);
    } finally {
      await worker2Module.close();
      await apiModule.close();
    }
  });

  it('serves healthy /ready, enforces PostgreSQL session + membership guards, and streams SSE over Fastify', async () => {
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const app = testingModule.createNestApplication<NestFastifyApplication>(
      createFastifyAdapter(),
      { rawBody: true },
    );
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const sessionService = app.get(SessionService);
    const workerModule = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    try {
      const readyRes = await app.inject({ method: 'GET', url: '/ready' });
      expect(readyRes.statusCode).toBe(200);
      expect(readyRes.json()).toMatchObject({
        status: 'ok',
        details: {
          database: { status: 'up' },
          redis: { status: 'up' },
          storage: { status: 'up' },
        },
      });

      // Fixture identity written with the migrator role (outside RLS).
      const migratorDb = drizzle(migratorPool);
      const [user] = await migratorDb
        .insert(users)
        .values({
          issuer: 'https://issuer.infra.test',
          subject: `user-${randomUUID()}`,
          email: 'infra@proxipilot.local',
          emailVerified: true,
          displayName: 'Infra Tester',
        })
        .returning({ id: users.id });
      await migratorDb.insert(memberships).values({
        workspaceId: workspaceA,
        userId: user.id,
        role: 'owner',
      });

      const session = await sessionService.create(user.id, false, null);
      const csrf = sessionService.csrfTokenFor(session.sessionId);
      const cookieHeader = `${sessionService.cookieName}=${session.token}`;

      // Member of workspaceA succeeds
      const requestTraceId = `http-trace-${randomUUID()}`;
      const okEnqueue = await app.inject({
        method: 'POST',
        url: `/api/v1/workspaces/${workspaceA}/diagnostics/jobs`,
        headers: {
          cookie: cookieHeader,
          'x-csrf-token': csrf,
          'x-request-id': requestTraceId,
        },
        payload: {
          idempotencyKey: `http-sse-${randomUUID()}`,
          label: 'http-to-worker-sse',
        },
      });
      expect(okEnqueue.statusCode).toBe(202);
      const created = okEnqueue.json() as { id: string; traceId: string };
      expect(created.traceId).toBe(requestTraceId);

      // Non-member of workspaceB gets 404 (existence is not disclosed)
      const forbiddenRes = await app.inject({
        method: 'POST',
        url: `/api/v1/workspaces/${workspaceB}/diagnostics/jobs`,
        headers: { cookie: cookieHeader, 'x-csrf-token': csrf },
        payload: {
          idempotencyKey: `forbidden-${randomUUID()}`,
          label: 'cross-tenant',
        },
      });
      expect(forbiddenRes.statusCode).toBe(404);

      // Listen briefly on ephemeral localhost port to stream real HTTP SSE from Fastify
      await app.listen(0, '127.0.0.1');
      const baseUrl = await app.getUrl();
      const abortController = new AbortController();
      const sseResponse = await fetch(
        `${baseUrl}/api/v1/workspaces/${workspaceA}/diagnostics/jobs/${created.id}/events`,
        {
          headers: { cookie: cookieHeader },
          signal: abortController.signal,
        },
      );
      expect(sseResponse.status).toBe(200);
      expect(sseResponse.headers.get('content-type')).toContain('text/event-stream');

      // Start worker after subscribing to SSE so live Redis pub/sub progress events stream through
      await workerModule.init();

      const reader = sseResponse.body!.getReader();
      const decoder = new TextDecoder();
      let collected = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !collected.includes('"completed"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        collected += decoder.decode(chunk.value, { stream: true });
      }
      abortController.abort();

      expect(collected).toContain(created.id);
      expect(collected).toContain('"queued"');
      expect(collected).toContain('"completed"');
    } finally {
      await workerModule.close();
      await app.close();
    }
  });
});
