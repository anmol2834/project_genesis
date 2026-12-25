/**
 * Search index lifecycle for one source generation.
 *
 *   publication commits chunks (pending) + generation manifest + job
 *        ↓ (worker, outside any publication transaction)
 *   eligibility recheck → reuse vectors by content hash (same workspace + model)
 *   → embed remaining chunks in bounded batches with a timeout
 *   → write vectors (validated count / position / dims / finite values)
 *   → conditional activation: active_generation < g AND source not deleted
 *
 * Out-of-order or slow jobs can never overwrite a newer generation; a
 * deleted source is revoked on the read path immediately.
 */
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { AiService, MOCK_EMBEDDING_MODEL } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { manifestHash } from '../domain/projection.js';
import { buildChunks } from '../domain/projection.js';
import { audit, one, q, redact, slices, type Tx, uuidArray } from '../knowledge.db.js';
import { type KnowledgeJob, KnowledgeJobsService, PermanentJobError } from './knowledge-jobs.service.js';
import { KnowledgePublicationService } from './knowledge-publication.service.js';

/**
 * pgvector stores 32-bit IEEE 754 float4 (~7 significant digits). Trimming
 * 17-digit JS double literals to 7 significant digits is lossless for float4
 * while cutting WAN JSON upload payloads roughly in half.
 */
const vectorLiteral = (v: number[]) => `[${v.map((n) => (n === 0 ? '0' : Number(n.toPrecision(7)))).join(',')}]`;
/** Lease is 300 s; refresh well before it lapses rather than after every batch. */
const LEASE_REFRESH_MS = 60_000;
/** Keep every provider request well under OpenAI's 300k-token batch ceiling (~30-40k tokens). */
const MAX_BATCH_CHARS = 120_000;
/** Cap vectors written per single SQL jsonb_to_recordset payload (~6 MB compact JSON). */
const DB_VECTOR_WRITE_BATCH = 512;
const MAX_EMBED_RETRIES = 3;

function estimateEmbeddingCostUsd(model: string, promptTokens: number): number {
  if (promptTokens <= 0 || model === MOCK_EMBEDDING_MODEL) return 0;
  const usdPerMillion = model.includes('3-large') ? 0.13 : model.includes('ada-002') ? 0.1 : 0.02;
  return Number(((promptTokens / 1_000_000) * usdPerMillion).toFixed(6));
}

function isRetryableEmbedError(error: unknown): boolean {
  const status = (error as { status?: number; statusCode?: number })?.status ?? (error as { statusCode?: number })?.statusCode;
  if (status === 429 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504) return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : '';
  return /rate limit|timeout|timed out|econnreset|etimedout|socket hang up|fetch failed|temporarily unavailable|overloaded/.test(msg);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface PendingChunkRow {
  id: string;
  content: string;
  content_hash: string;
  preprocessing_version: string;
}

export interface UniqueEmbedItem {
  contentHash: string;
  content: string;
  chunks: PendingChunkRow[];
}

/**
 * Deduplicates pending chunks by content_hash within a wave and splits unique
 * texts into provider sub-batches bounded by both item count and total chars.
 */
export function partitionEmbeddingBatches(
  wave: PendingChunkRow[],
  maxItems: number,
  maxChars = MAX_BATCH_CHARS,
): UniqueEmbedItem[][] {
  const byHash = new Map<string, UniqueEmbedItem>();
  for (const chunk of wave) {
    const existing = byHash.get(chunk.content_hash);
    if (existing) {
      existing.chunks.push(chunk);
    } else {
      byHash.set(chunk.content_hash, {
        contentHash: chunk.content_hash,
        content: chunk.content,
        chunks: [chunk],
      });
    }
  }
  const subBatches: UniqueEmbedItem[][] = [];
  let current: UniqueEmbedItem[] = [];
  let chars = 0;
  for (const item of byHash.values()) {
    const len = Math.max(1, item.content.length);
    if (current.length > 0 && (current.length >= maxItems || chars + len > maxChars)) {
      subBatches.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += len;
  }
  if (current.length > 0) subBatches.push(current);
  return subBatches;
}

@Injectable()
export class KnowledgeIndexService {
  private readonly logger = new Logger(KnowledgeIndexService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(KnowledgePublicationService) private readonly publication: KnowledgePublicationService,
  ) {}

  private get batchSize() {
    return Math.max(1, Math.min(512, this.config.get<number>('knowledge.embedBatchSize', 256)));
  }

  private get embedConcurrency() {
    return Math.max(1, Math.min(6, this.config.get<number>('knowledge.embedConcurrency', 4)));
  }

  private get timeoutMs() {
    return this.config.get<number>('knowledge.embedTimeoutMs', 45_000);
  }

  /** Re-reads whether this generation may still become active. */
  private async eligibility(tx: Tx, ws: string, sourceId: string, generation: number, model: string) {
    const src = await one<{ deleted_at: string | null; active_generation: number }>(
      tx,
      sql`SELECT deleted_at, active_generation FROM knowledge_sources WHERE workspace_id = ${ws} AND id = ${sourceId}`,
    );
    if (!src || src.deleted_at) return 'deleted' as const;
    if (src.active_generation >= generation) return 'stale' as const;
    const newer = await one<{ generation: number }>(
      tx,
      sql`SELECT generation FROM knowledge_index_generations WHERE workspace_id = ${ws} AND source_id = ${sourceId}
          AND generation > ${generation} AND model = ${model} AND status IN ('building','ready','active') LIMIT 1`,
    );
    if (newer) return 'stale' as const;
    return 'eligible' as const;
  }

  private async retire(tx: Tx, ws: string, sourceId: string, generation: number, model: string, reason: 'deleted' | 'stale') {
    const status = reason === 'deleted' ? 'revoked' : 'superseded';
    await tx.execute(sql`UPDATE knowledge_index_generations SET status = ${status}, last_error = ${reason}
                         WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}
                           AND status IN ('building','ready')`);
    await tx.execute(sql`UPDATE knowledge_chunks SET status = ${status}, revoked_at = CASE WHEN ${status} = 'revoked' THEN now() ELSE revoked_at END
                         WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND status IN ('pending','embedded','failed')`);
  }

  async runIndexJob(job: KnowledgeJob, extendLease: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const ws = job.workspace_id;
    const sourceId = job.ref_id!;
    const generation = Number(job.payload.generation);
    const model = String(job.payload.model ?? this.ai.embeddingModel);
    const metrics = { reused: 0, embedded: 0, batches: 0, promptTokens: 0, estimatedCostUsd: 0, activated: false, skipped: null as string | null };

    if (this.ai.isProduction && (this.ai.isMockEmbedding || model === MOCK_EMBEDDING_MODEL)) {
      await this.database.withTenant(ws, (tx) =>
        tx.execute(sql`UPDATE knowledge_index_generations SET status = 'failed', last_error = 'mock embeddings cannot activate production knowledge'
                       WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model} AND status = 'building'`),
      );
      throw new PermanentJobError('mock_embeddings_disallowed_in_production', 'Mock embeddings cannot activate production knowledge.');
    }

    if (model !== this.ai.embeddingModel) {
      // The configured model changed since publication; a reindex builds a new generation.
      await this.database.withTenant(ws, (tx) =>
        tx.execute(sql`UPDATE knowledge_index_generations SET status = 'failed', last_error = 'embedding model changed; run reindex'
                       WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model} AND status = 'building'`),
      );
      return { ...metrics, skipped: 'model_changed' };
    }

    const initial = await this.database.withTenant(ws, async (tx) => {
      const state = await this.eligibility(tx, ws, sourceId, generation, model);
      if (state !== 'eligible') {
        await this.retire(tx, ws, sourceId, generation, model, state);
        return state;
      }
      // Same normalized text in this workspace + model → reuse the vector.
      const reused = await q<{ chunk_id: string }>(
        tx,
        sql`INSERT INTO knowledge_embeddings (workspace_id, chunk_id, content_hash, provider, model, dimensions, projection_version, embedding)
            SELECT DISTINCT ON (c.id) c.workspace_id, c.id, c.content_hash, e.provider, e.model, e.dimensions, e.projection_version, e.embedding
            FROM knowledge_chunks c
            JOIN knowledge_embeddings e ON e.workspace_id = c.workspace_id AND e.model = ${model} AND e.content_hash = c.content_hash
                                       AND e.projection_version = c.preprocessing_version
            WHERE c.workspace_id = ${ws} AND c.source_id = ${sourceId} AND c.generation = ${generation} AND c.status = 'pending'
            ORDER BY c.id, e.created_at DESC
            ON CONFLICT (workspace_id, chunk_id, model) DO NOTHING
            RETURNING chunk_id`,
      );
      metrics.reused = reused.length;
      await tx.execute(sql`UPDATE knowledge_chunks c SET status = 'embedded'
                           WHERE c.workspace_id = ${ws} AND c.source_id = ${sourceId} AND c.generation = ${generation} AND c.status = 'pending'
                             AND EXISTS (SELECT 1 FROM knowledge_embeddings e WHERE e.workspace_id = c.workspace_id AND e.chunk_id = c.id AND e.model = ${model})`);
      await tx.execute(sql`UPDATE knowledge_index_generations SET embedded_chunks = (
                             SELECT count(*)::int FROM knowledge_chunks
                             WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND status = 'embedded'
                           )
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}`);
      return 'eligible';
    });
    if (initial !== 'eligible') return { ...metrics, skipped: initial };

    let leaseExtendedAt = Date.now();
    try {
      const waveLimit = this.batchSize * this.embedConcurrency;
      for (;;) {
        const wave = await this.database.withTenant(ws, (tx) =>
          q<PendingChunkRow>(
            tx,
            sql`SELECT id, content, content_hash, preprocessing_version FROM knowledge_chunks
                WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND status = 'pending'
                ORDER BY id LIMIT ${waveLimit}`,
          ),
        );
        if (!wave.length) break;

        // Deduplicate identical texts within the wave and fan out up to
        // `embedConcurrency` provider calls in parallel (no DB tx open).
        const subBatches = partitionEmbeddingBatches(wave, this.batchSize);
        const concurrency = Math.min(this.embedConcurrency, subBatches.length);
        const settled: Array<PromiseSettledResult<{ items: UniqueEmbedItem[]; response: Awaited<ReturnType<AiService['embedBatch']>> }>> =
          Array.from({ length: subBatches.length });
        let nextIdx = 0;
        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            while (nextIdx < subBatches.length) {
              const idx = nextIdx;
              nextIdx += 1;
              const items = subBatches[idx];
              try {
                let response: Awaited<ReturnType<AiService['embedBatch']>> | null = null;
                let lastErr: unknown = null;
                for (let attempt = 0; attempt <= MAX_EMBED_RETRIES; attempt += 1) {
                  try {
                    response = await this.ai.embedBatch(
                      items.map((item) => item.content),
                      { timeoutMs: this.timeoutMs },
                    );
                    break;
                  } catch (err) {
                    lastErr = err;
                    if (attempt >= MAX_EMBED_RETRIES || !isRetryableEmbedError(err)) throw err;
                    const delay = Math.min(8_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
                    await sleep(delay);
                  }
                }
                if (!response) throw lastErr ?? new Error('Embedding request returned empty response');
                if (response.vectors.length !== items.length || response.model !== model) {
                  throw new Error(`Embedding response mismatch: ${response.vectors.length}/${items.length} vectors, model ${response.model}`);
                }
                settled[idx] = { status: 'fulfilled', value: { items, response } };
              } catch (reason) {
                settled[idx] = { status: 'rejected', reason };
              }
            }
          }),
        );

        const rowsToWrite: Array<{
          chunk_id: string;
          content_hash: string;
          projection_version: string;
          embedding: string;
        }> = [];
        const chunkIdsToMark: string[] = [];
        let providerName = this.ai.provider as string;
        let dimensions = this.ai.embeddingDimensions;
        let firstError: unknown = null;

        for (const outcome of settled) {
          if (outcome.status === 'rejected') {
            firstError ??= outcome.reason;
            continue;
          }
          const { items, response } = outcome.value;
          providerName = response.provider;
          dimensions = response.dimensions;
          metrics.batches += 1;
          metrics.promptTokens += response.promptTokens;
          for (let i = 0; i < items.length; i += 1) {
            const lit = vectorLiteral(response.vectors[i]);
            for (const chunk of items[i].chunks) {
              rowsToWrite.push({
                chunk_id: chunk.id,
                content_hash: chunk.content_hash,
                projection_version: chunk.preprocessing_version,
                embedding: lit,
              });
              chunkIdsToMark.push(chunk.id);
            }
          }
        }

        // Persist all succeeded sub-batches even if one parallel request failed,
        // so retries never re-pay for already-computed vectors.
        if (rowsToWrite.length > 0) {
          const written = await this.database.withTenant(ws, async (tx) => {
            const state = await this.eligibility(tx, ws, sourceId, generation, model);
            if (state !== 'eligible') {
              await this.retire(tx, ws, sourceId, generation, model, state);
              return state;
            }
            let totalIns = 0;
            for (const slice of slices(rowsToWrite, DB_VECTOR_WRITE_BATCH)) {
              const ids = slice.map((r) => r.chunk_id);
              const result = await one<{ n: number }>(
                tx,
                sql`WITH ins AS (
                      INSERT INTO knowledge_embeddings (workspace_id, chunk_id, content_hash, provider, model, dimensions, projection_version, embedding)
                      SELECT ${ws}, x.chunk_id, x.content_hash, ${providerName}, ${model}, ${dimensions}, x.projection_version, x.embedding::vector
                      FROM jsonb_to_recordset(${JSON.stringify(slice)}::jsonb) AS x(chunk_id uuid, content_hash text, projection_version text, embedding text)
                      JOIN knowledge_chunks c ON c.workspace_id = ${ws} AND c.id = x.chunk_id AND c.status = 'pending'
                      ON CONFLICT (workspace_id, chunk_id, model) DO NOTHING
                      RETURNING chunk_id),
                    marked AS (
                      UPDATE knowledge_chunks c SET status = 'embedded'
                      WHERE c.workspace_id = ${ws} AND c.id = ANY(${uuidArray(ids)}) AND c.status = 'pending'
                        AND (c.id IN (SELECT chunk_id FROM ins)
                             OR EXISTS (SELECT 1 FROM knowledge_embeddings e WHERE e.workspace_id = c.workspace_id AND e.chunk_id = c.id AND e.model = ${model}))
                      RETURNING c.id),
                    ck AS (
                      UPDATE knowledge_jobs SET checkpoint = jsonb_build_object('embedded', COALESCE((checkpoint->>'embedded')::int, 0) + (SELECT count(*) FROM ins))
                      WHERE workspace_id = ${ws} AND id = ${job.id}
                      RETURNING 1),
                    ig AS (
                      UPDATE knowledge_index_generations
                      SET embedded_chunks = LEAST(expected_chunks, embedded_chunks + (SELECT count(*)::int FROM marked))
                      WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}
                      RETURNING embedded_chunks)
                    SELECT (SELECT count(*) FROM ins)::int AS n, (SELECT count(*) FROM marked)::int AS marked, (SELECT count(*) FROM ck)::int AS ck, (SELECT max(embedded_chunks) FROM ig)::int AS total_embedded`,
              );
              totalIns += result?.n ?? 0;
            }
            return totalIns;
          });
          if (typeof written === 'string') return { ...metrics, skipped: written };
          metrics.embedded += written;
        }
        if (firstError) throw firstError;
        if (chunkIdsToMark.length === 0) break;
        if (Date.now() - leaseExtendedAt > LEASE_REFRESH_MS) {
          const leaseOk = await extendLease();
          if (leaseOk === false) {
            this.logger.warn(
              { workspace: redact(ws), source: redact(sourceId), generation },
              'Aborting index generation early because job lease was lost',
            );
            return { ...metrics, skipped: 'lease_lost' };
          }
          leaseExtendedAt = Date.now();
        }
      }
    } catch (error) {
      if (job.attempts >= job.max_attempts) {
        await this.database.withTenant(ws, (tx) =>
          tx.execute(sql`UPDATE knowledge_index_generations SET status = 'failed', last_error = ${error instanceof Error ? error.message.slice(0, 300) : 'unknown'}
                         WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model} AND status = 'building'`),
        );
      }
      throw error;
    }

    metrics.estimatedCostUsd = estimateEmbeddingCostUsd(model, metrics.promptTokens);
    const activated = await this.activate(ws, sourceId, generation, model);
    metrics.activated = activated === 'activated';
    if (activated !== 'activated') metrics.skipped = activated;
    this.logger.log(
      { workspace: redact(ws), source: redact(sourceId), generation, ...metrics },
      'Knowledge index generation finished',
    );
    if (activated === 'incomplete') {
      throw new Error(`Index generation ${generation} failed completeness verification before activation`);
    }
    return metrics;
  }

  /** Activates a complete generation with a conditional update. */
  async activate(ws: string, sourceId: string, generation: number, model: string): Promise<'activated' | 'incomplete' | 'stale' | 'deleted'> {
    if (this.ai.isProduction && (this.ai.isMockEmbedding || model === MOCK_EMBEDDING_MODEL)) {
      return 'incomplete';
    }
    const expectedDims = this.ai.embeddingDimensions;
    return this.database.withTenant(ws, async (tx) => {
      const gen = await one<{ expected_chunks: number; manifest_hash: string; source_version_id: string }>(
        tx,
        sql`SELECT expected_chunks, manifest_hash, source_version_id FROM knowledge_index_generations
            WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model} FOR UPDATE`,
      );
      if (!gen) return 'stale';
      const srcCheck = await one<{ deleted_at: string | null; active_version_id: string | null; active_generation: number }>(
        tx,
        sql`SELECT deleted_at, active_version_id, active_generation FROM knowledge_sources
            WHERE workspace_id = ${ws} AND id = ${sourceId}`,
      );
      if (!srcCheck || srcCheck.deleted_at) {
        await this.retire(tx, ws, sourceId, generation, model, 'deleted');
        return 'deleted';
      }
      if (srcCheck.active_generation >= generation || (srcCheck.active_version_id && srcCheck.active_version_id !== gen.source_version_id)) {
        await this.retire(tx, ws, sourceId, generation, model, 'stale');
        return 'stale';
      }

      const stored = await q<{
        id: string;
        chunk_key: string;
        content_hash: string;
        status: string;
        has_valid_vector: boolean;
        missing_evidence: boolean;
      }>(
        tx,
        sql`SELECT c.id, c.chunk_key, c.content_hash, c.status,
                   EXISTS (
                     SELECT 1 FROM knowledge_embeddings e
                     WHERE e.workspace_id = c.workspace_id
                       AND e.chunk_id = c.id
                       AND e.model = ${model}
                       AND e.dimensions = ${expectedDims}
                       AND e.content_hash = c.content_hash
                   ) AS has_valid_vector,
                   (c.evidence_id IS NULL
                    AND EXISTS (SELECT 1 FROM knowledge_entities ke WHERE ke.workspace_id = c.workspace_id AND ke.id = c.entity_id AND ke.evidence_id IS NOT NULL)
                    AND NOT EXISTS (SELECT 1 FROM chunk_evidence ce WHERE ce.workspace_id = c.workspace_id AND ce.chunk_id = c.id)) AS missing_evidence
            FROM knowledge_chunks c
            WHERE c.workspace_id = ${ws} AND c.source_id = ${sourceId} AND c.generation = ${generation}`,
      );
      const validEmbedded = stored.filter((c) => c.status === 'embedded' && c.has_valid_vector && !c.missing_evidence);
      await tx.execute(sql`UPDATE knowledge_index_generations SET embedded_chunks = ${validEmbedded.length}
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}`);
      // Release gate: stored eligible chunks, actual verified vectors, evidence links, and manifest must all match.
      if (
        validEmbedded.length !== gen.expected_chunks ||
        stored.length !== gen.expected_chunks ||
        manifestHash(stored.map((c) => ({ chunkKey: c.chunk_key, contentHash: c.content_hash }))) !== gen.manifest_hash
      ) {
        const missingVec = stored.filter((c) => !c.has_valid_vector).length;
        const missingEv = stored.filter((c) => c.missing_evidence).length;
        const reason = `incomplete activation: valid=${validEmbedded.length}/${gen.expected_chunks}, missingVectors=${missingVec}, missingEvidence=${missingEv}`;
        await tx.execute(sql`UPDATE knowledge_index_generations SET last_error = ${reason}
                             WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}`);
        return 'incomplete';
      }
      const won = await one<{ id: string }>(
        tx,
        sql`UPDATE knowledge_sources SET active_generation = ${generation}, updated_at = now()
            WHERE workspace_id = ${ws} AND id = ${sourceId} AND deleted_at IS NULL AND active_generation < ${generation}
            RETURNING id`,
      );
      if (!won) {
        const src = await one<{ deleted_at: string | null }>(tx, sql`SELECT deleted_at FROM knowledge_sources WHERE workspace_id = ${ws} AND id = ${sourceId}`);
        await this.retire(tx, ws, sourceId, generation, model, src?.deleted_at ? 'deleted' : 'stale');
        return src?.deleted_at ? 'deleted' : 'stale';
      }
      await tx.execute(sql`UPDATE knowledge_chunks SET status = 'superseded'
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND status = 'active' AND generation <> ${generation}`);
      await tx.execute(sql`UPDATE knowledge_chunks SET status = 'active', activated_at = now()
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND status = 'embedded'`);
      // Retain the immediately preceding active generation's chunks so operators
      // can roll back to the last verified generation instantaneously, while
      // reclaiming older superseded generations' chunk + vector storage.
      const prevActive = await one<{ prev_gen: number | null }>(
        tx,
        sql`SELECT max(generation) AS prev_gen FROM knowledge_index_generations
            WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation < ${generation} AND activated_at IS NOT NULL`,
      );
      const keepGen = prevActive?.prev_gen ?? -1;
      await tx.execute(sql`DELETE FROM knowledge_chunks
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId}
                             AND generation <> ${generation} AND generation <> ${keepGen} AND status = 'superseded'`);
      await tx.execute(sql`UPDATE knowledge_index_generations SET status = 'superseded'
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND status IN ('active','building','ready') AND generation < ${generation}`);
      await tx.execute(sql`UPDATE knowledge_index_generations SET status = 'active', ready_at = COALESCE(ready_at, now()), activated_at = now()
                           WHERE workspace_id = ${ws} AND source_id = ${sourceId} AND generation = ${generation} AND model = ${model}`);
      return 'activated';
    });
  }

  /**
   * Deletion revokes on the read path in the same transaction: the source is
   * marked deleted, its entities archived, chunks revoked and pending work
   * cancelled. In-flight embedding batches recheck eligibility and stop.
   */
  async revokeSource(workspaceId: string, userId: string, sourceId: string, requestId?: string) {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const src = await one<{ id: string }>(
          tx,
          sql`UPDATE knowledge_sources SET deleted_at = now(), deleted_by = ${userId}, updated_at = now()
              WHERE workspace_id = ${workspaceId} AND id = ${sourceId} AND deleted_at IS NULL RETURNING id`,
        );
        if (!src) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'Source not found.');
        await tx.execute(sql`UPDATE knowledge_index_generations SET status = 'revoked' WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND status <> 'revoked'`);
        await tx.execute(sql`UPDATE knowledge_source_versions SET status = 'revoked', revoked_at = now()
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND status <> 'revoked'`);
        await tx.execute(sql`UPDATE knowledge_imports SET status = 'superseded', updated_at = now()
                             WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId} AND status IN ('queued','processing','needs_review','ready')`);
        await tx.execute(sql`UPDATE knowledge_jobs SET status = 'cancelled', finished_at = now()
                             WHERE workspace_id = ${workspaceId} AND status = 'queued'
                               AND (ref_id = ${sourceId} OR ref_id IN (SELECT id FROM knowledge_imports WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId}))`);
        // Reclaim heavy per-source storage immediately (chunks cascade embeddings;
        // entities cascade facts, observations and aliases; keep source/version/audit rows).
        await tx.execute(sql`DELETE FROM knowledge_chunks WHERE workspace_id = ${workspaceId} AND source_id = ${sourceId}`);
        await tx.execute(sql`DELETE FROM knowledge_entities WHERE workspace_id = ${workspaceId} AND owner_source_id = ${sourceId}`);
        await tx.execute(sql`DELETE FROM knowledge_evidence e
                             WHERE e.workspace_id = ${workspaceId} AND e.source_id = ${sourceId}
                               AND NOT EXISTS (SELECT 1 FROM knowledge_entities ke WHERE ke.workspace_id = e.workspace_id AND ke.evidence_id = e.id)
                               AND NOT EXISTS (SELECT 1 FROM knowledge_facts kf WHERE kf.workspace_id = e.workspace_id AND kf.evidence_id = e.id)
                               AND NOT EXISTS (SELECT 1 FROM knowledge_commercial_observations ko WHERE ko.workspace_id = e.workspace_id AND ko.evidence_id = e.id)
                               AND NOT EXISTS (SELECT 1 FROM knowledge_aliases ka WHERE ka.workspace_id = e.workspace_id AND ka.evidence_id = e.id)`);
        await tx.execute(sql`DELETE FROM knowledge_staged_units u
                             USING knowledge_imports i
                             WHERE u.workspace_id = ${workspaceId} AND i.workspace_id = u.workspace_id AND i.id = u.import_id AND i.source_id = ${sourceId}
                               AND NOT EXISTS (SELECT 1 FROM knowledge_evidence e WHERE e.workspace_id = u.workspace_id AND e.staged_unit_id = u.id)`);
        await audit(tx, { workspaceId, userId, action: 'knowledge.source.deleted', targetType: 'knowledge_source', targetId: sourceId, requestId });
      },
      { userId },
    );
  }

  /**
   * Immediately embeds and activates the pending index generation for a single
   * small source (such as a conversationally added catalog product) so its
   * pgvector embedding is searchable on the very next turn without waiting for
   * the background poll interval. If embedding fails transiently, the queued
   * job is released back to `queued` so the worker retries automatically.
   */
  async indexSourceNow(
    workspaceId: string,
    sourceId: string,
  ): Promise<{ indexed: boolean; embedded: number; reused: number; activated: boolean }> {
    const claimed = await this.database.withTenant(workspaceId, async (tx) => {
      const job = await one<KnowledgeJob>(
        tx,
        sql`SELECT id, workspace_id, kind, ref_id, payload, attempt, max_attempts
            FROM knowledge_jobs
            WHERE workspace_id = ${workspaceId} AND ref_id = ${sourceId}
              AND kind = 'index_generation' AND status = 'queued'
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE SKIP LOCKED`,
      );
      if (!job) return null;
      await tx.execute(
        sql`UPDATE knowledge_jobs
            SET status = 'running', attempt = attempt + 1, locked_by = 'inline-chat-intake',
                lease_expires_at = now() + interval '120 seconds', updated_at = now()
            WHERE id = ${job.id}`,
      );
      return job;
    });
    if (!claimed) {
      return { indexed: false, embedded: 0, reused: 0, activated: false };
    }
    try {
      const metrics = await this.runIndexJob(claimed, async () => undefined);
      await this.database.withTenant(workspaceId, (tx) =>
        tx.execute(
          sql`UPDATE knowledge_jobs SET status = 'succeeded', locked_by = NULL, lease_expires_at = NULL, updated_at = now()
              WHERE id = ${claimed.id}`,
        ),
      );
      return {
        indexed: true,
        embedded: Number(metrics.embedded ?? 0),
        reused: Number(metrics.reused ?? 0),
        activated: Boolean(metrics.activated),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'inline_index_failed';
      this.logger.warn(
        { workspace: redact(workspaceId), sourceId: redact(sourceId), err: msg },
        'Inline pgvector indexing failed; releasing job for background retry',
      );
      await this.database
        .withTenant(workspaceId, (tx) =>
          tx.execute(
            sql`UPDATE knowledge_jobs
                SET status = 'queued', locked_by = NULL, lease_expires_at = NULL,
                    last_error = ${msg.slice(0, 500)}, run_after = now() + interval '5 seconds', updated_at = now()
                WHERE id = ${claimed.id}`,
          ),
        )
        .catch(() => undefined);
      return { indexed: false, embedded: 0, reused: 0, activated: false };
    }
  }

  /**
   * Restartable reconcile: compares each live source's approved state with
   * its active index and (with repair) schedules a fresh generation. The
   * current valid generation keeps serving until the new one is complete.
   */
  async reconcile(workspaceId: string, userId: string | null, options: { repair: boolean; sourceId?: string; force?: boolean }) {
    const model = this.ai.embeddingModel;
    const report = await this.database.withTenant(workspaceId, async (tx) => {
      const sources = await q<{ id: string; active_generation: number; active_version_id: string | null; latest_gen: number | null }>(
        tx,
        sql`SELECT s.id, s.active_generation, s.active_version_id,
                   (SELECT max(g.generation) FROM knowledge_index_generations g WHERE g.workspace_id = s.workspace_id AND g.source_id = s.id) AS latest_gen
            FROM knowledge_sources s
            WHERE s.workspace_id = ${workspaceId} AND s.deleted_at IS NULL AND s.active_version_id IS NOT NULL
              ${options.sourceId ? sql`AND s.id = ${options.sourceId}` : sql``}`,
      );
      const out: Array<Record<string, unknown>> = [];
      for (const s of sources) {
        const active = await one<{ manifest_hash: string; model: string }>(
          tx,
          sql`SELECT manifest_hash, model FROM knowledge_index_generations WHERE workspace_id = ${workspaceId} AND source_id = ${s.id}
              AND generation = ${s.active_generation} AND status = 'active'`,
        );
        const missing = await one<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM knowledge_chunks c WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM knowledge_embeddings e WHERE e.workspace_id = c.workspace_id AND e.chunk_id = c.id AND e.model = ${model})`,
        );
        const inactiveRefs = await one<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM knowledge_chunks c JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
              WHERE c.workspace_id = ${workspaceId} AND c.source_id = ${s.id} AND c.status = 'active' AND e.status <> 'active'`,
        );
        const failed = await one<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM knowledge_index_generations WHERE workspace_id = ${workspaceId} AND source_id = ${s.id} AND status = 'failed'
              AND generation > ${s.active_generation}`,
        );
        const pending = await one<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM knowledge_jobs WHERE workspace_id = ${workspaceId} AND ref_id = ${s.id} AND kind = 'index_generation'
              AND status IN ('queued','running')`,
        );
        const expected = (await this.publication.projectionEntities(tx, workspaceId, s.id)).flatMap(buildChunks);
        const staleManifest = !active || active.manifest_hash !== manifestHash(expected) || active.model !== model;
        const needsRepair = options.force || staleManifest || (missing?.n ?? 0) > 0 || (inactiveRefs?.n ?? 0) > 0 || ((failed?.n ?? 0) > 0 && !pending?.n);
        const entry: Record<string, unknown> = {
          sourceId: s.id,
          activeGeneration: s.active_generation,
          latestGeneration: s.latest_gen,
          missingVectors: missing?.n ?? 0,
          inactiveReferences: inactiveRefs?.n ?? 0,
          failedGenerations: failed?.n ?? 0,
          pendingJobs: pending?.n ?? 0,
          staleManifest,
          action: 'none',
        };
        if (needsRepair && options.repair && !(pending?.n)) {
          const g = Math.max(Number(s.latest_gen ?? 0), s.active_generation) + 1;
          const chunks = await this.publication.writeGeneration(tx, workspaceId, s.id, s.active_version_id!, g, model);
          await this.jobs.enqueue(tx, { workspaceId, kind: 'index_generation', refId: s.id, dedupeKey: `index:${s.id}:${g}:${model}`, payload: { generation: g, model, repair: true } });
          entry.action = `rebuild generation ${g} (${chunks} chunks)`;
        } else if (needsRepair) {
          entry.action = pending?.n ? 'waiting for running job' : 'repair needed';
        }
        out.push(entry);
      }
      if (options.repair) {
        await audit(tx, { workspaceId, userId, action: 'knowledge.reindex', targetType: 'workspace', targetId: workspaceId, metadata: { sources: out.length, force: Boolean(options.force) } });
      }
      return out;
    });
    if (options.repair) this.jobs.wake();
    this.logger.log({ workspace: redact(workspaceId), sources: report.length, repair: options.repair }, 'Knowledge reconcile finished');
    return { model, sources: report };
  }
}
