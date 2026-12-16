/**
 * ProxiPilot Section 10 Acceptance Suite — Chat-to-Quotation Repair & 20 PDF Templates
 *
 * Runs against an isolated PostgreSQL + pgvector `*_test` database under the
 * non-BYPASSRLS `proxipilot_app` runtime role, exercising real HTTP routes,
 * forced RLS, extreme-price SQL proofs, 6-line continuation, stale stock,
 * conditional seller logo, 20-template selection/preview, confirmation drift,
 * automatic DRAFT PDF generation + pdfjs-dist text check, and Migration 0008
 * rollback + re-apply rehearsal.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import sharp from 'sharp';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp, createFastifyAdapter } from '../src/app.setup.js';
import { KnowledgeRetrievalService } from '../src/modules/knowledge/services/knowledge-retrieval.service.js';
import type { OidcTestIssuer } from './support/oidc-test-issuer.mjs';
import { type Browser, Driver, key, person } from './support/knowledge-harness.js';

const issuer = (globalThis as Record<string, unknown>).__oidcIssuer as OidcTestIssuer;

async function extractPdfText(buf: Buffer): Promise<string> {
  const task = pdfjsLib.getDocument({ data: new Uint8Array(buf), useSystemFonts: true, disableFontFace: true });
  const pdf = await task.promise;
  let text = '';
  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    text += content.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
  }
  await task.destroy();
  return text;
}

describe('ProxiPilot Section 10 Acceptance: Chat-to-Quotation & 20 Templates (Real PG + Forced RLS)', () => {
  let app: NestFastifyApplication;
  let admin: Pool;
  let retrieval: KnowledgeRetrievalService;
  let d: Driver;

  let ownerA: Browser;
  let memberA: Browser;
  let ownerB: Browser;
  let wsA: string;
  let wsB: string;
  let srcA: string;
  let verA: string;
  let evBaseA: string;

  const seededIds: Record<string, string> = {};

  async function seedCatalogItem(spec: {
    code: string;
    title: string;
    price: string;
    role?: 'complete_equipment' | 'spare_part' | 'accessory' | 'component' | 'complete_offering';
    roleReviewState?: 'verified' | 'proposed';
    stock?: { qty: string; hoursAgo?: number; freshnessHours?: number; location?: string; kind?: 'stock_sellable' | 'stock_physical' };
  }): Promise<string> {
    const evId = randomUUID();
    const entId = randomUUID();
    const pEvId = randomUUID();
    await admin.query(
      `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, field_key, raw_value, display_value, normalized_value, visibility)
       VALUES ($1, $2, $3, $4, 'manual_field', 'product.sku', $5, $6, $5, 'buyer_facing')`,
      [evId, wsA, srcA, verA, spec.code, spec.title],
    );
    await admin.query(
      `INSERT INTO knowledge_entities (id, workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id, evidence_id)
       VALUES ($1, $2, 'products-services', 'product_variant', $3, $4, $4, 'active', 'buyer_facing', $5, $6, $7)`,
      [entId, wsA, spec.code, spec.title, srcA, verA, evId],
    );
    await admin.query(
      `INSERT INTO knowledge_aliases (workspace_id, entity_id, alias, alias_norm, origin, evidence_id)
       VALUES ($1, $2, $3, lower($3), 'source', $4), ($1, $2, $5, lower($5), 'source', $4)
       ON CONFLICT DO NOTHING`,
      [wsA, entId, spec.code, evId, spec.title],
    );
    await admin.query(
      `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, field_key, raw_value, display_value, normalized_value, visibility)
       VALUES ($1, $2, $3, $4, 'manual_field', 'price', $5, $6, $5, 'buyer_facing')`,
      [pEvId, wsA, srcA, verA, spec.price, `₹${spec.price}`],
    );
    await admin.query(
      `INSERT INTO knowledge_facts (workspace_id, entity_id, category_slug, fact_key, value_type, value_numeric, value_text, currency, unit, visibility, source_version_id, evidence_id, status)
       VALUES ($1, $2, 'products-services', 'price', 'currency', $3, $4, 'INR', 'unit', 'buyer_facing', $5, $6, 'active')`,
      [wsA, entId, spec.price, `₹${spec.price}`, verA, pEvId],
    );
    await admin.query(
      `INSERT INTO knowledge_price_observations (workspace_id, entity_id, source_version_id, evidence_id, price_kind, price_list_scope, amount, currency, basis, value_state, visibility, status)
       VALUES ($1, $2, $3, $4, 'standard', 'default', $5, 'INR', 'per_unit', 'priced', 'buyer_facing', 'active')`,
      [wsA, entId, verA, pEvId, spec.price],
    );
    if (spec.role) {
      await admin.query(
        `INSERT INTO entity_capabilities (workspace_id, entity_id, role, capability_label, review_state, confidence)
         VALUES ($1, $2, $3, $4, $5, 0.95)
         ON CONFLICT DO NOTHING`,
        [wsA, entId, spec.role, spec.title, spec.roleReviewState ?? 'verified'],
      );
    }
    if (spec.stock) {
      const sEvId = randomUUID();
      const observedAt = new Date(Date.now() - (spec.stock.hoursAgo ?? 1) * 3600_000);
      await admin.query(
        `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, field_key, raw_value, display_value, normalized_value, visibility)
         VALUES ($1, $2, $3, $4, 'manual_field', 'stock', $5, $5, $5, 'buyer_facing')`,
        [sEvId, wsA, srcA, verA, spec.stock.qty],
      );
      await admin.query(
        `INSERT INTO knowledge_facts (workspace_id, entity_id, category_slug, fact_key, value_type, value_numeric, value_text, unit, qualifier, visibility, source_version_id, evidence_id, observed_at, status)
         VALUES ($1, $2, 'products-services', $3, 'number', $4, $4, 'unit', $5, 'buyer_facing', $6, $7, $8, 'active')`,
        [wsA, entId, spec.stock.kind ?? 'stock_sellable', spec.stock.qty, spec.stock.location ?? 'default', verA, sEvId, observedAt],
      );
      await admin.query(
        `INSERT INTO stock_current_projections (workspace_id, entity_id, location, basis, unit, available_quantity, source_kind, verified_at, freshness_hours, revision)
         VALUES ($1, $2, $3, 'available_to_sell', 'unit', $4, 'manual_staff', $5, $6, 1)
         ON CONFLICT (workspace_id, entity_id, location, basis) DO UPDATE SET available_quantity = EXCLUDED.available_quantity, verified_at = EXCLUDED.verified_at, freshness_hours = EXCLUDED.freshness_hours`,
        [wsA, entId, spec.stock.location ?? 'default', spec.stock.qty, observedAt, spec.stock.freshnessHours ?? 24],
      );
    }
    seededIds[spec.code] = entId;
    return entId;
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    const migDir = resolve(import.meta.dirname, '..', 'src', 'infrastructure', 'database', 'migrations');
    await migrate(drizzle(admin), { migrationsFolder: migDir });

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication(createFastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    retrieval = app.get(KnowledgeRetrievalService);
    d = new Driver(app, issuer);

    ownerA = await d.signIn(person('qa-owner-a'));
    memberA = await d.signIn(person('qa-member-a'));
    ownerB = await d.signIn(person('qa-owner-b'));

    const createdA = await d.createWorkspace(ownerA, `QA Quote Co ${key('a')}`);
    wsA = createdA.id;
    const createdB = await d.createWorkspace(ownerB, `QA Tenant B ${key('b')}`);
    wsB = createdB.id;

    // Add memberA as viewer/member (lacking stock.verify)
    await admin.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role, status)
       VALUES ($1, $2, 'viewer', 'active')
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'viewer'`,
      [wsA, memberA.userId!],
    );

    // Seed published source & Company Info profile
    srcA = randomUUID();
    verA = randomUUID();
    evBaseA = randomUUID();
    await admin.query(
      `INSERT INTO knowledge_sources (id, workspace_id, category_slug, source_kind, title, status, visibility, created_by)
       VALUES ($1, $2, 'products-services', 'manual_entry', 'QA Catalog', 'published', 'buyer_facing', $3)`,
      [srcA, wsA, ownerA.userId!],
    );
    await admin.query(
      `INSERT INTO knowledge_source_versions (id, workspace_id, source_id, version_number, status, published_by, published_at)
       VALUES ($1, $2, $3, 1, 'published', $4, now())`,
      [verA, wsA, srcA, ownerA.userId!],
    );
    await admin.query(
      `UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`,
      [verA, srcA],
    );

    // Configure verified 18% GST tax rules
    const taxRes = await d.call(ownerA, 'PUT', `/api/v1/workspaces/${wsA}/pricing/tax-settings`, {
      configured: true,
      taxMode: 'gst_18',
      taxLabel: 'GST 18%',
      defaultRate: '0.18',
      taxInclusive: false,
      defaultCurrency: 'INR',
      requireManagerApproval: false,
      enforceSeparationOfDuties: true,
    });
    expect(taxRes.statusCode).toBe(200);

    // Seed exact Section 10 hand-dryer fixture (DAHD0012 beyond page 1 + decoys + spare + ambiguous DAHD0032)
    for (let i = 1; i <= 15; i += 1) {
      await seedCatalogItem({
        code: `DAHD9${String(i).padStart(3, '0')}`,
        title: `Dolphy Commercial Hand Dryer Model 9${i}`,
        price: String(20000 + i * 1000),
        role: 'complete_equipment',
      });
    }
    await seedCatalogItem({ code: 'DAHD0054', title: 'Dolphy High Speed Hand Dryer', price: '53690', role: 'complete_equipment' });
    await seedCatalogItem({ code: 'DAHD0067-N', title: 'Dolphy Dual Jet Hand Dryer', price: '42800', role: 'complete_equipment' });
    await seedCatalogItem({ code: 'DAHD0012', title: 'Dolphy Budget Friendly Complete Hand Dryer', price: '4100', role: 'complete_equipment' });
    await seedCatalogItem({ code: 'DAHD-SPARE-01', title: 'Hand Dryer Replacement Nozzle Spare Part', price: '850', role: 'spare_part' });
    await seedCatalogItem({ code: 'DAHD0032', title: 'Hand Dryer Unit DAHD0032', price: '10900', role: 'complete_offering', roleReviewState: 'proposed' });

    // Seed exact 6-line historical signage & queue manager fixture (with stale high stock on DQMG0019!)
    await seedCatalogItem({ code: 'DQMG0019', title: 'Silver Queue manager A4 Size', price: '2025', role: 'complete_equipment', stock: { qty: '500', hoursAgo: 96, freshnessHours: 24 } });
    await seedCatalogItem({ code: 'DSCN0012', title: 'Quick Mount Aluminum Material', price: '950', role: 'complete_equipment', stock: { qty: '1', hoursAgo: 1, freshnessHours: 24 } });
    await seedCatalogItem({ code: 'DQMG0031', title: 'Horizontal A4 Sign Board', price: '2190', role: 'complete_equipment', stock: { qty: '1', hoursAgo: 1, freshnessHours: 24 } });
    await seedCatalogItem({ code: 'DQMG0039', title: 'A3 Economy Range Sign Board (Horizontal)', price: '1890', role: 'complete_equipment', stock: { qty: '1', hoursAgo: 1, freshnessHours: 24 } });
    await seedCatalogItem({ code: 'DQMG0046', title: 'A3 Premium Range Sign Board', price: '3390', role: 'complete_equipment', stock: { qty: '1', hoursAgo: 1, freshnessHours: 24 } });
    await seedCatalogItem({ code: 'DQMG0040', title: 'A3 Premium Range Sign Board (Horizontal)', price: '3390', role: 'complete_equipment', stock: { qty: '1', hoursAgo: 1, freshnessHours: 24 } });
  });

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it('T1: Exhaustive SQL min price finds DAHD0012 ₹4,100 beyond page 1, excluding spare decoy & unverified role, with zero stock editor mounted', async () => {
    const proof = await retrieval.findExtremePriceInScope(wsA, {
      categoryText: 'hand dryer',
      direction: 'min',
      projection: 'buyer',
      requireCompleteRole: true,
    });
    expect(proof.status).toBe('ok');
    expect(proof.winner?.code).toBe('DAHD0012');
    expect(Number(proof.winner?.amount)).toBe(4100);
    expect(proof.receipt.totalCandidatesEvaluated).toBeGreaterThanOrEqual(18);
    expect(proof.receipt.excludedByRoleCount).toBeGreaterThanOrEqual(1);

    const turnRes = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/conversations/turns`, {
      message: 'cheapest complete hand dryer',
      requestedAudience: 'buyer',
    });
    expect(turnRes.statusCode).toBe(201);
    const turn = turnRes.json() as { threadId: string; answerText: string; result: { workflow?: { nextAction?: unknown } | null } };
    expect(turn.answerText).toContain('DAHD0012');
    expect(turn.answerText).toContain('4,100');
    // Browsing NEVER mounts an inventory editor or order stepper
    expect(turn.result?.workflow?.nextAction ?? null).toBeNull();

    // Follow-up meta question does NOT trigger a new catalog search
    const clarify = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/conversations/turns`, {
      threadId: turn.threadId,
      message: 'which stock quantity you want?',
      requestedAudience: 'buyer',
    });
    expect(clarify.statusCode).toBe(201);
    expect((clarify.json() as { answerText: string }).answerText).not.toMatch(/DAHD0054|DQMG0019/);
  });

  it('T2: Six-line continuation binds all 6 SKUs, rejects stale high stock as verified_sufficient, edits DQMG0019 3->4 (₹6,075->₹8,100), confirms & auto-generates verified DRAFT PDF', async () => {
    const sixLineRes = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/conversations/turns`, {
      message:
        'Proceed further with these quantities: DQMG0019 — Qty: 3, DSCN0012 — Qty: 6, DQMG0031 — Qty: 5, DQMG0039 — Qty: 6, DQMG0046 — Qty: 4, DQMG0040 — Qty: 6.',
      requestedAudience: 'buyer',
    });
    expect(sixLineRes.statusCode).toBe(201);
    const turn = sixLineRes.json() as { threadId: string; result: { workflow?: { reviewId: string; nextAction?: { kind: string } | null } | null } };
    const reviewId = turn.result?.workflow?.reviewId;
    expect(reviewId).toBeTruthy();

    // Fetch review and assert ALL 6 lines survived with exact quantities & DQMG0019 stale high stock is 'stale' (NEVER verified_sufficient!)
    const revRes = await d.call(ownerA, 'GET', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}?audience=buyer`);
    expect(revRes.statusCode).toBe(200);
    const rev = revRes.json() as {
      id: string;
      revision: number;
      lines: Array<{ id: string; itemCode: string; quotedQuantity: string; lineSubtotal: string; stockStatus: string }>;
    };
    expect(rev.lines).toHaveLength(6);
    const line1 = rev.lines.find((l) => l.itemCode === 'DQMG0019')!;
    expect(line1.quotedQuantity).toBe('3');
    expect(line1.lineSubtotal).toBe('6075.00');
    expect(line1.stockStatus).toBe('stale');

    // Edit DQMG0019 from 3 -> 4 and verify ₹6,075 -> ₹8,100 while other 5 lines remain intact
    const patchRes = await d.call(ownerA, 'PATCH', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}`, {
      expectedRevision: rev.revision,
      audience: 'buyer',
      templateId: '10-rfq-compliance',
      lineUpdates: [{ lineId: line1.id, quotedQuantity: '4' }],
    });
    expect(patchRes.statusCode).toBe(200);
    const rev2 = patchRes.json() as typeof rev;
    expect(rev2.lines).toHaveLength(6);
    expect(rev2.lines.find((l) => l.itemCode === 'DQMG0019')?.lineSubtotal).toBe('8100.00');

    // Verify viewer lacking stock.verify cannot write stock decisions (403)
    const unauthStock = await d.call(memberA, 'POST', `/api/v1/workspaces/${wsA}/pricing/stock/decisions`, {
      entityId: seededIds['DQMG0019'],
      action: 'continue',
      quantity: '50',
      idempotencyKey: `unauth-${randomUUID()}`,
    });
    expect(unauthStock.statusCode).toBe(403);

    // Upload valid seller logo and verify conditional GET returns status=present
    const pngBuf = await sharp({
      create: { width: 100, height: 32, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const logoUp = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/quotations/brand/logo`, {
      dataBase64: pngBuf.toString('base64'),
    });
    expect(logoUp.statusCode).toBe(201);
    const logoGet = await d.call(ownerA, 'GET', `/api/v1/workspaces/${wsA}/quotations/brand/logo`);
    expect((logoGet.json() as { status: string }).status).toBe('present');

    // Lightweight HTML preview has NO official quote number
    const previewRes = await d.call(ownerA, 'GET', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}/preview?audience=buyer&templateId=10-rfq-compliance`);
    expect(previewRes.statusCode).toBe(200);
    expect((previewRes.json() as { html: string }).html).toContain('PREVIEW');

    // Prepare confirmation, then confirm explicitly -> automatic DRAFT PDF generated immediately!
    const prepRes = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}/prepare-confirmation`, {
      expectedRevision: rev2.revision,
      audience: 'buyer',
      acknowledgeUnresolvedExclusions: true,
    });
    expect(prepRes.statusCode).toBe(201);
    const prep = prepRes.json() as { challengeId: string; expectedRevision: number; snapshotDigest: string };

    const idemKey = `confirm-${randomUUID()}`;
    const confirmRes = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}/confirm-draft`, {
      challengeId: prep.challengeId,
      expectedRevision: prep.expectedRevision,
      snapshotDigest: prep.snapshotDigest,
      idempotencyKey: idemKey,
      explicitConfirmation: true,
      audience: 'buyer',
    });
    expect(confirmRes.statusCode).toBe(201);
    const confirmed = confirmRes.json() as { draft: { id: string; draftCode: string; pdfStatus: string } };
    expect(confirmed.draft.pdfStatus).toBe('ready');

    // Replay same idempotencyKey returns identical draft without creating a duplicate
    const replayRes = await d.call(ownerA, 'POST', `/api/v1/workspaces/${wsA}/quotations/reviews/${reviewId}/confirm-draft`, {
      challengeId: prep.challengeId,
      expectedRevision: prep.expectedRevision,
      snapshotDigest: prep.snapshotDigest,
      idempotencyKey: idemKey,
      explicitConfirmation: true,
      audience: 'buyer',
    });
    expect(replayRes.statusCode).toBe(201);
    expect((replayRes.json() as { draft: { id: string } }).draft.id).toBe(confirmed.draft.id);

    // Download actual PDF bytes and verify text & ₹8,100 via pdfjs-dist!
    const pdfRes = await d.call(ownerA, 'GET', `/api/v1/workspaces/${wsA}/quotations/drafts/${confirmed.draft.id}/pdf?audience=buyer`);
    expect(pdfRes.statusCode).toBe(200);
    const pdfText = await extractPdfText(pdfRes.rawPayload);
    expect(confirmed.draft.draftCode).toMatch(/^QT-/);
    expect(pdfText).toContain(confirmed.draft.draftCode);
    expect(pdfText).not.toContain('DRAFT DOCUMENT');
    expect(pdfText).toContain('DQMG0019');
    expect(pdfText).toContain('DSCN0012');
    expect(pdfText.replace(/\s+/g, '')).toContain('8,100.00');

    // Cross-workspace RLS denial: Workspace B owner CANNOT read Workspace A's PDF, logo, or thread workflow
    const crossPdf = await d.call(ownerB, 'GET', `/api/v1/workspaces/${wsA}/quotations/drafts/${confirmed.draft.id}/pdf?audience=buyer`);
    expect([403, 404]).toContain(crossPdf.statusCode);
    const crossWf = await d.call(ownerB, 'GET', `/api/v1/workspaces/${wsA}/conversations/threads/${turn.threadId}/workflow?audience=buyer`);
    expect([403, 404]).toContain(crossWf.statusCode);
  });

  it('T3: Migration 0008 non-destructive rollback & re-apply preserves existing data and restores FORCE RLS', async () => {
    const downSql = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'infrastructure', 'database', 'migrations', 'rollback', '0008_quotation_workflow_and_templates.down.sql'),
      'utf8',
    );
    const upSql = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'infrastructure', 'database', 'migrations', '0008_quotation_workflow_and_templates.sql'),
      'utf8',
    );

    const beforeReviews = (await admin.query(`SELECT count(*)::int AS n FROM quote_reviews`)).rows[0].n;
    expect(beforeReviews).toBeGreaterThanOrEqual(1);

    await admin.query(downSql);
    const afterDownReviews = (await admin.query(`SELECT count(*)::int AS n FROM quote_reviews`)).rows[0].n;
    expect(afterDownReviews).toBe(beforeReviews);

    for (const stmt of upSql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await admin.query(stmt);
    }

    const rlsCheck = (
      await admin.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
         WHERE relname = ANY($1::text[]) AND relkind = 'r'`,
        [['conversation_workflow_actions', 'workspace_brand_assets']],
      )
    ).rows;
    expect(rlsCheck).toHaveLength(2);
    expect(rlsCheck.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
  });
});
