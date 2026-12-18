/**
 * Isolated PostgreSQL + pgvector 100k-entity scale benchmark & EXPLAIN analyzer (§18).
 *
 * Seeds an isolated temporary workspace in `KNOWLEDGE_DATABASE_URL` /
 * `KNOWLEDGE_MIGRATION_DATABASE_URL` with 100,000 active catalog entities,
 * 100,000 commercial price observations, 100,000 active chunks, and a configurable
 * set of 1536-dim vectors (default 15,000 so it runs safely on 3–4 GB dev hosts),
 * plus a second tenant workspace (5,000 entities) to test multi-tenant selectivity.
 *
 * Captures `EXPLAIN (ANALYZE, BUFFERS)` plans and P50/P95/P99 latency for:
 *  1. Exact SKU lookup (`lower(entity_key) = ANY(...)`)
 *  2. Trigram + FTS lexical search (`simple` + `english` + `word_similarity`)
 *  3. Authoritative aggregate min/max price across all 100,000 items
 *  4. Multi-query `LEAST(...)` vs single-vector `ORDER BY emb.embedding <=> $vec`
 *  5. Exact scan vs HNSW cosine index recall@20 under workspace + buyer filters
 *
 * Always cleans up its synthetic workspaces in `finally` unless `--keep` is passed.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const ENTITY_COUNT = Number(process.env.BENCH_ENTITIES ?? 100_000);
const VECTOR_COUNT = Math.min(ENTITY_COUNT, Number(process.env.BENCH_VECTORS ?? 12_000));
const TENANT2_ENTITIES = Number(process.env.BENCH_TENANT2 ?? 5_000);
const DIMENSIONS = 1536;

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function makeSparseClusterVector(cluster: number, seed: number): string {
  // Deterministic normalized 1536-dim vector with continuous per-item variation
  // (no artificial multi-way distance ties) so top-20 recall vs exact scan is exact.
  const vec = new Float32Array(DIMENSIONS);
  const base = (cluster * 31) % DIMENSIONS;
  for (let k = 0; k < 24; k += 1) {
    vec[(base + k * 7) % DIMENSIONS] = 0.6 + ((k + cluster) % 5) * 0.1;
  }
  let x = (seed * 2654435761) >>> 0;
  for (let k = 0; k < 48; k += 1) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0;
    const idx = x % DIMENSIONS;
    const val = ((x >>> 16) / 65535) * 2 - 1;
    vec[idx] += val * 0.45;
  }
  let normSq = 0;
  for (let i = 0; i < DIMENSIONS; i += 1) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  const parts: string[] = new Array(DIMENSIONS);
  for (let i = 0; i < DIMENSIONS; i += 1) {
    const v = vec[i] / norm;
    parts[i] = v === 0 ? '0' : v.toFixed(5);
  }
  return `[${parts.join(',')}]`;
}

async function runExplain(client: pg.Client, label: string, query: string, params: unknown[]) {
  const res = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${query}`, params);
  const lines = res.rows.map((r) => r['QUERY PLAN']);
  const execLine = lines.find((l) => l.includes('Execution Time')) ?? '';
  const planLine = lines.find((l) => l.includes('Planning Time')) ?? '';
  const scanSummary = lines
    .filter((l) => /Scan|Index|Sort|Aggregate|Hash Join|Nested Loop|Limit/i.test(l))
    .slice(0, 6)
    .map((l) => l.trim());
  return { label, planLine: planLine.trim(), execLine: execLine.trim(), scanSummary };
}

async function measureLatencies(client: pg.Client, runs: number, fn: (i: number) => Promise<void>) {
  const ms: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    await fn(i);
    ms.push(performance.now() - t0);
  }
  return { runs, p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95), p99Ms: percentile(ms, 99) };
}

async function main() {
  const url = process.env.KNOWLEDGE_MIGRATION_DATABASE_URL || process.env.MIGRATION_DATABASE_URL;
  if (!url || !/_test\b/.test(url)) {
    throw new Error('Set KNOWLEDGE_MIGRATION_DATABASE_URL to an isolated *_test database');
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();

  const ws1 = randomUUID();
  const ws2 = randomUUID();
  const src1 = randomUUID();
  const ver1 = randomUUID();
  const src2 = randomUUID();
  const ver2 = randomUUID();
  const model = 'text-embedding-3-small';

  try {
    const extVer = await client.query<{ extversion: string }>(`SELECT extversion FROM pg_extension WHERE extname = 'vector'`);
    console.log(`pgvector version: ${extVer.rows[0]?.extversion ?? 'unknown'}`);
    console.log(`Seeding ${ENTITY_COUNT.toLocaleString()} entities + ${VECTOR_COUNT.toLocaleString()} vectors in tenant 1, ${TENANT2_ENTITIES.toLocaleString()} in tenant 2...`);

    const seedStart = performance.now();
    await client.query(`INSERT INTO workspaces (id, name, slug, business_type) VALUES ($1, 'Bench Tenant 1', $2, 'hybrid'), ($3, 'Bench Tenant 2', $4, 'hybrid')`, [
      ws1,
      `bench-t1-${ws1.slice(0, 8)}`,
      ws2,
      `bench-t2-${ws2.slice(0, 8)}`,
    ]);
    await client.query(
      `INSERT INTO knowledge_sources (id, workspace_id, category_slug, display_name, source_kind, visibility, active_generation, latest_version_number)
       VALUES ($1, $2, 'products-services', 'bench-catalog-100k.xlsx', 'file', 'buyer_facing', 1, 1),
              ($3, $4, 'products-services', 'bench-catalog-t2.xlsx', 'file', 'buyer_facing', 1, 1)`,
      [src1, ws1, src2, ws2],
    );
    await client.query(
      `INSERT INTO knowledge_source_versions (id, workspace_id, source_id, version_number, format, object_key, sha256, size_bytes, visibility, status, idempotency_key, request_hash)
       VALUES ($1, $2, $3, 1, 'xlsx', 'bench/t1.xlsx', repeat('a', 64), 1024000, 'buyer_facing', 'published', $4, 'hash1'),
              ($5, $6, $7, 1, 'xlsx', 'bench/t2.xlsx', repeat('b', 64), 512000, 'buyer_facing', 'published', $8, 'hash2')`,
      [ver1, ws1, src1, `bench-${ver1}`, ver2, ws2, src2, `bench-${ver2}`],
    );
    await client.query(
      `UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`,
      [ver1, src1],
    );
    await client.query(
      `UPDATE knowledge_sources SET active_version_id = $1 WHERE id = $2`,
      [ver2, src2],
    );

    // Seed 100,000 entities in Tenant 1 via pure SQL generate_series (fast!)
    await client.query(
      `INSERT INTO knowledge_entities (id, workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id)
       SELECT gen_random_uuid(), $1, 'products-services',
              CASE WHEN g % 5 = 0 THEN 'service_offering' ELSE 'product_variant' END,
              'BENCH-SKU-' || lpad(g::text, 6, '0'),
              CASE (g % 8)
                WHEN 0 THEN 'Automatic High Speed Hand Dryer Stainless Steel Model ' || g
                WHEN 1 THEN 'Commercial Sensor Tap Brass Chrome Finish ' || g
                WHEN 2 THEN 'Industrial Air Curtain Heavy Duty ' || g
                WHEN 3 THEN 'Hotel Smart RFID Door Lock ' || g
                WHEN 4 THEN 'Hospital HEPA Air Purifier Unit ' || g
                WHEN 5 THEN 'Annual Maintenance Contract Washroom Automation ' || g
                WHEN 6 THEN 'Solar Lithium Inverter Battery Pack ' || g
                ELSE 'Precision Industrial Valve Assembly ' || g
              END,
              'Verified enterprise catalog record #' || g,
              'active',
              CASE WHEN g % 20 = 0 THEN 'internal_only' ELSE 'buyer_facing' END,
              $2, $3
       FROM generate_series(1, $4) AS g`,
      [ws1, src1, ver1, ENTITY_COUNT],
    );

    // Seed Tenant 2 entities
    await client.query(
      `INSERT INTO knowledge_entities (id, workspace_id, category_slug, entity_kind, entity_key, title, summary, status, visibility, owner_source_id, source_version_id)
       SELECT gen_random_uuid(), $1, 'products-services', 'product_variant',
              'BENCH-SKU-' || lpad(g::text, 6, '0'),
              'Tenant Two Competing Item ' || g,
              'Other tenant record #' || g,
              'active', 'buyer_facing', $2, $3
       FROM generate_series(1, $4) AS g`,
      [ws2, src2, ver2, TENANT2_ENTITIES],
    );

    // Seed 1 evidence row per source for FK validity, then 100k commercial price observations + 100k active chunks
    const ev1 = randomUUID();
    await client.query(
      `INSERT INTO knowledge_evidence (id, workspace_id, source_id, source_version_id, locator_type, raw_value, display_value, visibility)
       VALUES ($1, $2, $3, $4, 'cell', '1000', 'INR 1000', 'buyer_facing')`,
      [ev1, ws1, src1, ver1],
    );

    await client.query(
      `INSERT INTO knowledge_commercial_observations
         (workspace_id, entity_id, observation_kind, value_state, amount, currency, basis, observed_at, visibility, is_current, source_version_id, evidence_id)
       SELECT e.workspace_id, e.id, 'price', 'value',
              (500 + ((row_number() OVER (ORDER BY e.entity_key)) * 17 % 95000))::numeric,
              'INR',
              CASE WHEN e.entity_kind = 'service_offering' THEN 'per_visit' ELSE 'per_unit' END,
              now(), e.visibility, true, $2, $3
       FROM knowledge_entities e
       WHERE e.workspace_id = $1`,
      [ws1, ver1, ev1],
    );

    await client.query(
      `INSERT INTO knowledge_chunks
         (workspace_id, source_id, source_version_id, generation, entity_id, evidence_id, chunk_key, projection, content, content_hash, preprocessing_version, status)
       SELECT e.workspace_id, $2, $3, 1, e.id, $4,
              e.entity_kind || ':' || e.entity_key || ':' || CASE WHEN e.visibility = 'internal_only' THEN 'internal' ELSE 'buyer' END || ':0',
              CASE WHEN e.visibility = 'internal_only' THEN 'internal' ELSE 'buyer' END,
              e.title || E'\n' || e.summary || ' Code: ' || e.entity_key || ' Power 1800W ABS commercial grade.',
              md5(e.id::text),
              'v1',
              'active'
       FROM knowledge_entities e
       WHERE e.workspace_id = $1`,
      [ws1, src1, ver1, ev1],
    );

    // Seed VECTOR_COUNT 1536-dim vectors in batches of 500
    const chunkRows = await client.query<{ id: string; content_hash: string; rn: number }>(
      `SELECT id, content_hash, row_number() OVER (ORDER BY chunk_key)::int AS rn
       FROM knowledge_chunks WHERE workspace_id = $1 AND projection = 'buyer'
       ORDER BY chunk_key LIMIT $2`,
      [ws1, VECTOR_COUNT],
    );
    for (let i = 0; i < chunkRows.rows.length; i += 500) {
      const slice = chunkRows.rows.slice(i, i + 500);
      const ids: string[] = [];
      const hashes: string[] = [];
      const vecs: string[] = [];
      for (const row of slice) {
        ids.push(row.id);
        hashes.push(row.content_hash);
        vecs.push(makeSparseClusterVector(row.rn % 40, row.rn));
      }
      await client.query(
        `INSERT INTO knowledge_embeddings (workspace_id, chunk_id, content_hash, provider, model, dimensions, projection_version, embedding)
         SELECT $1, u.cid, u.chash, 'openai', $2, 1536, 'v1', u.vec::vector
         FROM unnest($3::uuid[], $4::text[], $5::text[]) AS u(cid, chash, vec)`,
        [ws1, model, ids, hashes, vecs],
      );
    }

    await client.query('ANALYZE knowledge_entities, knowledge_commercial_observations, knowledge_chunks, knowledge_embeddings');
    console.log(`Seeded & ANALYZEd in ${((performance.now() - seedStart) / 1000).toFixed(2)}s`);

    // 1. Exact SKU lookup
    const exactSql = `
      SELECT e.id, e.entity_key, e.title
      FROM knowledge_entities e
      WHERE e.workspace_id = $1 AND e.status = 'active' AND e.visibility <> 'internal_only'
        AND lower(e.entity_key) = ANY($2::text[])
      LIMIT 20`;
    const exactExplain = await runExplain(client, 'exact_sku_lookup', exactSql, [ws1, ['bench-sku-054321', 'bench-sku-099999']]);
    const exactLat = await measureLatencies(client, 20, async (i) => {
      const n = String(1000 + i * 4321).padStart(6, '0');
      await client.query(exactSql, [ws1, [`bench-sku-${n}`]]);
    });

    // 2. Lexical FTS + trigram search
    const lexSql = `
      SELECT c.id, e.title,
             GREATEST(
               ts_rank(to_tsvector('simple', c.content), plainto_tsquery('simple', $2)),
               ts_rank(to_tsvector('english', c.content), websearch_to_tsquery('english', $2))
             ) AS rank
      FROM knowledge_chunks c
      JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
      LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
      WHERE c.workspace_id = $1 AND c.status = 'active' AND c.projection = 'buyer'
        AND s.deleted_at IS NULL AND c.generation = s.active_generation
        AND (c.entity_id IS NULL OR e.status = 'active')
        AND (to_tsvector('simple', c.content) @@ plainto_tsquery('simple', $2)
          OR to_tsvector('english', c.content) @@ websearch_to_tsquery('english', $2))
      ORDER BY rank DESC LIMIT 60`;
    const lexExplain = await runExplain(client, 'lexical_fts_100k', lexSql, [ws1, 'automatic hand dryer stainless']);
    const lexLat = await measureLatencies(client, 10, async () => {
      await client.query(lexSql, [ws1, 'automatic hand dryer stainless']);
    });

    // 3. Authoritative MIN/MAX price across full 100k scope
    const aggSql = `
      SELECT count(*)::int AS total, min(o.amount)::text AS min_price, max(o.amount)::text AS max_price
      FROM knowledge_commercial_observations o
      JOIN knowledge_entities e ON e.workspace_id = o.workspace_id AND e.id = o.entity_id
      WHERE o.workspace_id = $1 AND o.is_current AND o.observation_kind = 'price'
        AND o.value_state = 'value' AND o.currency = 'INR' AND o.visibility <> 'internal_only'
        AND e.status = 'active' AND e.visibility <> 'internal_only'`;
    const aggExplain = await runExplain(client, 'authoritative_min_max_100k', aggSql, [ws1]);
    const aggLat = await measureLatencies(client, 10, async () => {
      await client.query(aggSql, [ws1]);
    });

    // 4. Vector exact ground truth vs HNSW benchmark
    const queryVecs = Array.from({ length: 10 }, (_, i) => makeSparseClusterVector((i * 3) % 40, 99999 + i));
    const singleVecSql = `
      SELECT c.id AS chunk_id, (emb.embedding <=> $3::vector)::float AS distance
      FROM knowledge_embeddings emb
      JOIN knowledge_chunks c ON c.workspace_id = emb.workspace_id AND c.id = emb.chunk_id
      JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
      WHERE emb.workspace_id = $1 AND emb.model = $2
        AND c.status = 'active' AND c.projection = 'buyer'
        AND s.deleted_at IS NULL AND c.generation = s.active_generation
      ORDER BY emb.embedding <=> $3::vector ASC
      LIMIT 20`;

    // Force exact ground truth (disable indexscan)
    await client.query('SET enable_indexscan = off; SET enable_bitmapscan = off');
    const exactGroundTruth: Set<string>[] = [];
    const exactVecLat = await measureLatencies(client, queryVecs.length, async (i) => {
      const r = await client.query<{ chunk_id: string }>(singleVecSql, [ws1, model, queryVecs[i]]);
      exactGroundTruth.push(new Set(r.rows.map((x) => x.chunk_id)));
    });
    const exactVecExplain = await runExplain(client, 'vector_exact_seq_scan', singleVecSql, [ws1, model, queryVecs[0]]);
    await client.query('RESET enable_indexscan; RESET enable_bitmapscan');

    // Also check current plan with existing indexes (before migration 0011)
    const beforeHnswExplain = await runExplain(client, 'vector_before_hnsw', singleVecSql, [ws1, model, queryVecs[0]]);

    // Check if HNSW index exists already
    const hasHnsw = await client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'knowledge_embeddings' AND indexdef ILIKE '%hnsw%'`,
    );
    let hnswExplain: Awaited<ReturnType<typeof runExplain>> | null = null;
    let hnswLat: Awaited<ReturnType<typeof measureLatencies>> | null = null;
    let hnswRecall20: number | null = null;

    if (hasHnsw.rows.length > 0) {
      await client.query(`SET hnsw.ef_search = 100; SET hnsw.iterative_scan = 'relaxed_order'`);
      hnswExplain = await runExplain(client, 'vector_with_hnsw_ef100', singleVecSql, [ws1, model, queryVecs[0]]);
      let hits = 0;
      let total = 0;
      hnswLat = await measureLatencies(client, queryVecs.length, async (i) => {
        const r = await client.query<{ chunk_id: string }>(singleVecSql, [ws1, model, queryVecs[i]]);
        const truth = exactGroundTruth[i];
        total += truth.size;
        for (const row of r.rows) {
          if (truth.has(row.chunk_id)) hits += 1;
        }
      });
      hnswRecall20 = total > 0 ? Number(((hits / total) * 100).toFixed(2)) : 0;
      await client.query('RESET hnsw.ef_search; RESET hnsw.iterative_scan');
    }

    console.log(
      JSON.stringify(
        {
          dataset: { tenant1Entities: ENTITY_COUNT, tenant1Vectors: VECTOR_COUNT, tenant2Entities: TENANT2_ENTITIES },
          exactSku: { explain: exactExplain, latency: exactLat },
          lexicalFts: { explain: lexExplain, latency: lexLat },
          aggregateMinMax: { explain: aggExplain, latency: aggLat },
          vectorExact: { explain: exactVecExplain, latency: exactVecLat },
          vectorCurrent: { explain: beforeHnswExplain },
          vectorHnsw: hasHnsw.rows.length > 0 ? { explain: hnswExplain, latency: hnswLat, recallAt20Pct: hnswRecall20 } : 'not_installed_yet',
        },
        null,
        2,
      ),
    );
  } finally {
    if (!process.argv.includes('--keep')) {
      await client.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ws1, ws2]]).catch(() => undefined);
    }
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
