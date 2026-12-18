/**
 * Deterministic Baseline & Regression Probe for RFQ worker execution,
 * commercial stock-shortfall verdicting, and batched tail efficiency (§1, §6, §7).
 */
import { describe, expect, it, vi } from 'vitest';
import { RfqParserService } from './services/rfq-parser.service.js';
import { RfqService } from './services/rfq.service.js';
import { KnowledgeRetrievalService } from '../knowledge/services/knowledge-retrieval.service.js';
import { KnowledgeCapabilityService } from '../knowledge/services/knowledge-capability.service.js';

function makeCsv(
  count: number,
  rowBuilder: (i: number) => { sku: string; desc: string; qty: number; unit: string; notes: string },
): Buffer {
  const lines = ['SKU,Description,Qty,Unit,Notes'];
  for (let i = 1; i <= count; i += 1) {
    const r = rowBuilder(i);
    lines.push(`${r.sku},"${r.desc}",${r.qty},${r.unit},${r.notes}`);
  }
  return Buffer.from(lines.join('\n'), 'utf8');
}

function extractSql(node: unknown): { text: string; params: unknown[] } {
  const params: unknown[] = [];
  const walk = (n: unknown): string => {
    if (n === null || n === undefined) return '';
    if (typeof n !== 'object') {
      params.push(n);
      return '$p';
    }
    const obj = n as { value?: unknown[]; queryChunks?: unknown[] };
    if (Array.isArray(obj.value)) return obj.value.map(String).join('');
    if (Array.isArray(obj.queryChunks)) return obj.queryChunks.map(walk).join('');
    params.push(n);
    return '$p';
  };
  return { text: walk(node).trim(), params };
}

async function runRfqProbe(opts: {
  name: string;
  csv: Buffer;
  exactHitCodes: Set<string>;
  stockQuantity?: string;
  priceAmount?: string;
  onDiscover?: () => void;
}) {
  const parser = new RfqParserService();
  const parsed = await parser.parseAttachment(`${opts.name}.csv`, 'csv', opts.csv);

  let executorCalls = 0;
  let discoverCalls = 0;
  let embedBatchCalls = 0;
  let totalEmbeddedInputs = 0;
  let firstLineUpdateAtDiscoverCount: number | null = null;
  let totalLineUpdates = 0;
  const committedUpdates: Array<Record<string, unknown>> = [];

  const wsId = '11111111-1111-4111-8111-111111111111';
  const rfqJobId = '22222222-2222-4222-8222-222222222222';
  const pendingRows = parsed.lines.map((l, idx) => ({
    line_id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    line_ordinal: l.lineOrdinal,
    line_key: l.lineKey,
    extracted_code: l.extractedCode,
    extracted_description: l.extractedDescription,
    quantity: l.quantity,
    unit: l.unit,
    requested_tier: l.requestedTier,
    shared_heading: l.sharedHeading,
    conditions: l.conditions,
    group_key: l.groupKey,
  }));

  const entityByCode = new Map<string, { id: string; code: string; title: string }>();
  for (const code of opts.exactHitCodes) {
    entityByCode.set(code.toLowerCase(), {
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(entityByCode.size + 1).padStart(12, '0')}`,
      code,
      title: `Verified Product ${code}`,
    });
  }

  const fakeTx = {
    execute: vi.fn(async (queryNode: unknown) => {
      executorCalls += 1;
      const { text, params } = extractSql(queryNode);
      const low = text.toLowerCase();

      if (low.includes('from rfq_jobs') && low.includes('effective_audience')) {
        return {
          rows: [
            {
              id: rfqJobId,
              effective_audience: 'buyer',
              status: 'queued',
              cancelled_at: null,
              total_lines: pendingRows.length,
              manifest: parsed.manifest,
              attachment_ids: [],
              phase: 'matching',
            },
          ],
        };
      }
      if (low.includes('cancelled_at is null') && low.includes('from rfq_jobs')) {
        return { rows: [{ active: true }] };
      }
      if (low.includes('from rfq_lines l') && low.includes('join rfq_line_results r')) {
        return { rows: pendingRows };
      }
      if (low.includes('jsonb_to_recordset') && low.includes('lower(e.entity_key) = r.code_lower')) {
        const jsonParam = params.find((p): p is string => typeof p === 'string' && p.startsWith('['));
        const hitRows: Array<{ i: number; id: string; entity_key: string; title: string; entity_kind: string }> = [];
        if (jsonParam) {
          const items = JSON.parse(jsonParam) as Array<{ i: number; code_lower: string }>;
          for (const it of items) {
            const ent = entityByCode.get(it.code_lower);
            if (ent) hitRows.push({ i: it.i, id: ent.id, entity_key: ent.code, title: ent.title, entity_kind: 'product_variant' });
          }
        }
        return { rows: hitRows };
      }
      if (low.includes('from knowledge_commercial_observations') && low.includes('entity_id = any')) {
        const rows: Array<Record<string, unknown>> = [];
        for (const ent of entityByCode.values()) {
          rows.push({
            entity_id: ent.id,
            observation_kind: 'price',
            value_state: 'value',
            amount: opts.priceAmount ?? '4100',
            currency: 'INR',
            quantity: null,
            unit: 'pcs',
            basis: 'per_unit',
            price_list_scope: null,
            min_quantity: null,
            reservations_deducted: null,
            valid_from: null,
            valid_to: null,
            location: 'default',
            observed_at: new Date().toISOString(),
            evidence_id: 'eeeeeeee-eeee-4eee-8eee-000000000002',
          });
          rows.push({
            entity_id: ent.id,
            observation_kind: 'stock_sellable',
            value_state: 'value',
            amount: null,
            currency: null,
            quantity: opts.stockQuantity ?? '1',
            unit: 'pcs',
            basis: null,
            price_list_scope: null,
            min_quantity: null,
            reservations_deducted: true,
            valid_from: null,
            valid_to: null,
            location: 'default',
            observed_at: new Date().toISOString(),
            evidence_id: 'eeeeeeee-eeee-4eee-8eee-000000000003',
          });
        }
        return { rows };
      }
      if (low.includes('from knowledge_embeddings') && low.includes('exists')) {
        return { rows: [{ exists: true }] };
      }
      if (low.includes('update rfq_line_results')) {
        if (firstLineUpdateAtDiscoverCount === null) {
          firstLineUpdateAtDiscoverCount = discoverCalls;
        }
        totalLineUpdates += 1;
        const jsonParam = params.find((p): p is string => typeof p === 'string' && p.startsWith('['));
        if (jsonParam) {
          try {
            const parsedBatch = JSON.parse(jsonParam) as Array<Record<string, unknown>>;
            committedUpdates.push(...parsedBatch);
          } catch {
            // ignore
          }
        }
        return { rows: [] };
      }
      if (low.includes('with latest as') && low.includes('from rfq_line_results')) {
        const verified = committedUpdates.filter((u) => u.status === 'verified').length;
        const clarification = committedUpdates.filter((u) => u.status === 'clarification_needed').length;
        const unmatched = committedUpdates.filter((u) => u.status === 'no_verified_match').length;
        const failed = committedUpdates.filter((u) => u.status === 'failed').length;
        return {
          rows: [
            {
              total: pendingRows.length,
              processed: committedUpdates.length,
              verified,
              clarification,
              unmatched,
              failed,
            },
          ],
        };
      }
      if (low.includes('select concat_ws')) {
        return { rows: [{ fp: '1:1:100:0:0' }] };
      }
      return { rows: [] };
    }),
  };

  const fakeDb = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
    getDb: () => fakeTx,
    isConfigured: true,
  };

  const fakeAi = {
    provider: 'openai',
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536,
    embedBatch: vi.fn(async (inputs: string[]) => {
      embedBatchCalls += 1;
      totalEmbeddedInputs += inputs.length;
      return {
        provider: 'openai',
        model: 'text-embedding-3-small',
        dimensions: 1536,
        vectors: inputs.map(() => Array.from({ length: 8 }, () => 0.1)),
        promptTokens: inputs.length * 8,
      };
    }),
  };

  const capabilitySvc = new KnowledgeCapabilityService(fakeDb as never, fakeAi as never);
  const retrievalSvc = new KnowledgeRetrievalService(fakeDb as never, fakeAi as never, capabilitySvc);
  const origDiscover = retrievalSvc.discover.bind(retrievalSvc);
  vi.spyOn(retrievalSvc, 'discover').mockImplementation(async (...args) => {
    discoverCalls += 1;
    opts.onDiscover?.();
    return origDiscover(...args);
  });
  const origDiscoverBatch = retrievalSvc.discoverBatch.bind(retrievalSvc);
  vi.spyOn(retrievalSvc, 'discoverBatch').mockImplementation(async (...args) => {
    discoverCalls += 1;
    opts.onDiscover?.();
    return origDiscoverBatch(...args);
  });

  const rfqSvc = new RfqService(
    fakeDb as never,
    {} as never,
    parser,
    retrievalSvc,
    { enqueue: vi.fn(), wake: vi.fn() } as never,
    { get: () => true } as never,
  );

  await rfqSvc.runProcessRfqJob(
    {
      id: '33333333-3333-4333-8333-333333333333',
      workspace_id: wsId,
      kind: 'process_rfq',
      ref_id: rfqJobId,
      dedupe_key: 'rfq:test',
      payload: { rfqJobId, revision: 1 },
      attempts: 1,
      max_attempts: 3,
      checkpoint: {},
      created_at: new Date().toISOString(),
    },
    async () => true,
  );

  return {
    name: opts.name,
    inputRows: parsed.lines.length,
    discoverCalls,
    embedBatchCalls,
    totalEmbeddedInputs,
    executorCalls,
    firstLineUpdateAtDiscoverCount: firstLineUpdateAtDiscoverCount ?? 0,
    totalLineUpdates,
    committedUpdates,
  };
}

describe('RFQ Performance & Commercial Verdict Baseline Probe', () => {
  it('measures all 5 1,000-row CSV fixtures and short-stock commercial regression', async () => {
    const exactCodes = new Set(Array.from({ length: 1000 }, (_, i) => `HD-${i + 1}`));
    const evenCodes = new Set(Array.from({ length: 500 }, (_, i) => `HD-${(i + 1) * 2}`));

    const f1 = await runRfqProbe({
      name: '1000_exact_short_stock',
      csv: makeCsv(1000, (i) => ({ sku: `HD-${i}`, desc: `ceiling fan description ${i}`, qty: 5, unit: 'pcs', notes: 'Priority' })),
      exactHitCodes: exactCodes,
      priceAmount: '4100',
      stockQuantity: '1',
    });

    const f2 = await runRfqProbe({
      name: '1000_distinct_descriptions',
      csv: makeCsv(1000, (i) => ({ sku: '', desc: `ceiling fan description ${i}`, qty: 5, unit: 'pcs', notes: 'Priority' })),
      exactHitCodes: new Set(),
    });

    const f3 = await runRfqProbe({
      name: '10_repeated_descriptions',
      csv: makeCsv(1000, (i) => ({ sku: '', desc: `ceiling fan description ${i % 10}`, qty: 5, unit: 'pcs', notes: 'Priority' })),
      exactHitCodes: new Set(),
    });

    const f4 = await runRfqProbe({
      name: '500_exact_plus_500_unique',
      csv: makeCsv(1000, (i) => ({
        sku: i % 2 === 0 ? `HD-${i}` : '',
        desc: `ceiling fan description ${i}`,
        qty: 5,
        unit: 'pcs',
        notes: 'Priority',
      })),
      exactHitCodes: evenCodes,
      priceAmount: '4100',
      stockQuantity: '10',
    });

    const f5 = await runRfqProbe({
      name: '1000_unknown_explicit_codes',
      csv: makeCsv(1000, (i) => ({ sku: `HD-${i}`, desc: `ceiling fan description ${i}`, qty: 5, unit: 'pcs', notes: 'Priority' })),
      exactHitCodes: new Set(),
    });

    const summary = [f1, f2, f3, f4, f5].map((r) => ({
      fixture: r.name,
      discoverCalls: r.discoverCalls,
      embedBatchCalls: r.embedBatchCalls,
      executorCalls: r.executorCalls,
      discoverBeforeFirstWrite: r.firstLineUpdateAtDiscoverCount,
      sampleStatus: r.committedUpdates[0]?.status,
      sampleVerdict: r.committedUpdates[0]?.verdict,
    }));

    console.log('[RFQ_PROBE_METRICS]', JSON.stringify(summary, null, 2));
    expect(f1.inputRows).toBe(1000);
    expect(f2.inputRows).toBe(1000);
    expect(f3.inputRows).toBe(1000);
    expect(f4.inputRows).toBe(1000);
    expect(f5.inputRows).toBe(1000);

    // 1. Commercial shortfall regression: verified price stays visible, status MUST be clarification_needed (NEVER verified)
    expect(f1.embedBatchCalls).toBe(0);
    expect(f1.discoverCalls).toBe(0);
    expect(f1.committedUpdates[0]?.status).toBe('clarification_needed');
    expect(f1.committedUpdates[0]?.verdict).toBe('verified_price_stock_short');
    expect((f1.committedUpdates[0]?.commercial_summary as { unitPrice?: string })?.unitPrice).toBe('4100');
    expect(f1.committedUpdates[0]?.next_action).toBe(
      '₹4,100 per unit. 1 of 5 available. Should I quote 1 or check availability for the remaining 4?',
    );

    // 2. 1,000 distinct descriptions: 16 batched embedBatch calls (vs 1,000 before) and <100 SQL calls (vs 7,075 before)
    expect(f2.embedBatchCalls).toBe(16);
    expect(f2.executorCalls).toBeLessThan(100);

    // 3. 10 repeated descriptions across 1,000 rows: 1 embedBatch call (vs 10 before)
    expect(f3.embedBatchCalls).toBe(1);
    expect(f3.executorCalls).toBeLessThan(25);

    // 4. 500 exact + 500 unique: exact hits commit BEFORE ANY discovery wave runs (discoverBeforeFirstWrite === 0)
    expect(f4.firstLineUpdateAtDiscoverCount).toBe(0);
    expect(f4.embedBatchCalls).toBe(8);
    expect(f4.executorCalls).toBeLessThan(60);

    // 5. Unknown explicit codes with useful descriptions are NOT silently dropped
    expect(f5.embedBatchCalls).toBe(16);
    expect(f5.discoverCalls).toBeGreaterThan(0);
  });

  it('tracks cumulative demand across repeated SKU lines and preserves long-spec groupKey separation', async () => {
    const parser = new RfqParserService();
    // Two descriptions identical for first 250 chars, differing only after char 250!
    const prefix = 'High efficiency industrial brushless DC exhaust fan motor housing '.repeat(4);
    expect(prefix.length).toBeGreaterThan(240);
    const longCsv = Buffer.from(
      [
        'SKU,Description,Qty,Unit,Notes',
        `,"${prefix} 240V IP65 outdoor grade",2,pcs,Roof section`,
        `,"${prefix} 415V IP54 indoor grade",2,pcs,Basement section`,
      ].join('\n'),
      'utf8',
    );
    const parsedLong = await parser.parseAttachment('long-spec.csv', 'csv', longCsv);
    expect(parsedLong.lines.length).toBe(2);
    expect(parsedLong.lines[0].groupKey).not.toBe(parsedLong.lines[1].groupKey);

    // Cumulative stock across repeated SKU lines: 5 sellable total, two lines each asking for 3 -> line 1 verified, line 2 short (2 of 3 available)!
    const repeatSkuCsv = Buffer.from(
      [
        'SKU,Description,Qty,Unit,Notes',
        'HD-1,Hand Dryer,3,pcs,Floor 1',
        'HD-1,Hand Dryer,3,pcs,Floor 2',
      ].join('\n'),
      'utf8',
    );
    const repeatRes = await runRfqProbe({
      name: 'cumulative_demand_sku',
      csv: repeatSkuCsv,
      exactHitCodes: new Set(['HD-1']),
      priceAmount: '4100',
      stockQuantity: '5',
    });
    expect(repeatRes.committedUpdates.length).toBe(2);
    expect(repeatRes.committedUpdates[0]?.status).toBe('verified');
    expect(repeatRes.committedUpdates[0]?.verdict).toBe('verified_match');
    expect(repeatRes.committedUpdates[1]?.status).toBe('clarification_needed');
    expect(repeatRes.committedUpdates[1]?.verdict).toBe('verified_price_stock_short');
    expect(repeatRes.committedUpdates[1]?.next_action).toBe(
      '₹4,100 per unit. 2 of 3 available. Should I quote 2 or check availability for the remaining 1?',
    );
  });
});
