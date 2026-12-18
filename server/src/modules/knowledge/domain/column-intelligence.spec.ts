import { describe, expect, it } from 'vitest';
import type { RegionColumn, StagedRow } from '../parsing/types.js';
import { type TextEmbedder, autoMapColumns, typeFit } from './column-intelligence.js';
import { fieldByKey, targetFieldsFor } from './field-schema.js';
import { proposeColumns } from './mapping.js';
import { type BuildContext, type EntityDraft, type RowResult, crossRowIssues } from './records.js';

const fields = targetFieldsFor('products-services', 'product');

/**
 * Deterministic stand-in for the model: a text is a one-hot vector of its
 * "concept". `alias` says which known field name a header means, so the test
 * controls similarity exactly (1 = same concept, 0 = unrelated).
 */
function mockEmbedder(alias: Record<string, string>): TextEmbedder & { calls: number } {
  const vocab = new Map<string, number>();
  const self = {
    calls: 0,
    async embed(texts: string[]) {
      self.calls += 1;
      return texts.map((t) => {
        const plain = t.replace(/^(query|passage): /, '').toLowerCase();
        const concept = alias[plain] ?? plain;
        if (!vocab.has(concept)) vocab.set(concept, vocab.size);
        const v = new Array(512).fill(0);
        v[vocab.get(concept)! % 512] = 1;
        return v;
      });
    },
  };
  return self;
}

function sheet(headers: string[], values: (row: number) => string[], rowCount = 20) {
  const columns: RegionColumn[] = headers.map((h, i) => ({ ordinal: i + 1, letter: String.fromCharCode(65 + i), headerPath: [h], display: h }));
  const rows: StagedRow[] = Array.from({ length: rowCount }, (_, r) => ({
    sourceRow: r + 2,
    hidden: false,
    cells: values(r).map((v, i) => ({ c: i + 1, a: `${String.fromCharCode(65 + i)}${r + 2}`, raw: v, display: v, t: 'string' }) as StagedRow['cells'][number]),
  }));
  const rules = proposeColumns(columns, rows, { categorySlug: 'products-services', fields, templates: [], fingerprint: 'fp', templateFingerprint: null });
  return { columns, rows, rules };
}

describe('autoMapColumns', () => {
  it('maps by meaning, creates new fields for the rest and never asks', async () => {
    const { columns, rows, rules } = sheet(
      ['Article Number', 'Brand', 'MRP', 'Photo', 'Selling Rate'],
      (r) => [`ART${r}X${r}`, r % 2 ? 'Jaquar' : 'Cera', `${300 + r}.00`, '', `${150 + r}`],
    );
    const embedder = mockEmbedder({ 'article number': 'part number', 'selling rate': 'dealer price' });
    const { proposals, modelUsed } = await autoMapColumns(columns, rows, rules, fields, embedder);
    expect(modelUsed).toBe(true);
    const by = Object.fromEntries(proposals.map((p, i) => [columns[i].display, p]));
    expect(by['Article Number']).toMatchObject({ outcome: 'mapped', targetField: 'product.sku', origin: 'model', confident: true });
    expect(by['Selling Rate']).toMatchObject({ outcome: 'mapped', targetField: 'price.dealer_net', origin: 'model' });
    expect(by['MRP']).toMatchObject({ outcome: 'mapped', targetField: 'price.list_mrp', origin: 'exact', confident: true });
    expect(by['Brand']).toMatchObject({ outcome: 'attribute', attributeKey: 'attr.brand', attributeType: 'text', confident: true });
    expect(by['Photo']).toMatchObject({ outcome: 'ignored', origin: 'empty' });
    expect(proposals.every((p) => p.confident)).toBe(true);
    expect(by['Brand'].question).toContain('new');
  });

  it('never puts a column on a field its values cannot fill', async () => {
    const { columns, rows, rules } = sheet(['Maker'], (r) => [r % 2 ? 'Jaquar India Pvt Ltd' : 'Cera Sanitaryware']);
    // The name alone looks like a price; the values are company names.
    const { proposals } = await autoMapColumns(columns, rows, rules, fields, mockEmbedder({ maker: 'dealer price' }));
    expect(proposals[0]).toMatchObject({ outcome: 'attribute', targetField: null });
  });

  it('uses each field once', async () => {
    const { columns, rows, rules } = sheet(['Rate A', 'Rate B'], (r) => [`${100 + r}`, `${200 + r}`]);
    const { proposals } = await autoMapColumns(columns, rows, rules, fields, mockEmbedder({ 'rate a': 'dealer price', 'rate b': 'dealer price' }));
    const mapped = proposals.filter((p) => p.targetField === 'price.dealer_net');
    expect(mapped).toHaveLength(1);
    expect(proposals.filter((p) => p.outcome === 'attribute')).toHaveLength(1);
    expect(new Set(proposals.map((p) => p.attributeKey ?? p.targetField)).size).toBe(2);
  });

  it('falls back to rules when the model is unavailable', async () => {
    const { columns, rows, rules } = sheet(['Product Code', 'Colour Shade', 'Warranty'], (r) => [`P-${r}0`, r % 2 ? 'Red' : 'Blue', `${r % 3} yr`]);
    const { proposals, modelUsed } = await autoMapColumns(columns, rows, rules, fields, null);
    expect(modelUsed).toBe(false);
    expect(proposals[0]).toMatchObject({ outcome: 'mapped', targetField: 'product.sku' });
    expect(proposals.every((p) => p.confident && p.outcome !== 'unresolved')).toBe(true);
  });

  it('keeps attribute keys unique across similar headers', async () => {
    const { columns, rows, rules } = sheet(['Size (mm)', 'Size mm'], (r) => [`${r}`, `${r * 2}`]);
    const { proposals } = await autoMapColumns(columns, rows, rules, fields, mockEmbedder({}));
    const keys = proposals.map((p) => p.attributeKey ?? p.targetField);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('typeFit', () => {
  it('rejects money for text and codes for repeated categories', () => {
    const profile = { total: 20, blank: 0, unknown: 0, numeric: 0, withCurrency: 0, durationLike: 0, dateLike: 0, identifierLike: 0, leadingZero: 0, distinct: 3, currencies: [], bases: [], units: [], samples: ['Taps'] };
    expect(typeFit(fieldByKey(fields, 'price.dealer_net')!, profile)).toBeLessThan(0);
    expect(typeFit(fieldByKey(fields, 'product.sku')!, profile)).toBeLessThan(0);
    expect(typeFit(fieldByKey(fields, 'product.category')!, profile)).toBeGreaterThanOrEqual(0);
  });
});

describe('duplicate codes', () => {
  const entity = (key: string, price: string): EntityDraft =>
    ({
      kind: 'product_variant',
      key,
      title: `Item ${key}`,
      facts: [{ fieldKey: 'price.dealer_net', value: { state: 'value', numeric: price, text: price, currency: 'INR', basis: null } }],
    }) as unknown as EntityDraft;
  const result = (row: number, key: string, price: string): RowResult =>
    ({ unitId: `u${row}`, sourceRow: row, entity: entity(key, price), issues: [], outcome: 'accepted', reason: null }) as unknown as RowResult;
  const ctx = { categorySlug: 'products-services', businessType: 'product', fields, columns: [], importCurrency: 'INR', currencyConfirmed: true } as unknown as BuildContext;

  it('blocks conflicting duplicates even when resolveDuplicates is enabled, while deduplicating identical rows', () => {
    const conflicting = [result(491, 'DPS1', '100'), result(942, 'DPS1', '120'), result(5, 'OTHER', '1')];
    const conflictIssues = crossRowIssues(conflicting, ctx, { resolveDuplicates: true });
    expect(conflicting[0].outcome).toBe('needs_review');
    expect(conflicting[1].outcome).toBe('needs_review');
    expect(conflictIssues).toEqual([expect.objectContaining({ code: 'duplicate_identity', severity: 'blocking_error', rows: [491, 942] })]);

    const identical = [result(10, 'SAME1', '100'), result(20, 'SAME1', '100')];
    const identIssues = crossRowIssues(identical, ctx, { resolveDuplicates: true });
    expect(identical[0]).toMatchObject({ outcome: 'excluded', entity: null });
    expect(identical[1]).toMatchObject({ outcome: 'accepted' });
    expect(identIssues).toEqual([expect.objectContaining({ code: 'duplicate_auto_resolved', severity: 'warning', rows: [10, 20] })]);
  });

  it('still blocks when automatic resolution is off', () => {
    const results = [result(1, 'A', '1'), result(2, 'A', '2')];
    const issues = crossRowIssues(results, ctx);
    expect(issues[0]).toMatchObject({ code: 'duplicate_identity' });
  });
});
