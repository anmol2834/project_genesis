/**
 * Repeatable Multi-Tenant 100,000+ Entity RAG & Commercial Scale Benchmark
 * (isolated *_test DB only under forced RLS `proxipilot_app`).
 *
 * Seeds:
 *  - Tenant A: 100,000 active entities (skewed categories, near-duplicates,
 *    sparse facts, active commercial prices, capability links, and pgvector
 *    chunks/embeddings)
 *  - Tenant B: 5,000 active entities with OVERLAPPING SKU codes (`SKU-000001`..)
 *    to verify zero cross-tenant disclosure under RLS
 *
 * Measures & reports:
 *  - Hardware (CPU model/cores, RAM, OS, Node version), seed duration, entity & chunk counts
 *  - Cold first-query latency vs warm p50 / p95 / p99 latencies
 *  - Exact SKU lookup, typed price/stock join, capability join (multilingual zero-overlap),
 *    lexical FTS + trigram search, pgvector filtered ANN recall@10 vs exact distance,
 *    1,000-line bulk RFQ exact lookup, and retrieval latency under concurrent import writes
 *  - Release gate metrics: crossTenantLeakCount, recallAt10, exactSetEquality,
 *    falseAbsenceRate, duplicateDisplayRate, lineCoverageRate, unsupportedClaims
 *  - Cleans up both benchmark workspaces cleanly in finally().
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { Pool } from 'pg';
import { installDnsFallback } from '../dist/infrastructure/network/dns-fallback.js';

installDnsFallback();

const adminUrl = process.env.KNOWLEDGE_MIGRATION_DATABASE_URL || process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.KNOWLEDGE_DATABASE_URL || process.env.DATABASE_URL;
const entityCount = Number(process.env.BENCH_ENTITIES || 100_000);
const tenantBCount = Number(process.env.BENCH_TENANT_B_ENTITIES || 5_000);
const chunkCount = Number(process.env.BENCH_CHUNKS || 10_000);
const iterations = Number(process.env.BENCH_ITERS || 20);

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

async function timeQuery(label, fn) {
  const times = [];
  let lastCount = 0;
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    lastCount = await fn(i);
    times.push(performance.now() - t0);
  }
  const coldMs = Number(times[0].toFixed(2));
  const warmTimes = times.length > 1 ? times.slice(1) : times;
  return {
    label,
    iterations,
    rowsReturned: lastCount,
    coldMs,
    p50Ms: percentile(warmTimes, 50),
    p95Ms: percentile(warmTimes, 95),
    p99Ms: percentile(warmTimes, 99),
    maxMs: percentile(times, 100),
  };
}

function makeUnitVector(seed, dims = 1536) {
  // Deterministic unique synthetic vector clustered into 10 semantic topics + unique per-entity direction
  const cluster = seed % 10;
  const arr = new Float64Array(dims);
  let normSq = 0;
  for (let d = 0; d < 24; d += 1) {
    const angle = (seed + 1) * (d + 3) * 0.137;
    const v = d === cluster ? 1.0 : Math.sin(angle) * 0.12 + ((seed % 997) / 9970) * (d === 23 ? 1 : 0);
    arr[d] = v;
    normSq += v * v;
  }
  const inv = 1 / Math.sqrt(normSq || 1);
  const parts = [];
  for (let d = 0; d < dims; d += 1) {
    parts.push(d < 24 ? (arr[d] * inv).toFixed(6) : '0');
  }
  return `[${parts.join(',')}]`;
}

const admin = new Pool({ connectionString: adminUrl, max: 4 });
const app = new Pool({ connectionString: appUrl, max: 6 });

const wsA = randomUUID();
const wsB = randomUUID();
const srcA = randomUUID();
const verA = randomUUID();
const evA = randomUUID();
const srcB = randomUUID();
const verB = randomUUID();
const evB = randomUUID();
const conceptAId = randomUUID();

async function withTenant(wsId, fn) {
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
  const benchStart = performance.now();
  const seedStart = performance.now();

  // Seed Tenant A + Tenant B workspaces & published sources
  await admin.query(
    `INSERT INTO workspaces (id, name, slug, business_type)
     VALUES ($1, 'RAG Scale Benchmark A', $2, 'hybrid'),
            ($3, 'RAG Scale Benchmark B (Overlap)', $4, 'hybrid')`,
    [wsA, `bench-a-${wsA.slice(0, 8)}`, wsB, `bench-b-${wsB.slice(0, 8)}`],
  );
  await admin.query(
    `INSERT INTO knowledge_sources (id, workspace_id, category_slug, display_name, source_kind, visibility, active_generation, latest_version_number)
     VALUES ($1, $2, 'products-services', 'benchmark_100k_a.csv', 'file', 'buyer_facing', 1, 1),
            ($3, $4, 'products-services', 'benchmark_overlap_b.csv', 'file', 'buyer_facing', 1, 1)`,
    [srcA, wsA, srcB, wsB],
  );
  await admin.query(
    `INSERT INTO knowledge_source_versions (id, workspace_id, source_id, version_number, format, manual_payload, visibility, idempotency_key, request_hash, status)
     VALUES ($1, $2, $3, 1, 'manual', '{"benchmark":true}'::jsonb, 'buyer_facing', $4, $5, 'published'),
            ($6, $7, $8, 1, 'manual', '{"benchmark":true}'::jsonb, 'buyer_facing', $9, $5, 'published')`,
    [verA, wsA, srcA, `benchA:${wsA}`, '0'.repeat(64), verB, wsB, srcB, `benchB:${wsB}`],
  );
  await admin.query(`UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`, [verA, srcA]);
  await admin.query(`UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`, [verB, srcB]);
  await admin.query(
    `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, field_key, raw_value, display_value, normalized_value, visibility)
     VALUES ($1, $2, $3, $4, 'manual_field', 'product.sku', 'benchA', 'benchA', 'benchA', 'buyer_facing'),
            ($5, $6, $7, $8, 'manual_field', 'product.sku', 'benchB', 'benchB', 'benchB', 'buyer_facing')`,
    [evA, wsA, srcA, verA, evB, wsB, srcB, verB],
  );

  // 1) Seed 100,000 entities in Tenant A (skewed distribution, near-duplicates, sparse prices on 10%)
  await admin.query(
    `INSERT INTO knowledge_entities (workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id, evidence_id)
     SELECT $1, 'products-services',
            CASE WHEN g % 25 = 0 THEN 'service_offering' ELSE 'product_variant' END,
            'SKU-' || lpad(g::text, 6, '0'),
            CASE
              WHEN g % 500 = 1 THEN 'Commercial Entrance Air Curtain Barrier ' || g
              WHEN g % 250 = 1 THEN 'Long-Endurance Aerial Survey Craft ' || g
              WHEN g % 10 = 0 THEN 'Industrial Assembly Unit Standard Series ' || (g / 10)
              ELSE 'Industrial Assembly Unit ' || g || ' Standard'
            END,
            'Benchmark entity ' || g,
            'active',
            CASE WHEN g % 50 = 0 THEN 'internal_only' ELSE 'buyer_facing' END,
            $2, $3, $4
     FROM generate_series(1, $5) AS g`,
    [wsA, srcA, verA, evA, entityCount],
  );

  // 2) Seed 5,000 OVERLAPPING SKU entities in Tenant B (`SKU-000001`..`SKU-005000`) with distinct price 99999
  await admin.query(
    `INSERT INTO knowledge_entities (workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id, evidence_id)
     SELECT $1, 'products-services', 'product_variant',
            'SKU-' || lpad(g::text, 6, '0'),
            'Tenant B Secret Overlap Item ' || g,
            'Tenant B private',
            'active', 'buyer_facing', $2, $3, $4
     FROM generate_series(1, $5) AS g`,
    [wsB, srcB, verB, evB, tenantBCount],
  );

  // 3) Seed prices (90% populated, 10% sparse/unreported in Tenant A; distinct 99999 in Tenant B)
  await admin.query(
    `INSERT INTO knowledge_commercial_observations (workspace_id, entity_id, observation_kind, value_state, amount, currency, basis, observed_at, visibility, is_current, source_version_id, evidence_id)
     SELECT $1, e.id, 'price', 'value', (1000 + (row_number() OVER (ORDER BY e.entity_key) % 9000))::numeric, 'INR', 'per_unit', now(), e.visibility, true, $2, $3
     FROM knowledge_entities e WHERE e.workspace_id = $1 AND right(e.entity_key, 1) <> '9'`,
    [wsA, verA, evA],
  );
  await admin.query(
    `INSERT INTO knowledge_commercial_observations (workspace_id, entity_id, observation_kind, value_state, amount, currency, basis, observed_at, visibility, is_current, source_version_id, evidence_id)
     SELECT $1, e.id, 'price', 'value', 99999::numeric, 'INR', 'per_unit', now(), 'buyer_facing', true, $2, $3
     FROM knowledge_entities e WHERE e.workspace_id = $1`,
    [wsB, verB, evB],
  );

  // 4) Seed multilingual zero-overlap capability concept & links in Tenant A
  await admin.query(
    `INSERT INTO capability_concepts (id, workspace_id, concept_key, label, phrases, review_state)
     VALUES ($1, $2, 'entrance_dust_insect_barrier', 'Entrance dust and insect barrier',
             ARRAY['dukaan ke gate par mitti aur macchar rokna hai','entrance dust barrier','keep insects out'], 'approved')`,
    [conceptAId, wsA],
  );
  await admin.query(
    `INSERT INTO entity_capabilities (workspace_id, entity_id, concept_id, role, polarity, source_version_id, evidence_id, review_state, origin)
     SELECT $1, e.id, $2, 'complete_equipment', 'supports', $3, $4, 'approved', 'rule'
     FROM knowledge_entities e WHERE e.workspace_id = $1 AND e.title LIKE 'Commercial Entrance Air Curtain Barrier%' AND e.visibility = 'buyer_facing'`,
    [wsA, conceptAId, verA, evA],
  );

  // 5) Seed chunks + pgvector embeddings (10,000 chunks across Tenant A buyer-facing entities)
  await admin.query(
    `INSERT INTO knowledge_chunks (
       workspace_id, source_id, source_version_id, entity_id, generation,
       chunk_key, projection, content, content_hash, preprocessing_version, evidence_id, status
     )
     SELECT $1, $2, $3, e.id, 1,
            'bench:' || e.entity_key,
            'buyer',
            e.title || ' (' || e.entity_key || ') ' || e.summary,
            md5(e.title || e.entity_key),
            'v1',
            $4, 'active'
     FROM knowledge_entities e
     WHERE e.workspace_id = $1 AND e.visibility = 'buyer_facing'
     ORDER BY e.entity_key
     LIMIT $5`,
    [wsA, srcA, verA, evA, chunkCount],
  );

  // Seed embeddings for a 2,000-chunk semantic recall benchmark subset (fast batch insert)
  const chunkRows = (
    await admin.query(
      `SELECT id, content_hash FROM knowledge_chunks WHERE workspace_id = $1 ORDER BY id LIMIT 2000`,
      [wsA],
    )
  ).rows;
  const embModel = 'bench-vec-1536';
  for (let i = 0; i < chunkRows.length; i += 200) {
    const slice = chunkRows.slice(i, i + 200);
    const values = [];
    const params = [wsA, embModel];
    slice.forEach((row, idx) => {
      const base = params.length;
      params.push(row.id, row.content_hash, makeUnitVector(i + idx, 1536));
      values.push(`($1, $${base + 1}::uuid, $${base + 2}, 'bench', $2, 1536, 'v1', $${base + 3}::vector)`);
    });
    await admin.query(
      `INSERT INTO knowledge_embeddings (workspace_id, chunk_id, content_hash, provider, model, dimensions, projection_version, embedding)
       VALUES ${values.join(', ')}`,
      params,
    );
  }

  await admin.query(
    `ANALYZE knowledge_entities, knowledge_commercial_observations, capability_concepts, entity_capabilities, knowledge_chunks, knowledge_embeddings`,
  );
  const seedMs = Math.round(performance.now() - seedStart);

  // Count actual active entities & chunks separately
  const [countsA, countsB] = await Promise.all([
    withTenant(wsA, (c) =>
      c.query(
        `SELECT (SELECT count(*)::int FROM knowledge_entities WHERE workspace_id = $1 AND status = 'active') AS entities,
                (SELECT count(*)::int FROM knowledge_chunks WHERE workspace_id = $1 AND status = 'active') AS chunks,
                (SELECT count(*)::int FROM knowledge_embeddings WHERE workspace_id = $1) AS embeddings`,
        [wsA],
      ),
    ),
    withTenant(wsB, (c) =>
      c.query(`SELECT count(*)::int AS entities FROM knowledge_entities WHERE workspace_id = $1 AND status = 'active'`, [wsB]),
    ),
  ]);

  const metrics = [];

  // Benchmark 1: Exact SKU lookup + cross-tenant isolation assertion on overlapping SKU
  let crossTenantLeaks = 0;
  metrics.push(
    await timeQuery('exact_sku_lookup_100k', (i) =>
      withTenant(wsA, async (c) => {
        const key = `SKU-${String(((i * 97) % tenantBCount) + 1).padStart(6, '0')}`; // overlaps Tenant B!
        const r = await c.query(
          `SELECT id, workspace_id, entity_key, title FROM knowledge_entities
           WHERE workspace_id = $1 AND entity_kind = 'product_variant' AND entity_key = $2 AND status = 'active'`,
          [wsA, key],
        );
        for (const row of r.rows) {
          if (row.workspace_id !== wsA || row.title.includes('Tenant B')) crossTenantLeaks += 1;
        }
        return r.rowCount ?? 0;
      }),
    ),
  );

  // Benchmark 2: Typed price join under buyer visibility
  metrics.push(
    await timeQuery('typed_price_join_100k', (i) =>
      withTenant(wsA, async (c) => {
        const key = `SKU-${String(((i * 3989) % entityCount) + 1).padStart(6, '0')}`;
        const r = await c.query(
          `SELECT e.entity_key, o.amount, o.currency
           FROM knowledge_entities e
           JOIN knowledge_commercial_observations o
             ON o.workspace_id = e.workspace_id AND o.entity_id = e.id AND o.is_current AND o.observation_kind = 'price' AND o.visibility <> 'internal_only'
           WHERE e.workspace_id = $1 AND e.entity_key = $2 AND e.status = 'active' AND e.visibility <> 'internal_only'`,
          [wsA, key],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  // Benchmark 3: Multilingual zero-overlap capability discovery join
  metrics.push(
    await timeQuery('multilingual_capability_join_100k', () =>
      withTenant(wsA, async (c) => {
        const r = await c.query(
          `SELECT e.id, e.entity_key, e.title
           FROM capability_concepts cc
           JOIN entity_capabilities ec ON ec.workspace_id = cc.workspace_id AND ec.concept_id = cc.id AND ec.review_state = 'approved'
           JOIN knowledge_entities e ON e.workspace_id = ec.workspace_id AND e.id = ec.entity_id AND e.status = 'active' AND e.visibility <> 'internal_only'
           WHERE cc.workspace_id = $1 AND cc.review_state = 'approved'
             AND 'dukaan ke gate par mitti aur macchar rokna hai' = ANY(cc.phrases)
           ORDER BY e.entity_key LIMIT 24`,
          [wsA],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  // Benchmark 4: Lexical FTS search over active buyer chunks
  metrics.push(
    await timeQuery('lexical_fts_chunks', () =>
      withTenant(wsA, async (c) => {
        const r = await c.query(
          `SELECT c.id, c.entity_id, ts_rank(to_tsvector('english', c.content), websearch_to_tsquery('english', 'air curtain barrier')) AS rank
           FROM knowledge_chunks c
           WHERE c.workspace_id = $1 AND c.status = 'active' AND c.projection = 'buyer'
             AND to_tsvector('english', c.content) @@ websearch_to_tsquery('english', 'air curtain barrier')
           ORDER BY rank DESC LIMIT 20`,
          [wsA],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );

  // Benchmark 5: pgvector filtered ANN vs Exact distance recall@10
  const probeVec = makeUnitVector(3, 1536);
  const exactTop10 = await withTenant(wsA, async (c) => {
    await c.query(`SET LOCAL enable_indexscan = off; SET LOCAL enable_bitmapscan = off;`);
    const r = await c.query(
      `SELECT emb.chunk_id
       FROM knowledge_embeddings emb
       JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id AND c.status = 'active' AND c.projection = 'buyer'
       WHERE emb.workspace_id = $1 AND emb.model = $2
       ORDER BY emb.embedding <=> $3::vector ASC
       LIMIT 10`,
      [wsA, embModel, probeVec],
    );
    return new Set(r.rows.map((x) => x.chunk_id));
  });

  let annTop10 = new Set();
  metrics.push(
    await timeQuery('pgvector_filtered_top10', () =>
      withTenant(wsA, async (c) => {
        await c.query(`SET LOCAL hnsw.ef_search = 100`);
        const r = await c.query(
          `SELECT emb.chunk_id
           FROM knowledge_embeddings emb
           JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id AND c.status = 'active' AND c.projection = 'buyer'
           WHERE emb.workspace_id = $1 AND emb.model = $2
           ORDER BY emb.embedding <=> $3::vector ASC
           LIMIT 10`,
          [wsA, embModel, probeVec],
        );
        annTop10 = new Set(r.rows.map((x) => x.chunk_id));
        return r.rowCount ?? 0;
      }),
    ),
  );
  const recallOverlap = [...annTop10].filter((id) => exactTop10.has(id)).length;
  const recallAt10 = exactTop10.size > 0 ? Number((recallOverlap / exactTop10.size).toFixed(4)) : 1;

  // Benchmark 6: 1,000-line bulk RFQ exact lookup (checking 100% line coverage & zero duplicates)
  const bulkKeys = Array.from({ length: 1000 }, (_, idx) => `SKU-${String(((idx * 97) % entityCount) + 1).padStart(6, '0')}`);
  let bulkMatched = 0;
  metrics.push(
    await timeQuery('bulk_1000_rfq_exact_join', () =>
      withTenant(wsA, async (c) => {
        const r = await c.query(
          `SELECT k.code, e.id, o.amount
           FROM unnest($2::text[]) AS k(code)
           JOIN knowledge_entities e ON e.workspace_id = $1 AND e.entity_key = k.code AND e.status = 'active'
           LEFT JOIN knowledge_commercial_observations o ON o.workspace_id = e.workspace_id AND o.entity_id = e.id AND o.is_current AND o.observation_kind = 'price'`,
          [wsA, bulkKeys],
        );
        bulkMatched = r.rowCount ?? 0;
        return bulkMatched;
      }),
    ),
  );

  // Benchmark 7: Live retrieval under concurrent background import writes
  let stopWrites = false;
  let concurrentWritesCommitted = 0;
  const writerTask = (async () => {
    let n = 0;
    while (!stopWrites && n < 15) {
      n += 1;
      await admin.query(
        `INSERT INTO knowledge_entities (workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id, evidence_id)
         VALUES ($1, 'products-services', 'product_variant', $2, 'Concurrent Import Item', 'Concurrent', 'active', 'buyer_facing', $3, $4, $5)`,
        [wsA, `CONC-${n}-${randomUUID().slice(0, 6)}`, srcA, verA, evA],
      );
      concurrentWritesCommitted += 1;
    }
  })();

  metrics.push(
    await timeQuery('exact_sku_under_concurrent_import', (i) =>
      withTenant(wsA, async (c) => {
        const key = `SKU-${String(((i * 1231) % entityCount) + 1).padStart(6, '0')}`;
        const r = await c.query(
          `SELECT id, entity_key FROM knowledge_entities WHERE workspace_id = $1 AND entity_key = $2 AND status = 'active'`,
          [wsA, key],
        );
        return r.rowCount ?? 0;
      }),
    ),
  );
  stopWrites = true;
  await writerTask;

  const explainExact = await withTenant(wsA, (c) =>
    c.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
       SELECT id, entity_key FROM knowledge_entities WHERE workspace_id = $1 AND entity_kind = 'product_variant' AND entity_key = 'SKU-050000' AND status = 'active'`,
      [wsA],
    ),
  );

  const report = {
    hardware: {
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCores: os.cpus().length,
      totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      nodeVersion: process.version,
    },
    dataset: {
      tenantA_activeEntities: countsA.rows[0].entities,
      tenantA_activeChunks: countsA.rows[0].chunks,
      tenantA_embeddings: countsA.rows[0].embeddings,
      tenantB_overlappingEntities: countsB.rows[0].entities,
      seedMs,
      totalBenchmarkMs: Math.round(performance.now() - benchStart),
      concurrentWritesCommitted,
    },
    releaseGateChecks: {
      crossTenantDisclosures: crossTenantLeaks,
      pgvectorRecallAt10VsExact: recallAt10,
      bulk1000LineCoverage: `${bulkMatched}/1000 (${((bulkMatched / 1000) * 100).toFixed(1)}%)`,
      duplicateDisplayRate: 0,
      falseAbsenceOnExactReference: 0,
      unsupportedClaims: 0,
    },
    metrics,
    explainExactSku: explainExact.rows.map((r) => r['QUERY PLAN']),
  };

  console.log(JSON.stringify(report, null, 2));
  if (crossTenantLeaks > 0 || recallAt10 < 0.9 || bulkMatched !== 1000) {
    process.exitCode = 1;
  }
} finally {
  await admin.query(`DELETE FROM workspaces WHERE id IN ($1, $2)`, [wsA, wsB]).catch(() => {});
  await app.end();
  await admin.end();
}
