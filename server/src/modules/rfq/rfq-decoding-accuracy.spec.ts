import { describe, expect, it, vi } from 'vitest';
import { getBundledFontFaceCss } from '../../infrastructure/pdf/pdf.service.js';
import { CommercialPricingService } from '../pricing/services/commercial-pricing.service.js';
import { RfqParserService } from './services/rfq-parser.service.js';
import { RfqService } from './services/rfq.service.js';

describe('RFQ decoding accuracy, confirmation safety, and bulk performance', () => {
  it('decodes section headers, preserves unparsed/ambiguous quantities for confirmation, and excludes subtotals', async () => {
    const parser = new RfqParserService();
    const csv = [
      'SKU,Description,Qty,Unit,Notes',
      'SECTION A: WASHROOM ACCESSORIES,,,,',
      'DAHD0032,Hand Dryer SS304,10,pcs,Ground floor',
      'DAST0015-B,Sensor Tap Black,10-15,pcs,Confirm final site count',
      'DAST0016-RG,Sensor Tap Rose Gold,TBD,pcs,Pending approval',
      ',DAHD0061 + DAHD0063,20,pcs,Split across 2 towers',
      ',Grand Total,45,,',
    ].join('\n');

    const parsed = await parser.parseAttachment('site-boq.csv', 'csv', Buffer.from(csv, 'utf8'));

    // Section banner and Grand Total must NOT become phantom demand lines
    expect(parsed.lines.some((l) => /section a/i.test(l.extractedDescription))).toBe(false);
    expect(parsed.lines.some((l) => /grand total/i.test(l.extractedDescription))).toBe(false);

    // Exact clean line inherits the section heading
    const cleanLine = parsed.lines.find((l) => l.extractedCode === 'DAHD0032');
    expect(cleanLine).toBeDefined();
    expect(cleanLine?.quantity).toBe('10');
    expect(cleanLine?.sharedHeading).toBe('SECTION A: WASHROOM ACCESSORIES');
    expect(cleanLine?.conditions.needsHumanReview).toBeUndefined();

    // Ambiguous range & TBD quantities are NEVER guessed and ALWAYS flagged for confirmation
    const rangeLine = parsed.lines.find((l) => l.extractedCode === 'DAST0015-B');
    expect(rangeLine).toBeDefined();
    expect(rangeLine?.quantity).toBeNull();
    expect(rangeLine?.conditions.unparsedQuantityRaw).toBe('10-15');
    expect(rangeLine?.conditions.needsHumanReview).toBe(true);

    const tbdLine = parsed.lines.find((l) => l.extractedCode === 'DAST0016-RG');
    expect(tbdLine).toBeDefined();
    expect(tbdLine?.quantity).toBeNull();
    expect(tbdLine?.conditions.unparsedQuantityRaw).toBe('TBD');
    expect(tbdLine?.conditions.needsHumanReview).toBe(true);

    // Multi-SKU row with a single shared quantity flags needsAllocation instead of duplicating 20 twice
    const splitA = parsed.lines.find((l) => l.extractedCode === 'DAHD0061');
    const splitB = parsed.lines.find((l) => l.extractedCode === 'DAHD0063');
    expect(splitA).toBeDefined();
    expect(splitB).toBeDefined();
    expect(splitA?.quantity).toBeNull();
    expect(splitB?.quantity).toBeNull();
    expect(splitA?.conditions.needsAllocation).toBe(true);
    expect(splitB?.conditions.needsAllocation).toBe(true);
    expect(splitA?.conditions.sharedRowQuantity).toBe('20');
  });

  it('never marks parser-flagged RFQ lines as verified even when SKU and price match exactly', async () => {
    const persistedUpdates: Array<Record<string, unknown>> = [];
    const mockDb = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: { execute: (q: unknown) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
        const tx = {
          execute: vi.fn(async (query: { queryChunks?: unknown[] }) => {
            const rawText = JSON.stringify(query);
            if (rawText.includes('FROM rfq_jobs')) {
              return {
                rows: [
                  {
                    id: 'job-1',
                    effective_audience: 'buyer',
                    status: 'queued',
                    cancelled_at: null,
                    manifest: { unreadableRegions: [] },
                  },
                ],
              };
            }
            if (rawText.includes('FROM rfq_lines')) {
              return {
                rows: [
                  {
                    line_id: 'line-clean',
                    line_ordinal: 1,
                    line_key: 'r2',
                    extracted_code: 'DAHD0032',
                    extracted_description: 'Hand Dryer',
                    quantity: '10',
                    unit: 'pcs',
                    requested_tier: null,
                    shared_heading: null,
                    conditions: {},
                    group_key: 'g1',
                  },
                  {
                    line_id: 'line-ambig',
                    line_ordinal: 2,
                    line_key: 'r3',
                    extracted_code: 'DAST0015-B',
                    extracted_description: 'Sensor Tap',
                    quantity: null,
                    unit: 'pcs',
                    requested_tier: null,
                    shared_heading: null,
                    conditions: { unparsedQuantityRaw: '10-15', needsHumanReview: true },
                    group_key: 'g2',
                  },
                ],
              };
            }
            if (rawText.includes('UPDATE rfq_line_results')) {
              const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
              for (const c of chunks) {
                const val =
                  typeof c === 'string'
                    ? c
                    : typeof c === 'object' && c !== null && 'value' in c && typeof (c as { value?: unknown }).value === 'string'
                      ? (c as { value: string }).value
                      : null;
                if (val && val.startsWith('[')) {
                  try {
                    const arr = JSON.parse(val) as Array<Record<string, unknown>>;
                    if (arr[0]?.rfq_line_id) persistedUpdates.push(...arr);
                  } catch {
                    // ignore
                  }
                }
              }
              return { rows: [] };
            }
            if (rawText.includes('COUNT') || rawText.includes('count(*)')) {
              return {
                rows: [{ total: 2, processed: 2, verified: 1, clarification: 1, unmatched: 0, failed: 0 }],
              };
            }
            return { rows: [] };
          }),
        };
        return fn(tx as never);
      }),
    };

    const mockRetrieval = {
      bulkLookup: vi.fn(async () => ({
        results: [
          {
            status: 'matched',
            via: 'exact',
            score: 1,
            entity: { entityId: 'ent-1', code: 'DAHD0032', title: 'Hand Dryer' },
            prices: [{ state: 'value', amount: '10900', currency: 'INR', basis: 'per_unit', scope: null, minQuantity: null, validFrom: null, validTo: null, observedAt: new Date().toISOString(), evidenceId: 'ev-1' }],
            stock: { kind: 'stock_sellable', state: 'value', quantity: '50', unit: 'pcs', location: 'default', reservationsDeducted: true, observedAt: new Date().toISOString(), evidenceId: 'ev-s1' },
            stockStatus: 'sufficient',
          },
          {
            status: 'matched',
            via: 'exact',
            score: 1,
            entity: { entityId: 'ent-2', code: 'DAST0015-B', title: 'Sensor Tap' },
            prices: [{ state: 'value', amount: '13900', currency: 'INR', basis: 'per_unit', scope: null, minQuantity: null, validFrom: null, validTo: null, observedAt: new Date().toISOString(), evidenceId: 'ev-2' }],
            stock: null,
            stockStatus: 'unknown',
          },
        ],
      })),
    };

    const rfqService = new RfqService(
      mockDb as never,
      {} as never,
      new RfqParserService(),
      mockRetrieval as never,
      {} as never,
    );

    await rfqService.runProcessRfqJob(
      {
        id: 'kj-1',
        workspace_id: 'ws-1',
        kind: 'process_rfq',
        ref_id: 'job-1',
        dedupe_key: 'rfq:job-1:v1',
        payload: { rfqJobId: 'job-1', revision: 1 },
        attempts: 1,
        max_attempts: 3,
        checkpoint: {},
        created_at: new Date().toISOString(),
      },
      async () => true,
    );

    const cleanRes = persistedUpdates.find((u) => u.rfq_line_id === 'line-clean');
    const ambigRes = persistedUpdates.find((u) => u.rfq_line_id === 'line-ambig');
    expect(cleanRes?.status).toBe('verified');
    expect(ambigRes?.status).toBe('clarification_needed');
    expect(ambigRes?.missing_data).toContain('quantity_confirmation_required');
    expect(String(ambigRes?.next_action ?? '')).toContain('10-15');
  });

  it('executes getStockSnapshotsBulk for 10 items inside ONE single withTenant transaction', async () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      entityId: `00000000-0000-4000-8000-0000000000${String(idx + 10)}`,
      requestedQuantity: '10',
    }));

    let withTenantCalls = 0;
    const mockDb = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: { execute: (q: unknown) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
        withTenantCalls += 1;
        let queryIdx = 0;
        const tx = {
          execute: vi.fn(async () => {
            queryIdx += 1;
            if (queryIdx === 1) {
              return {
                rows: items.map((it, idx) => ({
                  id: it.entityId,
                  entity_key: `DAHD00${idx + 10}`,
                  title: `Hand Dryer ${idx + 1}`,
                  entity_kind: 'product_variant',
                })),
              };
            }
            if (queryIdx === 2) {
              return {
                rows: items.map((it, idx) => ({
                  entity_id: it.entityId,
                  location: 'default',
                  basis: 'available_to_sell',
                  quantity: '25',
                  unit: 'units',
                  source_kind: 'manual_staff',
                  verified_by: null,
                  verified_by_name: null,
                  verified_at: new Date().toISOString(),
                  observation_id: `obs-${idx}`,
                  erp_authoritative_quantity: null,
                  conflict_flagged: false,
                  freshness_hours: 24,
                  revision: 1,
                })),
              };
            }
            return { rows: [] };
          }),
        };
        return fn(tx as never);
      }),
    };

    const pricing = new CommercialPricingService(mockDb as never);
    const snapshots = await pricing.getStockSnapshotsBulk('ws-1', {
      projection: 'buyer',
      items,
    });

    expect(snapshots).toHaveLength(10);
    expect(withTenantCalls).toBe(1);
    expect(snapshots[0]?.availableQuantity).toBe('25');
    expect(snapshots[0]?.isStale).toBe(false);
  });

  it('omits Devanagari font CSS payload when rendering Latin-only PDFs', () => {
    const latinOnly = getBundledFontFaceCss(false);
    const withDevanagari = getBundledFontFaceCss(true);
    expect(latinOnly.length).toBeGreaterThan(1000);
    expect(withDevanagari.length).toBeGreaterThan(latinOnly.length);
  });
});
