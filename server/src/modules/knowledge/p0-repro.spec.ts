import { describe, expect, it, vi } from 'vitest';
import type { RegionColumn, StagedRow } from './parsing/types.js';
import { autoMapColumns } from './domain/column-intelligence.js';
import { targetFieldsFor } from './domain/field-schema.js';
import { proposeColumns } from './domain/mapping.js';
import { buildChunks } from './domain/projection.js';
import { buildRow, crossRowIssues, type BuildContext } from './domain/records.js';
import { parseQuantity, parseText } from './domain/values.js';
import { KnowledgeStagingService } from './services/knowledge-staging.service.js';
import { humanize } from './services/knowledge-publication.service.js';
import { selectEligiblePriceObservations } from '../pricing/dto/pricing.contracts.js';
import { RequestParserService } from '../conversations/services/request-parser.service.js';

describe('P0 incident & data correctness reproductions', () => {
  it('P0 §3: RequestParserService accepts null optional fields returned by OpenAI strict JSON schema', async () => {
    const generateStructured = vi.fn(async ({ outputSchema }: { outputSchema?: { parse: (v: unknown) => unknown } }) => {
      const raw = {
        task: null,
        forbidTables: null,
        requirements: [
          {
            rawText: 'hand dryers with HEPA',
            normalizedQuery: 'hand dryer HEPA warranty',
            intent: 'general_lookup',
            categoryHint: null,
            requestedFields: ['warranty_period'],
            entityRefs: [],
            exclusions: [],
          },
        ],
      };
      return {
        output: outputSchema ? outputSchema.parse(raw) : raw,
        model: 'gpt-4o-mini',
        tokensUsed: 42,
      };
    });
    const parser = new RequestParserService({ provider: 'openai', generateStructured } as never);
    const plan = await parser.parseTurn('tell me about hand dryers with HEPA', [], {
      displayedLists: [],
      selectedEntityId: null,
      activeConstraints: { exclusions: [] },
      lastArtifact: null,
    });
    expect(generateStructured).toHaveBeenCalled();
    expect(plan.requirements[0].requestedFields).toContain('warranty_period');
  });

  it('P0 §3: KnowledgeStagingService.view tolerates transient READ COMMITTED missing region during re-stage', async () => {
    const impRow = {
      id: 'imp-1',
      workspace_id: 'ws-1',
      source_id: 'src-1',
      source_version_id: 'ver-1',
      category_slug: 'products-services',
      business_type: 'product',
      status: 'processing',
      stage: 'staging',
      revision: 1,
      publish_mode: 'incremental_merge',
      publish_valid_only: false,
      source_currency: 'INR',
      currency_confirmed: true,
      total_rows: 1,
      total_passages: 0,
      processing_pct: 65,
      error_code: null,
      error_message: null,
      layout_fingerprint: null,
      source_family: null,
      created_at: new Date().toISOString(),
      created_by: 'u-1',
      updated_at: new Date().toISOString(),
      format: 'xlsx',
      object_key: 'k',
      sha256: 'abc',
      original_file_name: 'catalog.xlsx',
      display_name: 'catalog.xlsx',
      source_deleted_at: null,
      gen_expected_chunks: null,
      gen_embedded_chunks: null,
      gen_status: null,
      gen_last_error: null,
      parse_job_status: 'running',
      parse_job_last_error: null,
      index_job_status: null,
      index_job_last_error: null,
    };
    const orphanedCol = {
      id: 'col-1',
      region_id: 'reg-deleted-midflight',
      column_ordinal: 1,
      column_letter: 'A',
      header_path: ['SKU'],
      header_display: 'SKU',
      outcome: 'mapped',
      target_field: 'product.sku',
      transform: null,
      attribute_key: null,
      attribute_type: null,
      ignore_reason: null,
      unit: null,
      currency: null,
      basis: null,
      proposal_origin: 'exact',
      confident: true,
      question: null,
      value_profile: { total: 1, blank: 0, unknown: 0, numeric: 0, withCurrency: 0, durationLike: 0, dateLike: 0, identifierLike: 1, leadingZero: 0, distinct: 1, currencies: [], bases: [], units: [], samples: ['SKU-1'] },
      decided_by: null,
    };
    let callIdx = 0;
    const tx = {
      execute: vi.fn(async () => {
        callIdx += 1;
        if (callIdx === 1) return { rows: [impRow] }; // import header
        if (callIdx === 2) return { rows: [] }; // regions empty due to concurrent delete
        if (callIdx === 3) return { rows: [orphanedCol] }; // columns from before commit
        return { rows: [] };
      }),
    };
    const staging = new KnowledgeStagingService({} as never, {} as never, { get: () => true } as never, {} as never);
    const view = await staging.view(tx as never, 'ws-1', 'imp-1');
    expect(view.importState).toBe('processing');
    expect(view.columns).toHaveLength(1);
  });

  it('P0 §4A: ambiguous exact headers ("Price", "Rate", "Stock") keep confident=false and preserve confirmation question', async () => {
    const fields = targetFieldsFor('products-services', 'product');
    const columns: RegionColumn[] = [
      { ordinal: 1, letter: 'A', headerPath: ['SKU'], display: 'SKU' },
      { ordinal: 2, letter: 'B', headerPath: ['Rate'], display: 'Rate' },
      { ordinal: 3, letter: 'C', headerPath: ['Stock'], display: 'Stock' },
    ];
    const rows: StagedRow[] = [
      {
        sourceRow: 2,
        hidden: false,
        cells: [
          { c: 1, a: 'A2', raw: 'SKU-1', display: 'SKU-1', t: 'string' },
          { c: 2, a: 'B2', raw: '1250', display: '1250', t: 'number' },
          { c: 3, a: 'C2', raw: '40', display: '40', t: 'number' },
        ],
      },
    ];
    const rules = proposeColumns(columns, rows, {
      categorySlug: 'products-services',
      fields,
      templates: [],
      fingerprint: 'fp-ambig',
      templateFingerprint: null,
    });
    const { proposals } = await autoMapColumns(columns, rows, rules, fields, null);
    expect(proposals[0]).toMatchObject({ targetField: 'product.sku', confident: true });
    expect(proposals[1]).toMatchObject({ targetField: 'price.dealer_net', confident: false });
    expect(proposals[1].question).toBeTruthy();
    expect(proposals[2]).toMatchObject({ targetField: 'stock.on_hand', confident: false });
    expect(proposals[2].question).toBeTruthy();
  });

  it('P0 §4C: crossRowIssues blocks conflicting duplicates even with resolveDuplicates=true, while deduplicating identical rows', () => {
    const fields = targetFieldsFor('products-services', 'product');
    const ctx = {
      categorySlug: 'products-services',
      businessType: 'product',
      fields,
      columns: [],
      importCurrency: 'INR',
      currencyConfirmed: true,
    } as unknown as BuildContext;
    const makeRow = (row: number, price: string, specs: string) => ({
      unitId: `u${row}`,
      sourceRow: row,
      issues: [],
      outcome: 'accepted' as const,
      reason: null,
      entity: {
        kind: 'product_variant' as const,
        key: 'DUP-01',
        title: 'Air Dryer',
        summary: specs,
        catalogKind: 'product' as const,
        language: 'en',
        audience: 'all',
        attributes: { sourceRow: row, sheet: 'Sheet1' },
        facts: [
          {
            fieldKey: 'price.dealer_net',
            type: 'money' as const,
            value: { ...parseText(price), numeric: price, currency: 'INR', basis: 'per_unit' as const },
            evidence: { locatorType: 'cell' as const, rawValue: price, rawType: 'number', displayValue: price, normalizedValue: price, decisionNote: '' },
          },
        ],
        observations: [],
        aliases: [],
        unitIds: [`u${row}`],
        primaryEvidence: { locatorType: 'cell' as const, rawValue: 'DUP-01', rawType: 'string', displayValue: 'DUP-01', normalizedValue: 'DUP-01', decisionNote: '' },
      },
    });

    const conflicting = [makeRow(2, '1000', 'ABS body'), makeRow(5, '1400', 'SS body')];
    const conflictIssues = crossRowIssues(conflicting, ctx, { resolveDuplicates: true });
    expect(conflictIssues.some((i) => i.code === 'duplicate_identity' && i.severity === 'blocking_error')).toBe(true);
    expect(conflicting.some((r) => r.outcome === 'needs_review')).toBe(true);

    const identical = [makeRow(2, '1000', 'ABS body'), makeRow(5, '1000', 'ABS body')];
    const identIssues = crossRowIssues(identical, ctx, { resolveDuplicates: true });
    expect(identIssues.some((i) => i.severity === 'blocking_error')).toBe(false);
    expect(identIssues.some((i) => i.code === 'duplicate_auto_resolved')).toBe(true);
    expect(identical[0].outcome).toBe('excluded');
    expect(identical[1].outcome).toBe('accepted');
  });

  it('P0 §4G: hybrid catalog.stock_or_area emits typed stock/capacity observation for products and service areas for services', () => {
    const fields = targetFieldsFor('products-services', 'hybrid');
    const ctx: BuildContext = {
      categorySlug: 'products-services',
      businessType: 'hybrid',
      fields,
      columns: [
        { id: 'c1', ordinal: 1, letter: 'A', headerPath: ['Type'], outcome: 'mapped', targetField: 'catalog.item_type', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c2', ordinal: 2, letter: 'B', headerPath: ['Code'], outcome: 'mapped', targetField: 'catalog.code', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c3', ordinal: 3, letter: 'C', headerPath: ['Name'], outcome: 'mapped', targetField: 'catalog.name', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
        { id: 'c4', ordinal: 4, letter: 'D', headerPath: ['Stock / Area'], outcome: 'mapped', targetField: 'catalog.stock_or_area', attributeKey: null, attributeType: null, unit: null, currency: null, basis: null, transform: null },
      ],
      importCurrency: 'INR',
      currencyConfirmed: true,
    };

    const prodRow = buildRow(
      {
        id: 'u-p',
        regionKey: 'r1',
        sheetName: 'Catalog',
        sourceRow: 2,
        hidden: false,
        cells: [
          { c: 1, a: 'A2', raw: 'product', display: 'product', t: 'string' },
          { c: 2, a: 'B2', raw: 'HYB-P1', display: 'HYB-P1', t: 'string' },
          { c: 3, a: 'C2', raw: 'Pump', display: 'Pump', t: 'string' },
          { c: 4, a: 'D2', raw: '250', display: '250', t: 'number' },
        ],
      },
      ctx,
    );
    expect(prodRow.entity?.observations.some((o) => o.kind.startsWith('stock_') && o.quantity === '250')).toBe(true);

    const svcRow = buildRow(
      {
        id: 'u-s',
        regionKey: 'r1',
        sheetName: 'Catalog',
        sourceRow: 3,
        hidden: false,
        cells: [
          { c: 1, a: 'A3', raw: 'service', display: 'service', t: 'string' },
          { c: 2, a: 'B3', raw: 'HYB-S1', display: 'HYB-S1', t: 'string' },
          { c: 3, a: 'C3', raw: 'AMC Visit', display: 'AMC Visit', t: 'string' },
          { c: 4, a: 'D3', raw: 'Mumbai, Pune', display: 'Mumbai, Pune', t: 'string' },
        ],
      },
      ctx,
    );
    expect(svcRow.entity?.observations).toEqual([]);
    expect(svcRow.entity?.facts.some((f) => f.value.text?.includes('Mumbai'))).toBe(true);
  });

  it('P0 §12: buildChunks keeps evidence links on continuation chunks of long facts', () => {
    const longClause = `Section 4.2 Detailed SLA: ${'Response within 4 business hours across Tier-1 cities. '.repeat(35)}`;
    const chunks = buildChunks({
      id: 'ent-long',
      kind: 'policy_clause',
      key: 'sla-42',
      title: 'Enterprise SLA',
      summary: '',
      visibility: 'buyer_facing',
      audience: 'all',
      language: 'en',
      familyTitle: null,
      aliases: [],
      attributes: {},
      evidenceId: 'ev-root',
      capabilities: [],
      facts: [
        {
          factId: 'fact-long',
          fieldKey: 'record.content',
          label: 'Content',
          display: longClause,
          visibility: 'buyer_facing',
          qualifier: null,
          conditions: {},
          evidenceId: 'ev-long',
        },
      ],
    });
    const buyerChunks = chunks.filter((c) => c.projection === 'buyer');
    expect(buyerChunks.length).toBeGreaterThan(1);
    for (const chunk of buyerChunks) {
      expect(chunk.evidenceLinks.some((l) => l.evidenceId === 'ev-long' && l.factId === 'fact-long')).toBe(true);
    }
  });

  it('P0 pricing: standard catalog dealer_net quote base resolves while explicit partner_dealer stays restricted', () => {
    const now = Date.now();
    const resStandard = selectEligiblePriceObservations(
      [
        {
          valueState: 'value',
          amount: '185000',
          currency: 'INR',
          basis: 'per_unit',
          priceListScope: 'dealer_net',
          minQuantity: null,
          validFrom: null,
          validTo: null,
          observedAt: new Date(now).toISOString(),
          evidenceId: 'ev-1',
          sourceVersionId: 'ver-1',
        },
      ],
      { asOfMs: now, buyerScope: null },
    );
    expect(resStandard.status).toBe('resolved');

    const resPartner = selectEligiblePriceObservations(
      [
        {
          valueState: 'value',
          amount: '6200',
          currency: 'INR',
          basis: 'per_unit',
          priceListScope: 'partner_dealer',
          minQuantity: null,
          validFrom: null,
          validTo: null,
          observedAt: new Date(now).toISOString(),
          evidenceId: 'ev-2',
          sourceVersionId: 'ver-1',
        },
      ],
      { asOfMs: now, buyerScope: null },
    );
    expect(resPartner).toMatchObject({ status: 'ineligible', reasonCode: 'buyer_scope_ineligible' });
  });

  it('P0 labels: server humanize does not leave raw dotted order/stock/price namespaces', () => {
    expect(humanize('order.lead_time_days')).toBe('Lead time days');
    expect(humanize('details.specs')).toBe('Specs');
    expect(parseQuantity('250').numeric).toBe('250');
  });
});
