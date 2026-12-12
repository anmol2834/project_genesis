import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { targetFieldsFor, normalizeHeader } from '../domain/field-schema.js';
import { proposeColumns } from '../domain/mapping.js';
import { buildChunks, splitLong } from '../domain/projection.js';
import { partitionEmbeddingBatches } from '../services/knowledge-index.service.js';
import { joinLineParts } from './document.js';
import { csvToMatrix, detectRegions, xlsxToMatrices } from './spreadsheet.js';
import { decodeTextBuffer, looksLikeText } from './text.js';

const csv = (text: string) => csvToMatrix(Buffer.from(text, 'utf8'), { maxRows: 10_000 });
const tables = (text: string) => detectRegions(csv(text), 0).filter((r) => r.kind === 'table');

describe('spreadsheet regions', () => {
  it('continues a table across blank separator rows and section labels', () => {
    const regions = detectRegions(
      csv('SKU,Name,Price\nA-1,Alpha,100\nA-2,Beta,200\n\nSpraying drones\nB-1,Gamma,300\n\nB-2,Delta,400\n'),
      0,
    );
    const table = regions.filter((r) => r.kind === 'table');
    expect(table).toHaveLength(1);
    expect(table[0].rows.map((r) => r.cells[0].display)).toEqual(['A-1', 'A-2', 'B-1', 'B-2']);
    expect(table[0].rows.at(-1)!.cells[1].h).toEqual(['Name']);
    expect(regions.some((r) => r.reason?.startsWith('Section label'))).toBe(true);
  });

  it('treats a repeated header after a gap as a header, not data', () => {
    const [table] = tables('SKU,Name,Price\nA-1,Alpha,100\n\nSKU,Name,Price\nB-1,Gamma,300\n');
    expect(table.rows.map((r) => r.cells[0].display)).toEqual(['A-1', 'B-1']);
  });

  it('starts a new table when the next block has its own header', () => {
    expect(tables('SKU,Name,Price\nA-1,Alpha,100\n\nCity,Region,Manager\nPune,West,Asha\n')).toHaveLength(2);
  });

  it('drops a totals footer but keeps a product whose name starts with "Total"', () => {
    const [table] = tables('SKU,Name,Price\nTS-02,Total Station,45000\nA-1,Alpha,100\nTotal,,45100\n');
    expect(table.rows.map((r) => r.cells[0].display)).toEqual(['TS-02', 'A-1']);
    const [second] = tables('Name,SKU,Price\nAlpha,A-1,100\nTotal Station,TS-02,45000\n');
    expect(second.rows).toHaveLength(2);
  });
});

describe('text decoding', () => {
  it('reads UTF-16 LE and BE with a byte-order mark', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('SKU\tदाम\n', 'utf16le')]);
    expect(looksLikeText(le)).toBe(true);
    expect(decodeTextBuffer(le)).toBe('SKU\tदाम\n');
    const be = Buffer.from(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Hi', 'utf16le').swap16()]));
    expect(decodeTextBuffer(be)).toBe('Hi');
  });
  it('still rejects binary and decodes windows-1252', () => {
    expect(looksLikeText(Buffer.from([0x41, 0x00, 0x42]))).toBe(false);
    expect(decodeTextBuffer(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe('café');
  });
});

describe('PDF line joining', () => {
  it('keeps table columns apart and joins words of one phrase', () => {
    const parts = [
      { x: 0, w: 30, s: 'Model' },
      { x: 34, w: 20, s: 'X-1' },
      { x: 200, w: 40, s: '₹1,200' },
    ];
    expect(joinLineParts(parts, 10)).toBe('Model X-1 | ₹1,200');
  });
});

describe('header normalisation and attribute keys', () => {
  it('romanises Devanagari headers instead of erasing them', () => {
    expect(normalizeHeader('कीमत')).not.toBe('');
    expect(normalizeHeader('Unit_Price (INR)')).toBe('unit price inr');
  });

  it('gives every kept column its own attribute key', () => {
    const matrix = csv('SKU,Name,Colour,Colour,वज़न\nA-1,Alpha,Red,Blue,2kg\n');
    const [table] = detectRegions(matrix, 0).filter((r) => r.kind === 'table');
    const fields = targetFieldsFor('products-services', 'product');
    const proposals = proposeColumns(table.columns, table.rows, { categorySlug: 'products-services', fields, templates: [], fingerprint: 'f', templateFingerprint: null });
    const keys = proposals.map((p) => p.attributeKey).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never applies a remembered decision to a header with no readable text', () => {
    const matrix = csv('SKU,Name,★★\nA-1,Alpha,x\n');
    const [table] = detectRegions(matrix, 0).filter((r) => r.kind === 'table');
    const fields = targetFieldsFor('products-services', 'product');
    const proposals = proposeColumns(table.columns, table.rows, {
      categorySlug: 'products-services',
      fields,
      templates: [
        {
          headerNorm: '',
          columnOrdinal: 9,
          decision: { outcome: 'mapped', targetField: 'price.dealer_net', attributeKey: null, attributeType: null, ignoreReason: null, unit: null, currency: null, basis: null },
          valueProfile: proposeColumns(table.columns, table.rows, { categorySlug: 'products-services', fields, templates: [], fingerprint: 'f', templateFingerprint: null })[2].profile,
        },
      ],
      fingerprint: 'f',
      templateFingerprint: null,
    });
    expect(proposals[2].targetField).not.toBe('price.dealer_net');
  });
});

describe('chunk bounds', () => {
  it('never emits a piece over the limit, even for unbroken text', () => {
    const long = `${'word '.repeat(2_000)}${'x'.repeat(5_000)}`;
    const pieces = splitLong(long);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(1_800);
    expect(pieces.join('').replace(/\s/g, '').length).toBe(long.replace(/\s/g, '').length);
  });

  it('keeps internal-only facts out of the buyer projection', () => {
    const chunks = buildChunks({
      id: 'e1', kind: 'product_variant', key: 'A-1', title: 'Alpha', summary: '', visibility: 'public', audience: 'all', language: 'en',
      familyTitle: null, aliases: [], attributes: {}, evidenceId: null,
      facts: [
        { fieldKey: 'details.specs', label: 'Specs', display: 'Waterproof', visibility: 'public', qualifier: null, conditions: {}, evidenceId: 'v1' },
        { fieldKey: 'attr.margin_note', label: 'Margin note', display: 'secret margin', visibility: 'internal_only', qualifier: null, conditions: {}, evidenceId: 'v2' },
        { fieldKey: 'price.dealer_net', label: 'Price', display: 'INR 100', visibility: 'public', qualifier: null, conditions: {}, evidenceId: 'v3' },
      ],
    });
    const buyer = chunks.filter((c) => c.projection === 'buyer').map((c) => c.content).join('\n');
    const internal = chunks.filter((c) => c.projection === 'internal').map((c) => c.content).join('\n');
    expect(buyer).toContain('Waterproof');
    expect(buyer).not.toContain('secret margin');
    expect(internal).toContain('secret margin');
    expect(`${buyer}${internal}`).not.toContain('INR 100');
  });

  it('deduplicates identical buyer/internal projections when no internal-only facts exist', () => {
    const publicChunks = buildChunks({
      id: 'e2', kind: 'product_variant', key: 'B-1', title: 'Beta', summary: '', visibility: 'buyer_facing', audience: 'all', language: 'en',
      familyTitle: 'Beta Family', aliases: ['B1'], attributes: {}, evidenceId: null,
      facts: [
        { fieldKey: 'details.specs', label: 'Specs', display: 'Steel body', visibility: 'buyer_facing', qualifier: null, conditions: {}, evidenceId: 'v1' },
      ],
    });
    expect(publicChunks).toHaveLength(1);
    expect(publicChunks[0].projection).toBe('buyer');
    expect(publicChunks[0].content).toContain('Family: Beta Family');

    const internalOnlyChunks = buildChunks({
      id: 'e3', kind: 'product_variant', key: 'C-1', title: 'Secret', summary: '', visibility: 'internal_only', audience: 'all', language: 'en',
      familyTitle: null, aliases: [], attributes: {}, evidenceId: null,
      facts: [],
    });
    expect(internalOnlyChunks).toHaveLength(1);
    expect(internalOnlyChunks[0].projection).toBe('internal');
  });
});

describe('fast OOXML XLSX reader', () => {
  it('reads values, leading zeros, dates, formulas, merges, hidden rows/cols/sheets accurately', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Products');
    ws.getCell('A1').value = 'Catalog Info';
    ws.mergeCells('A1:B1');
    ws.getRow(2).values = ['SKU', 'Product Name', 'Launch Date', 'MRP', 'Hidden Note'];
    ws.getColumn(5).hidden = true;

    const r3 = ws.getRow(3);
    r3.getCell(1).value = 42;
    r3.getCell(1).numFmt = '00000';
    r3.getCell(2).value = { richText: [{ text: 'Smart ' }, { text: 'Sensor & Valve' }] };
    r3.getCell(3).value = new Date(Date.UTC(2026, 3, 15));
    r3.getCell(3).numFmt = 'yyyy-mm-dd';
    r3.getCell(4).value = { formula: '100*2', result: 200 };
    r3.getCell(5).value = 'secret';

    const r4 = ws.getRow(4);
    r4.hidden = true;
    r4.values = ['00099', 'Archived Item', '', 500, ''];

    const hiddenSheet = wb.addWorksheet('Scratch', { state: 'hidden' });
    hiddenSheet.getRow(1).values = ['Ignore', 'Me'];

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const { sheets, warnings } = await xlsxToMatrices(buf, { maxRows: 10_000 });
    expect(warnings).toEqual([]);
    expect(sheets).toHaveLength(2);
    expect(sheets[0].sheetName).toBe('Products');
    expect(sheets[0].hidden).toBe(false);
    expect(sheets[0].hiddenColumns.has(5)).toBe(true);
    expect(sheets[0].merges).toContainEqual({ row: 1, fromCol: 1, toCol: 2, text: 'Catalog Info' });
    expect(sheets[1].sheetName).toBe('Scratch');
    expect(sheets[1].hidden).toBe(true);

    const dataRow = sheets[0].rows.find((r) => r.sourceRow === 3)!;
    expect(dataRow.cells[0].display).toBe('00042');
    expect(dataRow.cells[1].display).toBe('Smart Sensor & Valve');
    expect(dataRow.cells[2].display).toBe('2026-04-15');
    expect(dataRow.cells[2].t).toBe('date');
    expect(dataRow.cells[3].display).toBe('200');
    expect(dataRow.cells[3].formula).toBe(true);
    expect(dataRow.cells[3].t).toBe('formula');

    const hiddenRow = sheets[0].rows.find((r) => r.sourceRow === 4)!;
    expect(hiddenRow.hidden).toBe(true);

    const regions = detectRegions(sheets[0], 0);
    const table = regions.find((r) => r.kind === 'table')!;
    expect(table.columns[0].headerPath).toEqual(['Catalog Info', 'SKU']);
    expect(table.columns[1].headerPath).toEqual(['Catalog Info', 'Product Name']);
  });
});

describe('embedding batch partitioning', () => {
  it('deduplicates identical content hashes and enforces item and character budgets', () => {
    const wave = [
      { id: 'c1', content: 'Product: Valve A', content_hash: 'h1', preprocessing_version: 'v1' },
      { id: 'c2', content: 'Product: Valve A', content_hash: 'h1', preprocessing_version: 'v1' },
      { id: 'c3', content: 'x'.repeat(60), content_hash: 'h2', preprocessing_version: 'v1' },
      { id: 'c4', content: 'y'.repeat(60), content_hash: 'h3', preprocessing_version: 'v1' },
    ];
    const batches = partitionEmbeddingBatches(wave, 10, 100);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(2);
    expect(batches[0][0].chunks.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(batches[1]).toHaveLength(1);
    expect(batches[1][0].contentHash).toBe('h3');
  });
});
