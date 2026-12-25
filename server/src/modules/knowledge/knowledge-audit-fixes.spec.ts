import { describe, expect, it, vi } from 'vitest';
import { inferInventoryClassification, targetFieldsFor } from './domain/field-schema.js';
import { buildRow, type BuildContext, type StagedRowUnit } from './domain/records.js';
import { expandQuerySynonymsForSearch, verifyCandidateRelevance, analyzeRequestedDemand } from './domain/relevance-verifier.js';
import { parseText, repairMojibakeText } from './domain/values.js';
import { KnowledgeCapabilityService } from './services/knowledge-capability.service.js';
import { KnowledgeIndexService } from './services/knowledge-index.service.js';
import { KnowledgeJobsService } from './services/knowledge-jobs.service.js';

describe('mojibake repair', () => {
  it('repairs UTF-8-decoded-as-CP1252 sequences without altering valid Unicode or Devanagari', () => {
    expect(repairMojibakeText('Stainless Steel Swing Bin (Size: Ã˜380Ã—H715mm)')).toBe(
      'Stainless Steel Swing Bin (Size: Ø380×H715mm)',
    );
    expect(repairMojibakeText('Lavazza PVD Rose Gold Towel Rod 24â€\u009d ')).toBe(
      'Lavazza PVD Rose Gold Towel Rod 24” ',
    );
    expect(repairMojibakeText('Ice Bucket (Size : Ø200x250mm)')).toBe('Ice Bucket (Size : Ø200x250mm)');
    expect(repairMojibakeText('₹10,900 · हैंड ड्रायर')).toBe('₹10,900 · हैंड ड्रायर');
    expect(parseText('Ã˜300Ã—H610mm').text).toBe('Ø300×H610mm');
  });
});

describe('inventory classification and ERP conflict safety', () => {
  it('does not classify finished accessory categories as spare_parts', () => {
    expect(inferInventoryClassification('Hotel Bathroom Accessories')).toBeNull();
    expect(inferInventoryClassification('Bathroom Accessories')).toBeNull();
    expect(inferInventoryClassification('Accessories')).toBeNull();
    expect(inferInventoryClassification('Spare Parts')).toBe('spare_parts');
    expect(inferInventoryClassification('Finish Goods')).toBe('finished_goods');
    expect(inferInventoryClassification('Raw Material')).toBe('raw_material');
  });

  function rowCtx(): BuildContext {
    return {
      categorySlug: 'products-services',
      businessType: 'product',
      fields: targetFieldsFor('products-services', 'product'),
      columns: [
        { id: 'c1', ordinal: 1, letter: 'A', headerPath: ['Product Code'], outcome: 'mapped', targetField: 'product.sku', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c2', ordinal: 2, letter: 'B', headerPath: ['Product Name'], outcome: 'mapped', targetField: 'product.name', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c3', ordinal: 3, letter: 'C', headerPath: ['Category'], outcome: 'mapped', targetField: 'product.category', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c4', ordinal: 4, letter: 'D', headerPath: ['Product Type'], outcome: 'attribute', targetField: null, attributeKey: 'attr.product_type', attributeType: 'text', unit: null, currency: null, basis: null, transform: null },
        { id: 'c5', ordinal: 5, letter: 'E', headerPath: ['MRP'], outcome: 'mapped', targetField: 'price.list_mrp', attributeKey: null, attributeType: null, unit: null, currency: 'INR', basis: 'per_unit', transform: null },
      ],
      importCurrency: 'INR',
      currencyConfirmed: true,
    };
  }

  function makeUnit(row: [string, string, string, string, string]): StagedRowUnit {
    const headers = ['Product Code', 'Product Name', 'Category', 'Product Type', 'MRP'];
    return {
      id: 'u1',
      regionKey: 's1:table:1',
      sheetName: 'Products',
      sourceRow: 2,
      hidden: false,
      cells: row.map((display, idx) => ({
        c: idx + 1,
        a: `${String.fromCharCode(65 + idx)}2`,
        raw: display,
        display,
        t: idx === 4 ? 'number' : 'string',
        h: [headers[idx]],
      })),
    };
  }

  it('keeps Finish Goods in Hotel Bathroom Accessories quotable as finished_goods', () => {
    const res = buildRow(
      makeUnit(['DBAS0066', 'Soap Dispenser (Size: 65 x 65 x 178mm)', 'Hotel Bathroom Accessories', 'Finish Goods', '2835']),
      rowCtx(),
    );
    const invRole = res.entity?.facts.find((f) => f.fieldKey === 'inventory_role')?.value.text;
    expect(invRole).toBe('finished_goods');
    const verdict = verifyCandidateRelevance(analyzeRequestedDemand('soap dispenser'), {
      entityKind: 'product_variant',
      code: 'DBAS0066',
      title: 'Soap Dispenser (Size: 65 x 65 x 178mm)',
      facts: [{ fieldKey: 'inventory_role', valueText: invRole }],
      observations: [{ kind: 'price', amount: '2835', valueState: 'value' }],
    });
    expect(verdict.accepted).toBe(true);
  });

  it('withholds conflicting spare_parts type when category & title show a finished product', () => {
    const res = buildRow(
      makeUnit(['DAHD0032', 'Hand Dryer', 'Hand Dryer', 'Spare Parts', '10900']),
      rowCtx(),
    );
    const invRole = res.entity?.facts.find((f) => f.fieldKey === 'inventory_role')?.value.text;
    expect(invRole).toBeUndefined();
    expect(res.issues.some((i) => i.code === 'inventory_role_conflict')).toBe(true);
  });

  it('marks true spare parts as spare_parts', () => {
    const res = buildRow(
      makeUnit(['DAHD63-MOTOR', 'Motor Suitable For Model DAHD0063', 'Spare Parts', 'Spare Parts', '6380']),
      rowCtx(),
    );
    const invRole = res.entity?.facts.find((f) => f.fieldKey === 'inventory_role')?.value.text;
    expect(invRole).toBe('spare_parts');
  });
});

describe('expandQuerySynonymsForSearch', () => {
  it('expands common commercial synonyms without duplicating the original query', () => {
    expect(expandQuerySynonymsForSearch('sensor faucet')).toContain('sensor tap');
    expect(expandQuerySynonymsForSearch('dustbin')).toContain('waste bin');
    expect(expandQuerySynonymsForSearch('paper towel dispenser')).toContain('paper dispenser');
    expect(expandQuerySynonymsForSearch('hand dryer')).not.toContain('hand dryer');
  });
});

describe('KnowledgeJobsService locking and single-flight tick guard', () => {
  it('uses direct FOR UPDATE SKIP LOCKED CTE without WindowAgg and prevents overlapping in-process claims', async () => {
    const sqlChunks: string[] = [];
    let activeClaims = 0;
    let maxConcurrentClaims = 0;
    const mockDb = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        activeClaims += 1;
        maxConcurrentClaims = Math.max(maxConcurrentClaims, activeClaims);
        await new Promise((r) => setTimeout(r, 20));
        const tx = {
          execute: vi.fn(async (query: { queryChunks?: unknown[] }) => {
            sqlChunks.push(JSON.stringify(query));
            return { rows: [] };
          }),
        };
        try {
          return await fn(tx);
        } finally {
          activeClaims -= 1;
        }
      }),
    };
    const svc = new KnowledgeJobsService(
      { isConfigured: true, getDb: () => mockDb } as never,
      { get: (_k: string, d: unknown) => d } as never,
    );
    await Promise.all([svc.tick(), svc.tick()]);
    expect(maxConcurrentClaims).toBe(1);
    const claimSql = sqlChunks.find((s) => s.includes('FOR UPDATE SKIP LOCKED')) ?? '';
    expect(claimSql).toContain('WITH pick AS');
    expect(claimSql).not.toContain('row_number()');
  });
});

describe('KnowledgeIndexService lease-loss abort', () => {
  it('stops embedding further waves if extendLease returns false', async () => {
    const embedBatch = vi.fn(async (inputs: string[]) => ({
      provider: 'mock',
      model: 'mock-deterministic-embedding-v1',
      dimensions: 1536,
      vectors: inputs.map(() => [1, 0]),
      promptTokens: 10,
    }));
    let waveCall = 0;
    const withTenant = vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: vi.fn(async (query: unknown) => {
          const s = JSON.stringify(query);
          if (s.includes('deleted_at, active_generation')) {
            return { rows: [{ deleted_at: null, active_generation: 0 }] };
          }
          if (s.includes('SELECT generation FROM knowledge_index_generations')) {
            return { rows: [] };
          }
          if (s.includes('SELECT id, content, content_hash, preprocessing_version')) {
            waveCall += 1;
            return {
              rows: [{ id: `c-${waveCall}`, content: `text-${waveCall}`, content_hash: `h-${waveCall}`, preprocessing_version: 'v1' }],
            };
          }
          if (s.includes('WITH ins AS')) {
            return { rows: [{ n: 1, marked: 1, ck: 1, total_embedded: waveCall }] };
          }
          return { rows: [] };
        }),
      };
      return fn(tx);
    });
    const svc = new KnowledgeIndexService(
      { withTenant } as never,
      { isProduction: false, isMockEmbedding: true, embeddingModel: 'mock-deterministic-embedding-v1', embeddingDimensions: 1536, embedBatch } as never,
      { get: (k: string, d: unknown) => (k === 'knowledge.embedBatchSize' ? 1 : k === 'knowledge.embedConcurrency' ? 1 : d) } as never,
      {} as never,
      {} as never,
    );
    const nowSpy = vi.spyOn(Date, 'now');
    let t = 1_000;
    nowSpy.mockImplementation(() => {
      t += 61_000;
      return t;
    });
    try {
      const res = await svc.runIndexJob(
        {
          id: 'j1',
          workspace_id: 'ws1',
          kind: 'index_generation',
          ref_id: 'src1',
          dedupe_key: 'd1',
          payload: { generation: 1, model: 'mock-deterministic-embedding-v1' },
          attempts: 1,
          max_attempts: 6,
          checkpoint: {},
          created_at: new Date().toISOString(),
        },
        async () => false,
      );
      expect(res.skipped).toBe('lease_lost');
      expect(embedBatch).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('KnowledgeCapabilityService fast path', () => {
  it('uses one-shot set-based sparse flagging when workspace has no concepts and no application facts', async () => {
    let txCalls = 0;
    const withTenant = vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
      txCalls += 1;
      const tx = {
        execute: vi.fn(async (query: unknown) => {
          const s = JSON.stringify(query);
          if (s.includes('deleted_at FROM knowledge_sources')) return { rows: [{ deleted_at: null }] };
          if (s.includes('has_concepts')) return { rows: [{ has_concepts: false, has_app_facts: false, total_entities: 5262 }] };
          if (s.includes('UPDATE knowledge_entities e')) return { rows: [{ id: 'e1' }, { id: 'e2' }] };
          return { rows: [] };
        }),
      };
      return fn(tx);
    });
    const svc = new KnowledgeCapabilityService({ withTenant } as never);
    const res = await svc.runEnrichCapabilitiesJob(
      {
        id: 'j2',
        workspace_id: 'ws1',
        kind: 'enrich_capabilities',
        ref_id: 'src1',
        dedupe_key: 'd2',
        payload: {},
        attempts: 1,
        max_attempts: 6,
        checkpoint: {},
        created_at: new Date().toISOString(),
      },
      async () => true,
    );
    expect(txCalls).toBe(1);
    expect(res).toEqual({ entitiesScanned: 5262, flaggedSparse: 2, linksProposed: 0, conceptsProposed: 0 });
  });
});
