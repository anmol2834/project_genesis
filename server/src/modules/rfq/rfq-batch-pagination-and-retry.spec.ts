/**
 * Release-gate regression suite for:
 *  - 105-line RFQ pagination (10 rows/page -> 10 pages of 10 + page 11 of 5)
 *  - Durable per-line deselection across reload & quoting from page 1 (105 -> 104, and re-include -> 105)
 *  - 105-line mixed outcomes (98 verified, 4 ambiguous, 2 unmatched, 1 failed) with selective failed-only retry
 *  - Scale & latency benchmark across 1, 10, 105, and 1,000 RFQ rows
 */
import { describe, expect, it, vi } from 'vitest';
import { RfqParserService } from './services/rfq-parser.service.js';
import { RfqService } from './services/rfq.service.js';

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

interface LineRow {
  id: string;
  rfq_job_id: string;
  line_ordinal: number;
  line_key: string;
  sheet_name: string | null;
  page_number: number | null;
  row_ordinal: number | null;
  raw_text: string;
  extracted_code: string | null;
  extracted_description: string;
  quantity: string | null;
  unit: string | null;
  requested_tier: string | null;
  is_duplicate: boolean;
}

interface ResultRow {
  rfq_line_id: string;
  rfq_job_id: string;
  revision: number;
  status: 'pending' | 'verified' | 'clarification_needed' | 'no_verified_match' | 'failed';
  route_used: string | null;
  candidate_entity_id: string | null;
  candidate_code: string | null;
  candidate_title: string | null;
  candidates: unknown[];
  commercial_summary: Record<string, unknown>;
  verdict: string;
  missing_data: string[];
  next_action: string | null;
  evidence_refs: unknown[];
}

function createRfqHarness(totalLines: number, mode: 'all_verified' | 'mixed_98_4_2_1') {
  const ws = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const jobId = '33333333-3333-4333-8333-333333333333';

  const lines: LineRow[] = [];
  const results: ResultRow[] = [];

  for (let i = 1; i <= totalLines; i += 1) {
    const lineId = `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`;
    const entId = `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`;
    const code = `SKU-${String(i).padStart(4, '0')}`;
    lines.push({
      id: lineId,
      rfq_job_id: jobId,
      line_ordinal: i,
      line_key: `csv:r${i + 1}`,
      sheet_name: 'Sheet1',
      page_number: null,
      row_ordinal: i + 1,
      raw_text: `${code}, Item ${i}, 5, pcs`,
      extracted_code: code,
      extracted_description: `Industrial Item ${i}`,
      quantity: '5',
      unit: 'pcs',
      requested_tier: null,
      is_duplicate: false,
    });

    let status: ResultRow['status'] = 'verified';
    let verdict = 'verified_match';
    if (mode === 'mixed_98_4_2_1') {
      if (i <= 98) {
        status = 'verified';
        verdict = 'verified_match';
      } else if (i <= 102) {
        status = 'clarification_needed';
        verdict = 'ambiguous';
      } else if (i <= 104) {
        status = 'no_verified_match';
        verdict = 'no_verified_match';
      } else {
        status = 'failed';
        verdict = 'retrieval_failed';
      }
    }

    results.push({
      rfq_line_id: lineId,
      rfq_job_id: jobId,
      revision: 1,
      status,
      route_used: status === 'failed' ? 'discovery_error' : 'exact',
      candidate_entity_id: status === 'verified' || status === 'clarification_needed' ? entId : null,
      candidate_code: status === 'verified' || status === 'clarification_needed' ? code : null,
      candidate_title: status === 'verified' || status === 'clarification_needed' ? `Industrial Item ${i}` : null,
      candidates: [],
      commercial_summary: {
        unitPrice: status === 'verified' ? '1000' : null,
        currency: 'INR',
        basis: 'per_unit',
        quantity: '5',
        lineTotal: status === 'verified' ? '5000.00' : null,
        stockStatus: 'sufficient',
        excluded: false,
      },
      verdict,
      missing_data: status === 'failed' ? ['retrieval_unavailable'] : [],
      next_action: status === 'verified' ? null : 'Resolve',
      evidence_refs: [],
    });
  }

  const latestByLine = () => {
    const map = new Map<string, ResultRow>();
    for (const r of results) {
      const prev = map.get(r.rfq_line_id);
      if (!prev || r.revision >= prev.revision) map.set(r.rfq_line_id, r);
    }
    return map;
  };

  let enqueuedPayload: Record<string, unknown> | null = null;

  const fakeTx = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSql(sqlQuery);
      const low = text.toLowerCase();

      if (low.includes('from rfq_jobs')) {
        const latest = [...latestByLine().values()];
        return {
          rows: [
            {
              id: jobId,
              thread_id: null,
              turn_id: null,
              attachment_id: null,
              effective_audience: 'buyer',
              status: 'completed',
              catalogue_revision: '1:1',
              total_regions: 1,
              total_lines: lines.length,
              processed_lines: lines.length,
              verified_count: latest.filter((r) => r.status === 'verified').length,
              clarification_count: latest.filter((r) => r.status === 'clarification_needed').length,
              unmatched_count: latest.filter((r) => r.status === 'no_verified_match').length,
              failed_count: latest.filter((r) => r.status === 'failed').length,
              manifest: {},
              summary_text: null,
              created_by: userId,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              completed_at: new Date().toISOString(),
            },
          ],
        };
      }

      if (low.includes('select count(*)::int as n from latest')) {
        const latest = [...latestByLine().values()];
        const statusFilter = params.find(
          (p): p is string =>
            typeof p === 'string' &&
            ['pending', 'verified', 'clarification_needed', 'no_verified_match', 'failed'].includes(p),
        );
        const filtered = statusFilter ? latest.filter((r) => r.status === statusFilter) : latest;
        return { rows: [{ n: filtered.length }] };
      }

      if (low.includes('from rfq_lines l') && low.includes('join latest r')) {
        const latest = latestByLine();
        const statusFilter = params.find(
          (p): p is string =>
            typeof p === 'string' &&
            ['pending', 'verified', 'clarification_needed', 'no_verified_match', 'failed'].includes(p),
        );
        const numParams = params.filter((p): p is number => typeof p === 'number');
        const limit = numParams.at(-2) ?? 10;
        const offset = numParams.at(-1) ?? 0;
        const joined = lines
          .map((l) => ({ l, r: latest.get(l.id)! }))
          .filter(({ r }) => (!statusFilter ? true : r.status === statusFilter))
          .slice(offset, offset + limit);
        return {
          rows: joined.map(({ l, r }) => ({
            line_id: l.id,
            line_ordinal: l.line_ordinal,
            line_key: l.line_key,
            sheet_name: l.sheet_name,
            page_number: l.page_number,
            row_ordinal: l.row_ordinal,
            raw_text: l.raw_text,
            extracted_code: l.extracted_code,
            extracted_description: l.extracted_description,
            quantity: l.quantity,
            unit: l.unit,
            requested_tier: l.requested_tier,
            is_duplicate: l.is_duplicate,
            status: r.status,
            route_used: r.route_used,
            candidate_entity_id: r.candidate_entity_id,
            candidate_code: r.candidate_code,
            candidate_title: r.candidate_title,
            candidates: r.candidates,
            commercial_summary: r.commercial_summary,
            verdict: r.verdict,
            missing_data: r.missing_data,
            next_action: r.next_action,
            evidence_refs: r.evidence_refs,
            revision: r.revision,
          })),
        };
      }

      if (low.includes('from rfq_lines') && low.includes('for update')) {
        const lid = params.find((p): p is string => typeof p === 'string' && lines.some((l) => l.id === p));
        const found = lines.find((l) => l.id === lid);
        return { rows: found ? [found] : [] };
      }

      if (low.includes('from rfq_line_results') && low.includes('order by revision desc limit 1')) {
        const lid = params.find((p): p is string => typeof p === 'string' && lines.some((l) => l.id === p));
        const found = lid ? latestByLine().get(lid) : null;
        return { rows: found ? [found] : [] };
      }

      if (low.includes('select coalesce(max(revision), 1)::int as max_rev')) {
        const maxRev = results.reduce((m, r) => Math.max(m, r.revision), 1);
        return { rows: [{ max_rev: maxRev }] };
      }

      if (low.includes('insert into rfq_line_results') && low.includes('returning rfq_line_id')) {
        const latest = [...latestByLine().values()];
        const nextRev = Number(params.find((p) => typeof p === 'number') ?? 2);
        let targets: ResultRow[] = [];
        if (low.includes("where status = 'failed'")) {
          targets = latest.filter((r) => r.status === 'failed');
        } else if (low.includes("where status = 'no_verified_match'")) {
          targets = latest.filter((r) => r.status === 'no_verified_match');
        } else if (low.includes("status in ('failed','no_verified_match')")) {
          targets = latest.filter((r) => r.status === 'failed' || r.status === 'no_verified_match');
        }
        for (const t of targets) {
          results.push({
            ...t,
            revision: nextRev,
            status: 'pending',
            verdict: 'pending',
          });
        }
        return { rows: targets.map((t) => ({ rfq_line_id: t.rfq_line_id })) };
      }

      if (low.includes('insert into rfq_line_results') && low.includes("'human_override'")) {
        const lid = String(params[2]);
        const nextRev = Number(params[3]);
        const status = String(params[4]) as ResultRow['status'];
        const entityId = (params[5] as string | null) ?? null;
        const entityCode = (params[6] as string | null) ?? null;
        const entityTitle = (params[7] as string | null) ?? null;
        const summaryJson = JSON.parse(String(params[9])) as Record<string, unknown>;
        const verdict = String(params[10]);
        results.push({
          rfq_line_id: lid,
          rfq_job_id: jobId,
          revision: nextRev,
          status,
          route_used: 'human_override',
          candidate_entity_id: entityId,
          candidate_code: entityCode,
          candidate_title: entityTitle,
          candidates: [],
          commercial_summary: summaryJson,
          verdict,
          missing_data: [],
          next_action: null,
          evidence_refs: [],
        });
        return { rows: [] };
      }

      return { rows: [] };
    }),
  };

  const fakeDb = {
    withTenant: vi.fn(async (_ws: string, fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
  };

  const fakeRetrieval = {
    getEntitySnapshot: vi.fn(async (_ws: string, entityId: string) => {
      const idx = Number(entityId.slice(-4));
      return {
        entity: {
          id: entityId,
          entity_key: `SKU-${String(idx).padStart(4, '0')}`,
          title: `Industrial Item ${idx}`,
          entity_kind: 'product_variant',
          evidence_id: `ev-${idx}`,
        },
        observations: [
          {
            kind: 'price',
            valueState: 'value',
            amount: '1000',
            currency: 'INR',
            basis: 'per_unit',
            scope: 'public',
            minQuantity: null,
            validFrom: null,
            validTo: null,
            observedAt: new Date().toISOString(),
            evidenceId: `ev-p-${idx}`,
          },
          {
            kind: 'stock_sellable',
            valueState: 'value',
            quantity: '500',
            unit: 'pcs',
            location: 'default',
            reservationsDeducted: true,
            observedAt: new Date().toISOString(),
            evidenceId: `ev-s-${idx}`,
          },
        ],
      };
    }),
  };

  const fakeJobs = {
    enqueue: vi.fn(async (_tx: unknown, job: { payload: Record<string, unknown> }) => {
      enqueuedPayload = job.payload;
    }),
    wake: vi.fn(),
  };

  const rfq = new RfqService(
    fakeDb as never,
    {} as never,
    new RfqParserService(),
    fakeRetrieval as never,
    fakeJobs as never,
  );

  return {
    ws,
    userId,
    jobId,
    rfq,
    lines,
    results,
    latestByLine,
    getEnqueuedPayload: () => enqueuedPayload,
  };
}

describe('RFQ 105-Line Pagination, Durable Deselection, Selective Failed-Only Retry & Scale Benchmark', () => {
  it('105 exact demands paginate in pages of 10 (10x10 + 5); deselecting line 101 persists across reload (104 active) and re-including restores 105', async () => {
    const h = createRfqHarness(105, 'all_verified');

    const p1 = await h.rfq.listLines(h.ws, h.jobId, 'buyer', { page: 1, pageSize: 10 }, { userId: h.userId, canViewAll: false });
    expect(p1.total).toBe(105);
    expect(p1.items).toHaveLength(10);
    expect(p1.items[0].lineOrdinal).toBe(1);
    expect(p1.items[9].lineOrdinal).toBe(10);

    const p11 = await h.rfq.listLines(h.ws, h.jobId, 'buyer', { page: 11, pageSize: 10 }, { userId: h.userId, canViewAll: false });
    expect(p11.items).toHaveLength(5);
    expect(p11.items[0].lineOrdinal).toBe(101);
    expect(p11.items[4].lineOrdinal).toBe(105);

    // Before deselection: all 105 lines are included (not excluded)
    expect([...h.latestByLine().values()].filter((r) => !r.commercial_summary.excluded)).toHaveLength(105);

    // Deselect line 101 on page 11
    const line101 = p11.items[0];
    await h.rfq.patchLineDecision(h.ws, h.userId, h.jobId, line101.lineId, 'buyer', { exclude: true }, false);

    // Reload page 11 & verify line 101 stays excluded; active count across full set is 104!
    const p11After = await h.rfq.listLines(h.ws, h.jobId, 'buyer', { page: 11, pageSize: 10 }, { userId: h.userId, canViewAll: false });
    expect(p11After.items[0].commercialSummary.excluded).toBe(true);
    expect([...h.latestByLine().values()].filter((r) => !r.commercial_summary.excluded)).toHaveLength(104);

    // Re-include line 101 (exclude: false) -> restores verified status & 105 active lines!
    await h.rfq.patchLineDecision(h.ws, h.userId, h.jobId, line101.lineId, 'buyer', { exclude: false }, false);
    const p11Restored = await h.rfq.listLines(h.ws, h.jobId, 'buyer', { page: 11, pageSize: 10 }, { userId: h.userId, canViewAll: false });
    expect(p11Restored.items[0].commercialSummary.excluded).toBe(false);
    expect(p11Restored.items[0].status).toBe('verified');
    expect([...h.latestByLine().values()].filter((r) => !r.commercial_summary.excluded)).toHaveLength(105);
  });

  it('105 demands with 98 confirmed, 4 ambiguous, 2 unmatched and 1 failed: retryFailed retries ONLY the 1 failed line', async () => {
    const h = createRfqHarness(105, 'mixed_98_4_2_1');
    const jobBefore = await h.rfq.getJob(h.ws, h.jobId, 'buyer', { userId: h.userId, canViewAll: false });
    expect(jobBefore.verifiedCount).toBe(98);
    expect(jobBefore.clarificationCount).toBe(4);
    expect(jobBefore.unmatchedCount).toBe(2);
    expect(jobBefore.failedCount).toBe(1);

    const retried = await h.rfq.retryFailed(h.ws, h.userId, h.jobId, false);
    expect(retried.retriedLines).toBe(1);

    // Verify ONLY line 105 moved to pending revision 2; all 98 verified, 4 ambiguous, 2 unmatched stayed revision 1 untouched!
    const latest = h.latestByLine();
    expect(latest.get(h.lines[104].id)?.status).toBe('pending');
    expect(latest.get(h.lines[104].id)?.revision).toBe(2);
    expect([...latest.values()].filter((r) => r.status === 'verified')).toHaveLength(98);
    expect([...latest.values()].filter((r) => r.status === 'clarification_needed')).toHaveLength(4);
    expect([...latest.values()].filter((r) => r.status === 'no_verified_match')).toHaveLength(2);
    expect(h.getEnqueuedPayload()).toEqual({ rfqJobId: h.jobId, revision: 2 });
  });

  it('Scale & latency probe: parses 1, 10, 105, and 1,000 CSV demand rows cleanly within budget', async () => {
    const parser = new RfqParserService();
    const metrics: Array<{ rows: number; parsed: number; ms: number }> = [];
    for (const count of [1, 10, 105, 1000]) {
      const csvRows = ['SKU,Description,Qty,Unit'];
      for (let i = 1; i <= count; i += 1) {
        csvRows.push(`SKU-${String(i).padStart(4, '0')},Industrial Dispenser Model ${i},${(i % 20) + 1},units`);
      }
      const buf = Buffer.from(csvRows.join('\n'), 'utf8');
      const t0 = performance.now();
      const parsed = await parser.parseAttachment(`batch-${count}.csv`, 'csv', buf);
      const ms = Math.round((performance.now() - t0) * 100) / 100;
      expect(parsed.lines).toHaveLength(count);
      metrics.push({ rows: count, parsed: parsed.lines.length, ms });
    }
    // 1,000-row parse must stay well under 2 seconds even on single thread
    expect(metrics.find((m) => m.rows === 1000)!.ms).toBeLessThan(2000);
    // Log sanitized numeric timing summary for benchmark report
    console.log('[BENCHMARK_RFQ_PARSE]', JSON.stringify(metrics));
  });
});
