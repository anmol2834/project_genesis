/**
 * Real-model check (opt-in, costs a few hundred tokens): embeds the
 * multilingual fixture with the configured provider through the production
 * adapter (AiService.embedBatch, with its response validation) and checks
 * that Hindi, Hinglish and English buyer questions rank the intended item
 * first over the buyer projection text the indexer would embed.
 *
 *   $env:KNOWLEDGE_SEMANTIC = "1"; npm run test:knowledge-semantic
 *
 * Reads AI_PROVIDER / OPENAI_* from the environment or server/.env; never
 * prints the key. No database is used.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { aiConfig } from '../src/config/ai.config.js';
import { AiService } from '../src/infrastructure/ai/ai.service.js';
import { buildChunks } from '../src/modules/knowledge/domain/projection.js';
import { queryVariants } from '../src/modules/knowledge/domain/transliterate.js';
import { CATALOG, QUERIES } from './fixtures/multilingual-catalog.js';

const envFile = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envFile) && !process.env.OPENAI_API_KEY) process.loadEnvFile(envFile);
const enabled = process.env.KNOWLEDGE_SEMANTIC === '1' && process.env.AI_PROVIDER === 'openai' && Boolean(process.env.OPENAI_API_KEY);

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / Math.sqrt(na * nb);
};

describe.skipIf(!enabled)('real embedding model: Hindi / Hinglish / English retrieval', () => {
  it('ranks the intended item first for every query', async () => {
    const ai = new AiService(new ConfigService({ ai: aiConfig() }));
    const chunks = CATALOG.flatMap(buildChunks).filter((c) => c.projection === 'buyer');
    const docs = await ai.embedBatch(chunks.map((c) => c.content), { timeoutMs: 30_000 });
    // Same as production search: every query variant, best distance wins.
    const variants = QUERIES.map((q) => queryVariants(q.query));
    const flat = await ai.embedBatch(variants.flat(), { timeoutMs: 30_000 });
    let offset = 0;
    const queryVectors = variants.map((v) => {
      const out = flat.vectors.slice(offset, offset + v.length);
      offset += v.length;
      return out;
    });
    expect(docs.dimensions).toBe(1536);
    const results = QUERIES.map((q, i) => {
      const best = new Map<string, number>();
      chunks.forEach((c, j) => {
        const s = Math.max(...queryVectors[i].map((qv) => cosine(qv, docs.vectors[j])));
        best.set(c.entityId, Math.max(best.get(c.entityId) ?? -1, s));
      });
      const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
      return { ...q, top: ranked[0][0].replace(/^ent-/, ''), score: Number(ranked[0][1].toFixed(3)), margin: Number((ranked[0][1] - ranked[1][1]).toFixed(3)) };
    });
    console.table(results.map(({ lang, query, expect: want, top, score, margin }) => ({ lang, query, want, top, score, margin })));
    expect(results.filter((r) => r.top !== r.expect)).toEqual([]);
  });
});
