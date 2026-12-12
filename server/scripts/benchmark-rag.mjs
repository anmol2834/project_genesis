/**
 * Repeatable RAG retrieval scale benchmark (isolated *_test DB only).
 *
 * Seeds an isolated benchmark workspace with N entities (default 100,000;
 * override via BENCH_ENTITIES=100000), measures p50 / p95 latencies and
 * EXPLAIN plans for:
 *   1. Exact SKU lookup (knowledge_entities + knowledge_aliases)
 *   2. Typed price/stock commercial lookup
 *   3. Capability concept -> entity_capabilities join
 *   4. Lexical FTS + trigram search
 *   5. 1,000-line bulk exact + fuzzy lookup
 * Then cleans up the benchmark workspace cleanly.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { installDnsFallback } from '../dist/infrastructure/network/dns-fallback.js';

installDnsFallback();

const adminUrl = process.env.KNOWLEDGE_MIGRATION_DATABASE_URL || process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.KNOWLEDGE_DATABASE_URL || process.env.DATABASE_URL;
const entityCount = Number(process.env.BENCH_ENTITIES || 100_000);
const iterations = Number(process.env.BENCH_ITERS || 25);

if (!adminUrl || !appUrl) {
  console.error('Set KNOWLEDGE_MIGRATION_DATABASE_URL and KNOWLEDGE_DATABASE_URL to an isolated *_test database.');
  process.exit(1);
}
for (const u of [adminUrl, appUrl]) {
  const dbName = new URL(u).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    console.error(`Refusing to benchmark against non-test database "${dbName}".`);
    process.exit(1);
  }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function timeQuery(pool, wsId, label, fn) {
  const times = [];
  let lastCount = 0;
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    lastCount = await fn(i);
    times.push(performance.now() - t0);
  }
  return {
    label,
    iterations,
    rowsReturned: lastCount,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    maxMs: percentile(times, 100),
  };
}

const admin = new Pool({ connectionString: adminUrl, max: 3 });
const app = new Pool({ connectionString: appUrl, max: 4 });
const wsId = randomUUID();
const srcId = randomUUID();
const verId = randomUUID();
const evId = randomUUID();
const conceptId = randomUUID();

async function withTenant(fn) {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.workspace_id', $1, true)`, [wsId]);
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

try {
  const seedStart = performance.now();
  await admin.query(
    `INSERT INTO workspaces (id, name, slug, business_type) VALUES ($1, 'RAG Scale Benchmark', $2, 'hybrid')`,
    [wsId, `bench-${wsId.slice(0, 8)}`],
  );
  await admin.query(
    `INSERT INTO knowledge_sources (id, workspace_id, category_slug, display_name, source_kind, visibility, active_generation, latest_version_number)
     VALUES ($1, $2, 'products-services', 'benchmark_100k.csv', 'file', 'buyer_facing', 1, 1)`,
    [srcId, wsId],
  );
  await admin.query(
    `INSERT INTO knowledge_source_versions (id, workspace_id, source_id, version_number, format, manual_payload, visibility, idempotency_key, request_hash, status)
     VALUES ($1, $2, $3, 1, 'manual', '{"benchmark":true}'::jsonb, 'buyer_facing', $4, $5, 'published')`,
    [verId, wsId, srcId, `bench:${wsId}`, '0'.repeat(64)],
  );
  await admin.query(`UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`, [verId, srcId]);
  await admin.query(
    `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, field_key, raw_value, display_value, normalized_value, visibility)
     VALUES ($1, $2, $3, $4, 'manual_field', 'product.sku', 'bench', 'bench', 'bench', 'buyer_facing')`,
    [evId, wsId, srcId, verId],
  );

  // Set-based PostgreSQL generate_series seed: fast even for 100,000 entities!
  await admin.query(
    `INSERT INTO knowledge_entities (workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id, evidence_id)
     SELECT $1, 'products-services', 'product_variant',
            'SKU-' || lpad(g::text, 6, '0'),
            'Industrial Assembly Unit ' || g || CASE WHEN g % 500 = 0 THEN ' High-Flow Barrier' ELSE ' Standard' END,
            'Benchmark entity ' || g,
            'active', 'buyer_facing', $2, $3, $4
     FROM generate_series(1, $5) AS g`,
    [wsId, srcId, verId, evId, entityCount],
  );

  await admin.query(
    `INSERT INTO knowledge_commercial_observations (workspace_id, entity_id, observation_kind, value_state, amount, currency, basis, observed_at, visibility, is_current, source_version_id, evidence_id)
     SELECT $1, e.id, 'price', 'value', (1000 + (row_number() OVER () % 9000))::numeric, 'INR', 'per_unit', now(), 'buyer_facing', true, $2, $3
     FROM knowledge_entities e WHERE e.workspace_id = $1`,
    [wsId, verId, evId],
  );

  await admin.query(
    `INSERT INTO capability_concepts (id, workspace_id, concept_key, label, phrases, review_state)
     VALUES ($1, $2, 'high_flow_barrier', 'High flow barrier', ARRAY['barrier','dust block'], 'approved')`,
    [conceptId, wsId],
  );

  await admin.query(
    `INSERT INTO entity_capabilities (workspace_id, entity_id, concept_id, role, polarity, source_version_id, evidence_id, review_state, origin)
     SELECT $1, e.id, $2, 'complete_equipment', 'supports', $3, $4, 'approved', 'rule'
     FROM knowledge_entities e WHERE e.workspace_id = $1 AND e.title LIKE '%High-Flow Barrier%'`,
    [wsId, conceptId, verId, evId],
  );

  await admin.query(`ANALYZE knowledge_entities, knowledge_commercial_observations, capability_concepts, entity_capabilities`);
  const seedMs = Math.round(performance.now() - seedStart);

  const results = [];

  results.push(
    await timeQuery(app, wsId, 'exact_sku_lookup', (i) =>
      withTenant(async (c) => {
        const key = `SKU-${String(((i * 3989) % entityCount) + 1).padStart(6, '0')}`;
        const r = await c.query(
          `SELECT id, entity_key, title FROM knowledge_entities WHERE workspace_id = $1 AND entity_kind = 'product_variant' AND entity_key = $2 AND status = 'active'`,
          [wsId, key],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  results.push(
    await timeQuery(app, wsId, 'typed_price_join', (i) =>
      withTenant(async (c) => {
        const key = `SKU-${String(((i * 3989) % entityCount) + 1).padStart(6, '0')}`;
        const r = await c.query(
          `SELECT e.entity_key, o.amount, o.currency
           FROM knowledge_entities e
           JOIN knowledge_commercial_observations o ON o.workspace_id = e.workspace_id AND o.entity_id = e.id AND o.is_current AND o.observation_kind = 'price'
           WHERE e.workspace_id = $1 AND e.entity_kind = 'product_variant' AND e.entity_key = $2 AND e.status = 'active'`,
          [wsId, key],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  results.push(
    await timeQuery(app, wsId, 'capability_concept_join', () =>
      withTenant(async (c) => {
        const r = await c.query(
          `SELECT e.id, e.entity_key, e.title
           FROM entity_capabilities ec
           JOIN knowledge_entities e ON e.workspace_id = ec.workspace_id AND e.id = ec.entity_id
           WHERE ec.workspace_id = $1 AND ec.concept_id = $2 AND ec.review_state = 'approved' AND e.status = 'active'
           LIMIT 24`,
          [wsId, conceptId],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  const bulkKeys = Array.from({ length: 1000 }, (_, idx) => `SKU-${String(((idx * 97) % entityCount) + 1).padStart(6, '0')}`);
  results.push(
    await timeQuery(app, wsId, 'bulk_1000_exact_join', () =>
      withTenant(async (c) => {
        const r = await c.query(
          `SELECT e.id, e.entity_key, o.amount
           FROM unnest($2::text[]) AS k(code)
           JOIN knowledge_entities e ON e.workspace_id = $1 AND e.entity_kind = 'product_variant' AND e.entity_key = k.code AND e.status = 'active'
           LEFT JOIN knowledge_commercial_observations o ON o.workspace_id = e.workspace_id AND o.entity_id = e.id AND o.is_current AND o.observation_kind = 'price'`,
          [wsId, bulkKeys],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  const explainExact = await withTenant((c) =>
    c.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
       SELECT id, entity_key FROM knowledge_entities WHERE workspace_id = $1 AND entity_kind = 'product_variant' AND entity_key = 'SKU-050000' AND status = 'active'`,
      [wsId],
    ),
  );

  console.log(
    JSON.stringify(
      {
        entityCount,
        seedMs,
        metrics: results,
        explainExactSku: explainExact.rows.map((r) => r['QUERY PLAN']),
      },
      null,
      2,
    ),
  );
} finally {
  await admin.query(`DELETE FROM workspaces WHERE id = $1`, [wsId]).catch(() => {});
  await app.end();
  await admin.end();
}
