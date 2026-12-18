import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp, createFastifyAdapter } from '../src/app.setup.js';
import { AiService } from '../src/infrastructure/ai/ai.service.js';
import { KnowledgeJobsService } from '../src/modules/knowledge/services/knowledge-jobs.service.js';
import type { OidcTestIssuer } from './support/oidc-test-issuer.mjs';
import { type Browser, buildPdf, Driver, key, person } from './support/knowledge-harness.js';

const issuer = (globalThis as Record<string, unknown>).__oidcIssuer as OidcTestIssuer;

describe('Knowledge ingestion → publication → index (isolated PG + pgvector, runtime role under RLS)', () => {
  let app: NestFastifyApplication;
  let admin: Pool; // migration owner: inspection and fault injection only
  let jobs: KnowledgeJobsService;
  let ai: AiService;
  let d: Driver;

  const T = process.env.KNOWLEDGE_TEST_TIMING === '1';
  const lap = (label: string, t0: number) => { if (T) appendFileSync(resolve(import.meta.dirname, '..', '.scratch', 'timing.log'), `[timing] ${label}: ${Date.now() - t0} ms
`); };
  const drain = async () => { const t0 = Date.now(); const n = await jobs.drain(400); lap(`drain(${n})`, t0); return n; };
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await admin.query(text, params)).rows as T[];

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 3 });
    await migrate(drizzle(admin), {
      migrationsFolder: resolve(import.meta.dirname, '..', 'src', 'infrastructure', 'database', 'migrations'),
    });
    // Leftover sessions of an interrupted run would deadlock the TRUNCATE. Safe: the
    // setup file refuses any database whose name does not end in _test.
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND current_database() LIKE '%\_test'`,
    );
    await admin.query(`TRUNCATE users, workspaces, sessions, login_transactions, audit_events, workspace_invitations CASCADE`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createFastifyAdapter(), { rawBody: true });
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    jobs = app.get(KnowledgeJobsService);
    ai = app.get(AiService);
    d = new Driver(app, issuer);
  });

  afterAll(async () => {
    jobs?.stop();
    await app?.close();
    await admin?.end();
  });

  /* ================================================================== */
  describe('database layer', () => {
    it('API connects as a role that is neither superuser nor BYPASSRLS; every knowledge table forces RLS', async () => {
      const runtime = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
      try {
        const role = await runtime.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
        expect(role.rows[0]).toMatchObject({ u: 'proxipilot_app', rolsuper: false, rolbypassrls: false });
        // no tenant context → no rows, no matter what exists
        const visible = await runtime.query(`SELECT count(*)::int AS n FROM knowledge_sources`);
        expect(visible.rows[0].n).toBe(0);
        // least-privilege grants from 0002 were not widened by 0004
        await expect(runtime.query(`UPDATE audit_events SET action = action`)).rejects.toThrow(/permission denied/);
      } finally {
        await runtime.end();
      }
      const rls = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname LIKE 'knowledge\\_%' AND relkind = 'r'`,
      );
      expect(rls.length).toBe(19);
      expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
      const vector = await sql<{ extversion: string }>(`SELECT extversion FROM pg_extension WHERE extname = 'vector'`);
      expect(vector[0]?.extversion).toBeTruthy();
    });
  });

  /* ================================================================== */
  describe('service workspace: upload → review → publish → index → teammate after refresh', () => {
    let owner: Browser;
    let admin: Browser;
    let member: Browser;
    let ws: string;
    let importId: string;
    let sourceId: string;

    const RATE_CARD = [
      'Service Code,Service Name,Scope,Rate,Billing Basis,Duration,Service Area,Slots per day',
      'SVC-001,AC deep cleaning,"Indoor + outdoor unit, foam wash",2500,per visit,2 hours,"Pune, Mumbai",6',
      'SVC-002,Electrical audit,Full home wiring audit,1800,hourly,1 hour,Pune,4',
      'SVC-003,Modular kitchen install,End-to-end install,45000,fixed project,3 days,Pune,1',
      'SVC-004,Plumbing repair,Leak and fitting repair,4200,per visit,90 min,Mumbai,8',
      'SVC-005,Home sanitisation,"Full home, 3BHK",5000,per visit,3 hours,Pune,3',
      'SVC-006,CCTV install,4 camera kit install,3200,hourly,4 hours,Pune,2',
    ].join('\n');

    beforeAll(async () => {
      owner = await d.signIn(person('svc-owner'));
      ws = (await d.createWorkspace(owner, 'Svc Co', 'service')).id;
      admin = await d.join(owner, ws, person('svc-admin'), 'admin');
      member = await d.join(owner, ws, person('svc-member'), 'member');
    });

    it('restricts knowledge management & uploads to owner/admin while member can check readiness', async () => {
      const deniedLimits = await d.call(member, 'GET', d.k(ws, 'upload-limits'));
      expect(deniedLimits.statusCode).toBe(403);
      const deniedOverview = await d.call(member, 'GET', d.k(ws, 'overview'));
      expect(deniedOverview.statusCode).toBe(403);
      const deniedUpload = await d.call(member, 'POST', d.k(ws, 'uploads'), {
        categorySlug: 'products-services', fileName: 'denied.csv', sizeBytes: 120, visibility: 'buyer_facing', idempotencyKey: key(),
      });
      expect(deniedUpload.statusCode).toBe(403);
      const readiness = await d.get<{ isWorkspaceUnlocked: boolean; missingRequiredCategories: string[] }>(member, ws, 'readiness');
      expect(readiness.isWorkspaceUnlocked).toBe(false);
      expect(readiness.missingRequiredCategories).toEqual(['company-info', 'products-services']);

      const limits = await d.get<{ maxBytes: number; acceptedFormats: Record<string, string[]>; storageConfigured: boolean }>(admin, ws, 'upload-limits');
      expect(limits.maxBytes).toBe(2 * 1024 * 1024);
      expect(limits.storageConfigured).toBe(true);
      const tooBig = await d.call(admin, 'POST', d.k(ws, 'uploads'), {
        categorySlug: 'products-services', fileName: 'big.csv', sizeBytes: limits.maxBytes + 1, visibility: 'buyer_facing', idempotencyKey: key(),
      });
      expect(tooBig.statusCode).toBe(413);
      const wrongCategory = await d.call(admin, 'POST', d.k(ws, 'uploads'), {
        categorySlug: 'company-info', fileName: 'x.csv', sizeBytes: 10, visibility: 'buyer_facing', idempotencyKey: key(),
      });
      expect(wrongCategory.statusCode).toBeGreaterThanOrEqual(400);
    });

    it('stages the file, proposes mappings and asks only the smallest useful question', async () => {
      const up = await d.upload(admin, ws, { categorySlug: 'products-services', fileName: 'Rate_Card_Mar26.csv', content: RATE_CARD });
      importId = up.importId;
      sourceId = up.sourceId;
      let v = await d.view(admin, ws, importId);
      expect(v.importState).toBe('processing');
      await drain();
      v = await d.view(admin, ws, importId);
      expect(v.importState, JSON.stringify(v.issues)).toBe('needs_review');
      expect(v.totalRowCount).toBe(6);
      const byHeader = Object.fromEntries(v.columns.map((c) => [c.sourceHeader, c]));
      expect(byHeader['Service Code'].proposedTargetField).toBe('service.code');
      expect(byHeader['Service Name'].proposedTargetField).toBe('service.name');
      expect(byHeader['Billing Basis'].proposedTargetField).toBe('service.billing_basis');
      // bare "Rate" is a critical, ambiguous header: it is never auto-published
      expect(byHeader.Rate.status).toBe('needs_confirmation');
      expect(v.issues.some((i) => !i.resolved && i.severity === 'blocking_error')).toBe(true);
    });

    it('member cannot view/edit/publish imports; admin mapping updates handle optimistic concurrency conflicts', async () => {
      const v = await d.view(admin, ws, importId);
      const deniedView = await d.call(member, 'GET', d.k(ws, `imports/${importId}`));
      expect(deniedView.statusCode).toBe(403);
      const denied = await d.publish(member, ws, importId, { expectedRevision: v.expectedVersion });
      expect(denied.statusCode).toBe(403);
      const rate = v.columns.find((c) => c.sourceHeader === 'Rate')!;
      const deniedPatch = await d.call(member, 'PATCH', d.k(ws, `imports/${importId}/columns/${rate.columnId}`), {
        expectedRevision: v.expectedVersion, targetField: 'service.rate',
      });
      expect(deniedPatch.statusCode).toBe(403);

      const ok = await d.call(admin, 'PATCH', d.k(ws, `imports/${importId}/columns/${rate.columnId}`), {
        expectedRevision: v.expectedVersion, targetField: 'service.rate',
      });
      expect(ok.statusCode, ok.body).toBe(200);
      // concurrent reviewer still holding the old revision
      const stale = await d.call(owner, 'PATCH', d.k(ws, `imports/${importId}/columns/${rate.columnId}`), {
        expectedRevision: v.expectedVersion, targetField: null, skipReason: 'not needed',
      });
      expect(stale.statusCode).toBe(409);
      expect((stale.json() as { code?: string; error?: { code?: string } }).error?.code ?? (stale.json() as { code?: string }).code).toBe('version_conflict');
    });

    it('owner confirms currency, publishes; index becomes search-ready; counts stay distinct', async () => {
      let v = await d.view(owner, ws, importId);
      if (!v.currencyConfirmed) {
        const cur = await d.call(owner, 'PATCH', d.k(ws, `imports/${importId}/currency`), { expectedRevision: v.expectedVersion, currency: 'INR' });
        expect(cur.statusCode, cur.body).toBe(200);
        v = await d.view(owner, ws, importId);
      }
      const blocking = v.issues.filter((i) => !i.resolved && i.severity === 'blocking_error');
      expect(blocking, JSON.stringify(blocking)).toEqual([]);
      const before = await d.get<{ counts: Record<string, number> }>(owner, ws, 'overview');
      expect(before.counts.publishedSources).toBe(0);
      expect(before.counts.uploadedSources).toBe(1);

      const pub = await d.publish(owner, ws, importId, { expectedRevision: v.expectedVersion, idempotencyKey: key('pub') });
      expect(pub.statusCode, pub.body).toBe(200);
      const mid = await d.get<{ counts: Record<string, number> }>(owner, ws, 'overview');
      expect(mid.counts.publishedSources).toBe(1);
      expect(mid.counts.searchReadySources).toBe(0); // published ≠ search-ready
      await drain();
      const after = await d.get<{ counts: Record<string, number> }>(owner, ws, 'overview');
      expect(after.counts).toMatchObject({ uploadedSources: 1, publishedSources: 1, searchReadySources: 1, publishedRecords: 6 });
      expect(after.counts.searchReadyChunks).toBeGreaterThan(0);
      const idx = await d.view(owner, ws, importId);
      expect(idx.indexState).toBe('search_ready');
    });

    it('₹2,000–5,000 services: counted over the full set, per billing basis, with evidence', async () => {
      const r = await d.get<{ total: number; byBasis: Array<{ basis: string; count: number }>; items: Array<{ code: string; amount: string; basis: string; evidenceId: string }>; nextCursor: string | null }>(
        member, ws, 'retrieval/services-by-rate?min=2000&max=5000&currency=INR&limit=2',
      );
      expect(r.total).toBe(4); // 2500, 4200, 5000 per visit + 3200 hourly; 1800 and 45000 out
      expect(Object.fromEntries(r.byBasis.map((b) => [b.basis, b.count]))).toEqual({ hourly: 1, per_visit: 3 });
      expect(r.items).toHaveLength(2);
      expect(r.nextCursor).toBeTruthy();
      const next = await d.get<{ items: Array<{ code: string }> }>(member, ws, `retrieval/services-by-rate?min=2000&max=5000&currency=INR&limit=2&cursor=${encodeURIComponent(r.nextCursor!)}`);
      const codes = [...r.items, ...next.items].map((i) => i.code.toUpperCase());
      expect(new Set(codes).size).toBe(4);
      expect(r.items.every((i) => i.evidenceId)).toBe(true);
    });

    it('admin sees source details/evidence; member gets readiness + retrieval while raw knowledge source endpoints remain locked', async () => {
      await d.refresh(member);
      await d.refresh(admin);
      const memberSourceDenied = await d.call(member, 'GET', d.k(ws, `sources/${sourceId}?pageSize=50`));
      expect(memberSourceDenied.statusCode).toBe(403);
      const readiness = await d.get<{ productsOrServicesCompleted: boolean }>(member, ws, 'readiness');
      expect(readiness.productsOrServicesCompleted).toBe(true);

      const detail = await d.get<{ source: { versions: Array<{ rawStatus: string; versionId: string }>; indexState: string }; records: Array<{ title: string; evidence: unknown; evidenceByField?: Record<string, unknown> }> }>(
        admin, ws, `sources/${sourceId}?pageSize=50`,
      );
      const ownerDetail = await d.get<typeof detail>(owner, ws, `sources/${sourceId}?pageSize=50`);
      expect(detail.records.length).toBe(6);
      expect(detail.records.map((r) => r.title).sort()).toEqual(ownerDetail.records.map((r) => r.title).sort());
      const published = detail.source.versions.filter((v) => v.rawStatus === 'published');
      expect(published).toHaveLength(1);
      expect(ownerDetail.source.versions.find((v) => v.rawStatus === 'published')!.versionId).toBe(published[0].versionId);
      expect(detail.source.indexState).toBe('search_ready');
      expect(detail.records.every((r) => Boolean((r.evidence as { evidenceId?: string } | undefined)?.evidenceId))).toBe(true);
    });

    it('member cannot call manual-entries; admin manual entry publishes immediately with knowledge.publish', async () => {
      const body = {
        kind: 'service', idempotencyKey: key('man'), serviceCode: 'SVC-900', serviceName: 'Water tank cleaning',
        scopeSummary: 'Tank up to 2000 L', exclusions: '', billingBasis: 'per_visit', durationMinutes: 120,
        serviceAreas: 'Pune', requiredSkill: '', rateAmount: 2200, currency: 'INR', dailyCapacitySlots: 5, visibility: 'buyer_facing',
      };
      const memberDenied = await d.call(member, 'POST', d.k(ws, 'manual-entries'), body);
      expect(memberDenied.statusCode).toBe(403);

      const res = await d.call(admin, 'POST', d.k(ws, 'manual-entries'), body);
      expect(res.statusCode, res.body).toBe(201);
      const out = res.json() as { importId: string; published: boolean };
      expect(out.published).toBe(true);
      const replay = await d.call(admin, 'POST', d.k(ws, 'manual-entries'), body);
      expect((replay.json() as { replayed: boolean }).replayed).toBe(true);
      await drain();
      const r = await d.get<{ total: number }>(member, ws, 'retrieval/services-by-rate?min=2000&max=5000&currency=INR');
      expect(r.total).toBe(5);
    });
  });

  /* ================================================================== */
  describe('product workspace: drones, price, availability, 1,000 variants, two tenants', () => {
    let owner: Browser;
    let ws: string;
    let droneSource: string;

    const DRONES = [
      'SKU,Product Name,Family,Variant,Unit Price,Currency,Available Qty,Flight Time,Controller Battery,Notes',
      'M-42,SkyHawk M-42,SkyHawk,Mapping,185000,INR,1200,320 min,,Continuous flight on one battery',
      'R-20,SkyHawk R-20,SkyHawk,Racing,92000,INR,800,2 hours,6 hours,Remote controller lasts six hours',
      'K-11,AgriFly K-11,AgriFly,Spray,240000,INR,50,6 hours total with battery swaps,,Three battery swaps',
      'V-16,AgriFly V-16,AgriFly,Survey,150000,INR,300,up to 5 hours,,Lab conditions',
    ].join('\n');

    const publishAll = async (b: Browser, w: string, importId: string) => {
      await jobs.drain(200, 'parse_import');
      let v = await d.view(b, w, importId);
      if (v.importState === 'published') {
        return { inserted: v.rowOutcomes?.published ?? v.rowOutcomes?.accepted ?? v.totalRowCount };
      }
      expect(v.importState, `${v.errorCode} ${JSON.stringify(v.issues)}`).toBe('needs_review');
      for (const col of v.columns.filter((c) => c.status === 'needs_confirmation' && c.proposedTargetField)) {
        const r = await d.call(b, 'PATCH', d.k(w, `imports/${importId}/columns/${col.columnId}`), { expectedRevision: v.expectedVersion, targetField: col.proposedTargetField });
        expect(r.statusCode, r.body).toBe(200);
        v = await d.view(b, w, importId);
      }
      if (!v.currencyConfirmed) {
        const r = await d.call(b, 'PATCH', d.k(w, `imports/${importId}/currency`), { expectedRevision: v.expectedVersion, currency: 'INR' });
        if (r.statusCode === 200) v = await d.view(b, w, importId);
      }
      for (const issue of v.issues.filter((i) => !i.resolved && i.severity !== 'blocking_error')) {
        const r = await d.call(b, 'POST', d.k(w, `imports/${importId}/issues/${issue.issueId}/resolve`), { expectedRevision: v.expectedVersion });
        if (r.statusCode === 200) v = await d.view(b, w, importId);
      }
      const blocking = v.issues.filter((i) => !i.resolved && i.severity === 'blocking_error');
      expect(blocking, JSON.stringify(blocking)).toEqual([]);
      const tp = Date.now();
      const pub = await d.publish(b, w, importId, { expectedRevision: v.expectedVersion });
      lap('publish', tp);
      expect(pub.statusCode, pub.body).toBe(200);
      return pub.json() as { inserted: number };
    };

    beforeAll(async () => {
      owner = await d.signIn(person('drone-owner'));
      ws = (await d.createWorkspace(owner, 'Drone Co', 'product')).id;
    });

    it('"5 ghante non-stop udne wala": only continuous ≥300 min verifies; controller, swaps and "up to" do not', async () => {
      const up = await d.upload(owner, ws, { categorySlug: 'products-services', fileName: 'drones.csv', content: DRONES });
      droneSource = up.sourceId;
      await publishAll(owner, ws, up.importId);
      await drain();
      const r = await d.get<{ status: string; minMinutes: number; verified: Array<{ code: string }>; considered: Array<{ code: string; fieldKey: string; verdict: string }> }>(
        owner, ws, `retrieval/continuous-airborne?q=${encodeURIComponent('5 ghante non-stop udne wala')}`,
      );
      expect(r.minMinutes).toBe(300);
      expect(r.verified.map((v) => v.code.toUpperCase()), JSON.stringify(r.considered)).toEqual(['M-42']);
      const verdict = (code: string, re: RegExp) => r.considered.find((c) => c.code.toUpperCase() === code && re.test(c.fieldKey))?.verdict;
      expect(verdict('R-20', /flight/)).toBe('below_threshold');
      expect(verdict('R-20', /controller/)).toBe('different_measure');
      expect(verdict('K-11', /flight/)).toBe('not_continuous');
      expect(verdict('V-16', /flight/)).toBe('upper_bound_only');
    });

    it('"XYZ ka price": one item → price with evidence; a family name is ambiguous, not a guess', async () => {
      const p = await d.get<{ status: string; price: { amount: string; currency: string; evidenceId: string } }>(owner, ws, `retrieval/price?q=${encodeURIComponent('M-42 ka price kya hai?')}`);
      expect(p.status, JSON.stringify(p)).toBe('ok');
      expect(Number(p.price.amount)).toBe(185000);
      expect(p.price.currency).toBe('INR');
      expect(p.price.evidenceId).toBeTruthy();
      const fam = await d.get<{ status: string; candidates: unknown[] }>(owner, ws, 'retrieval/price?q=SkyHawk');
      expect(fam.status).toBe('ambiguous');
      expect(fam.candidates.length).toBe(2);
      const none = await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=Z-999');
      expect(none.status).toBe('not_found');
    });

    it('"1,000 units available": sellable stock answers with its basis; short stock is insufficient', async () => {
      const m = await d.get<{ status: string; quantity: string; basis: string }>(owner, ws, 'retrieval/availability?q=M-42&quantity=1000');
      expect(m.status, JSON.stringify(m)).toBe('sufficient');
      expect(m.basis).toMatch(/sellable/);
      const r = await d.get<{ status: string; quantity: string }>(owner, ws, 'retrieval/availability?q=R-20&quantity=1000');
      expect(r.status).toBe('insufficient');
      expect(Number(r.quantity)).toBe(800);
    });

    it('1,000 variants: exact COUNT and keyset pages with no gaps or repeats', async () => {
      const rows = ['SKU,Product Name,Family,Variant,Unit Price,Currency,Available Qty'];
      for (let i = 1; i <= 1000; i += 1) rows.push(`HB-${String(i).padStart(4, '0')},Hex Bolt M${i},Hex Bolt,M${i},${(10 + i / 100).toFixed(2)},INR,${i}`);
      const up = await d.upload(owner, ws, { categorySlug: 'products-services', fileName: 'bolts.csv', content: rows.join('\n') });
      await publishAll(owner, ws, up.importId);
      await drain();
      const seen = new Set<string>();
      let cursor: string | null = null;
      let total = 0;
      do {
        const page: { total: number; items: Array<{ code: string }>; nextCursor: string | null } = await d.get(
          owner, ws, `retrieval/variants?family=${encodeURIComponent('Hex Bolt')}&limit=300${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        total = page.total;
        for (const item of page.items) {
          expect(seen.has(item.code)).toBe(false);
          seen.add(item.code);
        }
        cursor = page.nextCursor;
      } while (cursor);
      expect(total).toBe(1000);
      expect(seen.size).toBe(1000);
    }, 300_000); // dominated by round trips to the remote test database

    it('same SKU in two tenants: each tenant only ever sees its own record, price and chunks', async () => {
      const other = await d.signIn(person('rival-owner'));
      const ws2 = (await d.createWorkspace(other, 'Rival Drones', 'product')).id;
      const up = await d.upload(other, ws2, {
        categorySlug: 'products-services', fileName: 'drones.csv',
        content: 'SKU,Product Name,Family,Unit Price,Currency,Available Qty\nM-42,Rival M-42,Rival,99999,INR,5',
      });
      await publishAll(other, ws2, up.importId);
      await drain();
      const mine = await d.get<{ price: { amount: string } }>(owner, ws, 'retrieval/price?q=M-42');
      const theirs = await d.get<{ price: { amount: string } }>(other, ws2, 'retrieval/price?q=M-42');
      expect(Number(mine.price.amount)).toBe(185000);
      expect(Number(theirs.price.amount)).toBe(99999);
      const search = await d.get<{ items: Array<{ entityId?: string | null; chunkId?: string }> }>(other, ws2, `retrieval/search?q=${encodeURIComponent('SkyHawk M-42 mapping drone')}`);
      const ownRows = await sql<{ id: string }>(`SELECT id FROM knowledge_entities WHERE workspace_id = $1`, [ws2]);
      const own = new Set(ownRows.map((r) => r.id));
      expect(search.items.length).toBeGreaterThan(0);
      expect(search.items.every((i) => !i.entityId || own.has(i.entityId))).toBe(true);
      // Results only: the response also echoes the caller's own query (queryVariants).
      expect(JSON.stringify(search.items)).not.toMatch(/SkyHawk|185000/);
      // cross-tenant URL guessing is refused by the authorization layer
      const peek = await d.call(other, 'GET', d.k(ws, `sources/${droneSource}`));
      expect([403, 404]).toContain(peek.statusCode);
      // and by RLS even if a query forgot its tenant filter
      const runtime = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
      try {
        const c = await runtime.connect();
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.workspace_id', $1, true)`, [ws2]);
        const leaked = await c.query(`SELECT count(*)::int AS n FROM knowledge_entities WHERE workspace_id <> $1`, [ws2]);
        await c.query('ROLLBACK');
        c.release();
        expect(leaked.rows[0].n).toBe(0);
      } finally {
        await runtime.end();
      }
      // composite tenant FKs: a row of tenant B cannot point at tenant A's entity
      const foreign = await sql<{ id: string }>(`SELECT id FROM knowledge_entities WHERE workspace_id = $1 LIMIT 1`, [ws]);
      await expect(
        admin.query(`INSERT INTO knowledge_aliases (workspace_id, entity_id, alias, alias_norm, origin) VALUES ($1, $2, 'x', 'x', 'reviewer')`, [ws2, foreign[0].id]),
      ).rejects.toThrow(/knowledge_aliases_entity_fk/);
    });

    it('internal-only data never enters the buyer projection', async () => {
      const res = await d.call(owner, 'POST', d.k(ws, 'manual-entries'), {
        kind: 'product', idempotencyKey: key('int'), sku: 'PROTO-7', productName: 'Prototype Nightjar',
        variant: '', unit: 'unit', specsAndConditions: 'Secret prototype NIGHTJARCODE', priceAmount: 999, currency: 'INR', onHandQty: 3, visibility: 'internal_only',
      });
      expect(res.statusCode, res.body).toBe(201);
      const rec = await d.call(owner, 'POST', d.k(ws, 'manual-entries'), {
        kind: 'record', idempotencyKey: key('rec'), categorySlug: 'company-info', title: 'Company profile', summary: 'We build drones in Pune.',
        fields: { website: 'https://drone.example', internal_margin_note: 'MARGINSECRET 38%' }, visibility: 'buyer_facing',
      });
      expect(rec.statusCode, rec.body).toBe(201);
      await drain();
      const buyerPrice = await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=PROTO-7');
      expect(buyerPrice.status).toBe('not_found');
      const internalPrice = await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=PROTO-7&projection=internal');
      expect(internalPrice.status).toBe('ok');
      const leaked = await sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM knowledge_chunks WHERE workspace_id = $1 AND projection = 'buyer' AND (content ILIKE '%NIGHTJARCODE%' OR content ILIKE '%MARGINSECRET%')`,
        [ws],
      );
      expect(leaked[0].n).toBe(0);
      const internal = await sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM knowledge_chunks WHERE workspace_id = $1 AND projection = 'internal' AND status = 'active' AND content ILIKE '%MARGINSECRET%'`,
        [ws],
      );
      expect(internal[0].n).toBeGreaterThan(0);
      const buyerSearch = await d.get<{ items: unknown[] }>(owner, ws, 'retrieval/search?q=Prototype%20Nightjar%20NIGHTJARCODE');
      // Results only: the response also echoes the caller's own query (queryVariants).
      expect(JSON.stringify(buyerSearch.items)).not.toMatch(/NIGHTJARCODE|MARGINSECRET/);
    });

    /* ------------------------------ synchronization and faults ------------ */

    const smallSource = async (name: string, price: number, sourceId?: string) => {
      const up = await d.upload(owner, ws, {
        categorySlug: 'products-services', fileName: `${name}.csv`, sourceId,
        content: `SKU,Product Name,Unit Price,Currency,Available Qty\n${name.toUpperCase()}-1,${name} unit,${price},INR,10`,
      });
      await publishAll(owner, ws, up.importId);
      return up;
    };
    const generationOf = async (sourceId: string) =>
      (await sql<{ active_generation: number; deleted_at: string | null }>(`SELECT active_generation, deleted_at FROM knowledge_sources WHERE id = $1`, [sourceId]))[0];

    it('deletion during embedding: the generation never activates and nothing stays readable', async () => {
      const up = await smallSource('ghost', 500);
      const del = await d.call(owner, 'DELETE', d.k(ws, `sources/${up.sourceId}`));
      expect(del.statusCode, del.body).toBe(204);
      await drain();
      const s = await generationOf(up.sourceId);
      expect(s.deleted_at).not.toBeNull();
      const active = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM knowledge_chunks WHERE source_id = $1 AND status = 'active'`, [up.sourceId]);
      expect(active[0].n).toBe(0);
      const gens = await sql<{ status: string }>(`SELECT status FROM knowledge_index_generations WHERE source_id = $1`, [up.sourceId]);
      expect(gens.every((g) => g.status !== 'active')).toBe(true);
      expect((await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=GHOST-1')).status).toBe('not_found');
    });

    it('out-of-order jobs: an older generation finishing last never replaces the newer one', async () => {
      const v1 = await smallSource('order', 100);
      const job1 = await sql<{ id: string }>(`SELECT id FROM knowledge_jobs WHERE ref_id = $1 AND kind = 'index_generation' AND status = 'queued'`, [v1.sourceId]);
      expect(job1).toHaveLength(1);
      await admin.query(`UPDATE knowledge_jobs SET run_after = now() + interval '1 hour' WHERE id = $1`, [job1[0].id]);
      await smallSource('order', 200, v1.sourceId); // version 2 of the same source
      await drain(); // runs v2's job only
      const after2 = await generationOf(v1.sourceId);
      expect(after2.active_generation).toBeGreaterThan(0);
      await admin.query(`UPDATE knowledge_jobs SET run_after = now() WHERE id = $1`, [job1[0].id]);
      await drain(); // the late v1 job
      const after1 = await generationOf(v1.sourceId);
      expect(after1.active_generation).toBe(after2.active_generation);
      const p = await d.get<{ status: string; price: { amount: string } }>(owner, ws, 'retrieval/price?q=ORDER-1');
      expect(Number(p.price.amount)).toBe(200);
      const activeVersions = await sql<{ n: number }>(
        `SELECT count(DISTINCT source_version_id)::int AS n FROM knowledge_chunks WHERE source_id = $1 AND status = 'active'`, [v1.sourceId],
      );
      expect(activeVersions[0].n).toBe(1);
    });

    it('provider downtime: retries with backoff, dead-letters, then an operator replay recovers', async () => {
      const spy = vi.spyOn(ai, 'embedBatch').mockRejectedValue(new Error('provider unavailable (503)'));
      try {
        const up = await smallSource('outage', 300);
        await jobs.tick();
        const [job] = await sql<{ id: string; status: string; attempts: number; last_error: string; wait: number }>(
          `SELECT id, status, attempts, last_error, extract(epoch FROM run_after - now())::float AS wait FROM knowledge_jobs WHERE ref_id = $1 AND kind = 'index_generation'`,
          [up.sourceId],
        );
        expect(job.status).toBe('queued');
        expect(job.attempts).toBe(1);
        expect(job.last_error).toMatch(/provider unavailable/);
        expect(job.wait).toBeGreaterThan(0);
        // published, not search-ready: buyers never see half an index
        expect((await generationOf(up.sourceId)).active_generation).toBe(0);
        await admin.query(`UPDATE knowledge_jobs SET attempts = max_attempts - 1, run_after = now() WHERE id = $1`, [job.id]);
        await jobs.tick();
        const [dead] = await sql<{ status: string }>(`SELECT status FROM knowledge_jobs WHERE id = $1`, [job.id]);
        expect(dead.status).toBe('dead');
        // The operator sees it, with the id replay needs and the source it belongs to.
        const status = await d.get<{ attention: Array<{ jobId: string; status: string; sourceId: string | null; lastError: string | null }> }>(owner, ws, 'index-status');
        const flagged = status.attention.find((a) => a.jobId === job.id);
        expect(flagged).toMatchObject({ status: 'dead', sourceId: up.sourceId });
        expect(flagged?.lastError).toMatch(/provider unavailable/);
        spy.mockRestore();
        const replay = await d.call(owner, 'POST', d.k(ws, `jobs/${job.id}/replay`));
        expect(replay.statusCode, replay.body).toBe(200);
        expect((replay.json() as { replayed: boolean }).replayed).toBe(true);
        await drain();
        expect((await generationOf(up.sourceId)).active_generation).toBeGreaterThan(0);
        expect((await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=OUTAGE-1')).status).toBe('ok');
      } finally {
        spy.mockRestore();
      }
    });

    it('replay after commit is a no-op: re-running parse and index jobs creates no duplicates', async () => {
      const snapshot = () =>
        sql<{ chunks: number; units: number; facts: number; gen: number; status: string }>(
          `SELECT (SELECT count(*)::int FROM knowledge_chunks WHERE source_id = $1) AS chunks,
                  (SELECT count(*)::int FROM knowledge_staged_units u JOIN knowledge_imports i ON i.id = u.import_id WHERE i.source_id = $1) AS units,
                  (SELECT count(*)::int FROM knowledge_facts f JOIN knowledge_entities e ON e.id = f.entity_id WHERE e.owner_source_id = $1) AS facts,
                  (SELECT active_generation FROM knowledge_sources WHERE id = $1) AS gen,
                  (SELECT string_agg(status, ',' ORDER BY created_at) FROM knowledge_imports WHERE source_id = $1) AS status`,
          [droneSource],
        );
      const before = await snapshot();
      const requeued = await admin.query(
        `UPDATE knowledge_jobs SET status = 'queued', run_after = now(), finished_at = NULL
         WHERE workspace_id = $1 AND (ref_id = $2 OR ref_id IN (SELECT id FROM knowledge_imports WHERE source_id = $2))`,
        [ws, droneSource],
      );
      expect(requeued.rowCount).toBeGreaterThanOrEqual(2);
      await drain();
      expect(await snapshot()).toEqual(before);
      const failed = await sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM knowledge_jobs WHERE workspace_id = $1 AND status IN ('failed','dead')
           AND (ref_id = $2 OR ref_id IN (SELECT id FROM knowledge_imports WHERE source_id = $2))`,
        [ws, droneSource],
      );
      expect(failed[0].n).toBe(0);
    });

    it('reindex: reconcile finds a missing vector and rebuilds a new generation while the old one keeps serving', async () => {
      const clean = await d.call(owner, 'POST', d.k(ws, 'reindex'), { repair: false, sourceId: droneSource });
      expect(clean.statusCode, clean.body).toBe(200);
      expect((clean.json() as { sources: Array<{ missingVectors: number; staleManifest: boolean }> }).sources[0]).toMatchObject({ missingVectors: 0, staleManifest: false });
      const genBefore = (await generationOf(droneSource)).active_generation;
      await admin.query(
        `DELETE FROM knowledge_embeddings WHERE id = (SELECT e.id FROM knowledge_embeddings e JOIN knowledge_chunks c ON c.id = e.chunk_id WHERE c.source_id = $1 AND c.status = 'active' LIMIT 1)`,
        [droneSource],
      );
      const repair = await d.call(owner, 'POST', d.k(ws, 'reindex'), { repair: true, sourceId: droneSource });
      const report = (repair.json() as { sources: Array<{ missingVectors: number; action: string }> }).sources[0];
      expect(report.missingVectors).toBe(1);
      expect(report.action).toMatch(/rebuild generation/);
      expect((await d.get<{ status: string }>(owner, ws, 'retrieval/price?q=M-42')).status).toBe('ok');
      await drain();
      expect((await generationOf(droneSource)).active_generation).toBeGreaterThan(genBefore);
      const again = await d.call(owner, 'POST', d.k(ws, 'reindex'), { repair: false, sourceId: droneSource });
      expect((again.json() as { sources: Array<{ missingVectors: number }> }).sources[0].missingVectors).toBe(0);
    });
  });

  /* ================================================================== */
  describe('hybrid workspace: all six categories, loss-aware parsing edge cases', () => {
    let owner: Browser;
    let ws: string;

    beforeAll(async () => {
      owner = await d.signIn(person('hybrid-owner'));
      ws = (await d.createWorkspace(owner, 'Hybrid Co', 'hybrid')).id;
    });

    const settle = async (importId: string) => {
      await jobs.drain(200, 'parse_import');
      const tv = Date.now();
      let v = await d.view(owner, ws, importId);
      lap(`view ${importId.slice(0, 6)} (${v.issues.length} issues, ${v.columns.length} cols)`, tv);
      if (v.importState === 'published') return v;
      expect(v.importState, `${v.errorCode} ${JSON.stringify(v.issues)}`).toBe('needs_review');
      for (const col of v.columns.filter((c) => c.status === 'needs_confirmation' && c.proposedTargetField)) {
        const r = await d.call(owner, 'PATCH', d.k(ws, `imports/${importId}/columns/${col.columnId}`), { expectedRevision: v.expectedVersion, targetField: col.proposedTargetField });
        if (r.statusCode === 200) v = await d.view(owner, ws, importId);
      }
      if (!v.currencyConfirmed) {
        const r = await d.call(owner, 'PATCH', d.k(ws, `imports/${importId}/currency`), { expectedRevision: v.expectedVersion, currency: 'INR' });
        if (r.statusCode === 200) v = await d.view(owner, ws, importId);
      }
      for (const issue of v.issues.filter((i) => !i.resolved && i.severity !== 'blocking_error')) {
        const r = await d.call(owner, 'POST', d.k(ws, `imports/${importId}/issues/${issue.issueId}/resolve`), { expectedRevision: v.expectedVersion });
        if (r.statusCode === 200) v = await d.view(owner, ws, importId);
      }
      return v;
    };

    it('publishes all six categories (form, sheets, documents) and the overview counts each', async () => {
      const company = await d.call(owner, 'POST', d.k(ws, 'manual-entries'), {
        kind: 'record', idempotencyKey: key('co'), categorySlug: 'company-info', title: 'About Hybrid Co',
        summary: 'Sells pumps and services them.', fields: { headquarters: 'Pune', founded: '2012' }, visibility: 'public',
      });
      expect(company.statusCode, company.body).toBe(201);

      const catalog = await d.upload(owner, ws, {
        categorySlug: 'products-services', fileName: 'catalog.csv',
        content: ['Type,Code,Name,Description,Unit,Price,Currency', 'product,P-100,Booster pump,0.5 HP,unit,8500,INR', 'service,S-200,Pump servicing,Annual service,per visit,1200,INR'].join('\n'),
      });
      const offers = await d.upload(owner, ws, {
        categorySlug: 'coupons-offers', fileName: 'offers.csv',
        content: ['Coupon Code,Offer Title,Discount Type,Discount Value,Min Order,Valid Until', 'MONSOON10,Monsoon sale,percent,10,5000,2027-09-30'].join('\n'),
      });
      const faqs = await d.upload(owner, ws, {
        categorySlug: 'faqs-playbooks', fileName: 'faq.csv',
        content: ['Question,Answer,Language', 'Do you deliver to Nashik?,Yes within 3 days,en', 'Kya installation free hai?,Haan 10 km ke andar free hai,hi-Latn', 'क्या वारंटी मिलती है?,हाँ 2 साल की वारंटी,hi'].join('\n'),
      });
      const policy = await d.upload(owner, ws, {
        categorySlug: 'policies-sla', fileName: 'returns.pdf',
        content: buildPdf(['1. Returns\nReturns accepted within 7 days of delivery\nExcept custom-built pumps', '']),
      });
      const brand = await d.upload(owner, ws, {
        categorySlug: 'brand-collateral', fileName: 'brand.md',
        content: '# Brand voice\n\nFriendly, precise, no jargon.\n\n## Quote template\n\nDear {{name}}, your quote for {{item}} is ready.',
      });

      for (const up of [catalog, offers, faqs, policy, brand]) {
        const v = await settle(up.importId);
        if (v.importState !== 'published') {
          const blocking = v.issues.filter((i) => !i.resolved && i.severity === 'blocking_error');
          expect(blocking, `${up.importId}: ${JSON.stringify(blocking)}`).toEqual([]);
          const tp = Date.now();
          const pub = await d.publish(owner, ws, up.importId, { expectedRevision: v.expectedVersion });
          lap('publish', tp);
          expect(pub.statusCode, pub.body).toBe(200);
        }
      }
      // unreadable scanned page: reported and kept out; the readable page still publishes
      const pv = await d.view(owner, ws, policy.importId);
      expect(pv.regions.some((r) => r.kind === 'unreadable' && r.outcome === 'unreadable'), JSON.stringify(pv.regions)).toBe(true);

      await drain();
      const o = await d.get<{ counts: Record<string, number> }>(owner, ws, 'overview');
      expect(o.counts.publishedSources).toBe(6);
      expect(o.counts.searchReadySources).toBe(6);
      const cats = await sql<{ category_slug: string }>(
        `SELECT DISTINCT category_slug FROM knowledge_sources WHERE workspace_id = $1 AND active_version_id IS NOT NULL AND deleted_at IS NULL`, [ws],
      );
      expect(cats.map((c) => c.category_slug).sort()).toEqual(
        ['brand-collateral', 'company-info', 'coupons-offers', 'faqs-playbooks', 'policies-sla', 'products-services'],
      );
      const kinds = await sql<{ entity_kind: string; n: number }>(
        `SELECT entity_kind, count(*)::int AS n FROM knowledge_entities WHERE workspace_id = $1 AND status = 'active' AND entity_kind IN ('product_variant','service_offering') GROUP BY 1`, [ws],
      );
      expect(Object.fromEntries(kinds.map((k) => [k.entity_kind, k.n]))).toEqual({ product_variant: 1, service_offering: 1 });
      const clause = await sql<{ content: string }>(
        `SELECT content FROM knowledge_chunks WHERE workspace_id = $1 AND status = 'active' AND content ILIKE '%7 days%'`, [ws],
      );
      expect(clause.some((c) => /custom-built/i.test(c.content)), JSON.stringify(clause)).toBe(true);
      const services = await d.get<{ total: number }>(owner, ws, 'retrieval/services-by-rate?min=1000&max=2000&currency=INR');
      expect(services.total).toBe(1);
    }, 300_000);

    it('duplicate headers, leading zeros, wrapped CSV, zero vs blank', async () => {
      const csv = [
        'Type,Code,Name,Description,Description,Unit,Price,Currency',
        'product,00042,Pressure gauge,"Line one',
        'line two of the same cell",Glycerine filled,unit,0,INR',
        'product,00043,Spare gasket,Rubber,,unit,,INR',
        'product,00044,Hose 10 m,Braided,,metre,450,INR',
      ].join('\n');
      const up = await d.upload(owner, ws, { categorySlug: 'products-services', fileName: 'edge.csv', content: csv });
      const v = await settle(up.importId);
      expect(v.totalRowCount).toBe(3); // the wrapped cell did not split a row
      const descs = v.columns.filter((c) => c.sourceHeader.startsWith('Description'));
      expect(descs).toHaveLength(2); // duplicate headers are both kept, not merged or dropped
      if (v.importState !== 'published') {
        const blocking = v.issues.filter((i) => !i.resolved && i.severity === 'blocking_error');
        const pub = await d.publish(owner, ws, up.importId, { expectedRevision: v.expectedVersion, publishValidOnly: blocking.length > 0 });
        expect(pub.statusCode, `${pub.body} ${JSON.stringify(blocking)}`).toBe(200);
      }
      await drain();
      const keys = await sql<{ entity_key: string }>(
        `SELECT entity_key FROM knowledge_entities WHERE workspace_id = $1 AND owner_source_id = $2 AND entity_kind = 'product_variant'`, [ws, up.sourceId],
      );
      expect(keys.map((k) => k.entity_key)).toEqual(expect.arrayContaining(['00042', '00044']));
      const obs = await sql<{ entity_key: string; value_state: string }>(
        `SELECT e.entity_key, o.value_state FROM knowledge_commercial_observations o JOIN knowledge_entities e ON e.id = o.entity_id
         WHERE o.workspace_id = $1 AND e.owner_source_id = $2 AND o.observation_kind = 'price' AND o.is_current`, [ws, up.sourceId],
      );
      const byKey = Object.fromEntries(obs.map((o) => [o.entity_key, o.value_state]));
      expect(byKey['00042']).toBe('zero'); // an explicit 0 is a real zero
      expect(byKey['00043'] ?? 'absent').not.toBe('zero'); // a blank is never zero
      const evid = await sql<{ display_value: string }>(
        `SELECT display_value FROM knowledge_evidence WHERE workspace_id = $1 AND display_value LIKE 'Line one%'`, [ws],
      );
      expect(evid[0]?.display_value).toMatch(/Line one\s+line two/);
    });
  });
});
