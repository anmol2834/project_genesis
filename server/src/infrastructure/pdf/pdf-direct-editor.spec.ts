import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { analyzePdfLayout } from './pdf-coordinate-analyzer.js';
import { PdfDirectEditorService } from './pdf-direct-editor.service.js';
import { parseDirectPdfEditInstructions } from './pdf-target-resolver.js';

async function buildSampleQuotationPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]); // A4 portrait in points
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Dark header banner (#0f172a)
  page.drawRectangle({ x: 32, y: 760, width: 531, height: 52, color: rgb(15 / 255, 23 / 255, 42 / 255) });
  page.drawText('Dolphy India Private Limited', { x: 46, y: 785, size: 16, font: bold, color: rgb(1, 1, 1) });
  page.drawText('QUOTATION', { x: 455, y: 785, size: 14, font: bold, color: rgb(1, 1, 1) });

  // Meta bar with label + right-side value
  page.drawRectangle({ x: 32, y: 716, width: 531, height: 30, color: rgb(248 / 255, 250 / 255, 252 / 255) });
  page.drawText('Invoice Number', { x: 44, y: 727, size: 10, font: bold, color: rgb(0.3, 0.35, 0.42) });
  page.drawText('INV-2026-101', { x: 132, y: 727, size: 10, font: bold, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('DATE', { x: 260, y: 727, size: 10, font: bold, color: rgb(0.3, 0.35, 0.42) });
  page.drawText('31 Dec 2026', { x: 300, y: 727, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });

  // Buyer details block (inline colon tokens)
  page.drawText('Apex Commercial Infrastructure Pvt. Ltd.', { x: 44, y: 682, size: 11, font: bold, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('Attn: Rahul Mehta', { x: 44, y: 666, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('GSTIN: 24AABCA1234F1Z5', { x: 44, y: 650, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });

  // Table header & line row
  page.drawText('SKU', { x: 44, y: 600, size: 9, font: bold, color: rgb(0.2, 0.25, 0.33) });
  page.drawText('QTY', { x: 260, y: 600, size: 9, font: bold, color: rgb(0.2, 0.25, 0.33) });
  page.drawText('DISC.', { x: 360, y: 600, size: 9, font: bold, color: rgb(0.2, 0.25, 0.33) });
  page.drawText('AMOUNT', { x: 480, y: 600, size: 9, font: bold, color: rgb(0.2, 0.25, 0.33) });

  page.drawText('DAHD0081', { x: 44, y: 580, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('8', { x: 268, y: 580, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('12%', { x: 364, y: 580, size: 10, font: regular, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('70,400.00', { x: 480, y: 580, size: 10, font: bold, color: rgb(0.06, 0.09, 0.16) });

  // Shaded totals card (#f8fafc)
  page.drawRectangle({ x: 330, y: 495, width: 233, height: 55, color: rgb(248 / 255, 250 / 255, 252 / 255) });
  page.drawText('Grand Total', { x: 344, y: 516, size: 11, font: bold, color: rgb(0.06, 0.09, 0.16) });
  page.drawText('83,072.00', { x: 486, y: 516, size: 11, font: bold, color: rgb(0.06, 0.09, 0.16) });

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

describe('ChatGPT-Style Direct PDF Coordinate Editing Engine', () => {
  it('Stage 1 & 2: extracts exact coordinates, background colors, and parses Hinglish + English edit instructions', async () => {
    const pdf = await buildSampleQuotationPdf();
    const layout = await analyzePdfLayout(pdf);

    expect(layout.pageCount).toBe(1);
    expect(layout.hasScannedPages).toBe(false);
    expect(layout.pages[0].tokens.length).toBeGreaterThan(10);

    // Grand Total sits inside the #f8fafc shaded totals card -> background color matched!
    const grandVal = layout.pages[0].tokens.find((t) => t.text.includes('83,072.00'));
    expect(grandVal).toBeTruthy();
    expect(Math.round(grandVal!.backgroundColorRgb[0] * 255)).toBe(248);
    expect(Math.round(grandVal!.backgroundColorRgb[1] * 255)).toBe(250);
    expect(Math.round(grandVal!.backgroundColorRgb[2] * 255)).toBe(252);

    const parsed = parseDirectPdfEditInstructions(
      'Invoice number ke aage wali value INV-2026-999 kar do; Change GSTIN to 27AABCM9999F1Z5; Replace Rahul Mehta with Priya Sharma; Change discount of DAHD0081 to 15%',
    );
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({ mode: 'relative_to_label', anchorLabel: 'Invoice number', direction: 'right', replacementText: 'INV-2026-999' });
    expect(parsed[1]).toMatchObject({ anchorLabel: 'GSTIN', replacementText: '27AABCM9999F1Z5' });
    expect(parsed[2]).toMatchObject({ mode: 'exact_text', matchText: 'Rahul Mehta', replacementText: 'Priya Sharma' });
    expect(parsed[3]).toMatchObject({ mode: 'table_cell', rowAnchor: 'DAHD0081', columnHeader: 'discount', replacementText: '15%' });
  });

  it('Stage 3 + Visual Verification: redacts old text with matched background, overlays new text, and passes visual readback & zero-overlap verification', async () => {
    const pdf = await buildSampleQuotationPdf();
    const editor = new PdfDirectEditorService();

    const result = await editor.editPdf(pdf, {
      instruction: [
        'Invoice number ke aage wali value INV-2026-999 kar do',
        'Change GSTIN to 27AABCM9999F1Z5',
        'Replace Rahul Mehta with Priya Sharma',
        'Change discount of DAHD0081 to 15%',
        'Change Grand Total to 95,000.00',
      ].join('\n'),
    });

    expect(result.editsApplied).toHaveLength(5);
    expect(result.unresolvedRequests).toHaveLength(0);

    // Check matched modes & exact background color preservation
    expect(result.editsApplied[0]).toMatchObject({
      matchedBy: 'right_of_label',
      originalText: 'INV-2026-101',
      replacementText: 'INV-2026-999',
      backgroundColorHex: '#f8fafc',
    });
    expect(result.editsApplied[1]).toMatchObject({
      matchedBy: 'inline_colon',
      originalText: '24AABCA1234F1Z5',
      replacementText: '27AABCM9999F1Z5',
    });
    expect(result.editsApplied[2]).toMatchObject({
      matchedBy: 'exact_text',
      originalText: 'Rahul Mehta',
      replacementText: 'Priya Sharma',
    });
    expect(result.editsApplied[3]).toMatchObject({
      matchedBy: 'table_cell',
      originalText: '12%',
      replacementText: '15%',
    });
    expect(result.editsApplied[4]).toMatchObject({
      matchedBy: 'right_of_label',
      originalText: '83,072.00',
      replacementText: '95,000.00',
      backgroundColorHex: '#f8fafc',
      align: 'right',
    });

    // Visual Verification must pass with 0 overlaps & 0 clipping!
    expect(result.verification.passed).toBe(true);
    expect(result.verification.readbackVerified).toBe(true);
    expect(result.verification.overlapsDetected).toBe(0);
    expect(result.verification.clippingDetected).toBe(0);

    // Independent re-read of output PDF bytes confirms every edited text exists cleanly
    const reRead = await analyzePdfLayout(result.pdf);
    const fullText = reRead.pages[0].lines.map((l) => l.text).join('\n');
    expect(fullText).toContain('INV-2026-999');
    expect(fullText).toContain('27AABCM9999F1Z5');
    expect(fullText).toContain('Priya Sharma');
    expect(fullText).toContain('15%');
    expect(fullText).toContain('95,000.00');
  });

  it('auto-scales font size when a much wider replacement value sits next to another column so zero overlap occurs', async () => {
    const pdf = await buildSampleQuotationPdf();
    const editor = new PdfDirectEditorService();

    const result = await editor.editPdf(pdf, {
      instruction: 'Invoice number ke aage wali value QT/2026-27/WEST/DELUXE/000999888 kar do',
    });

    expect(result.editsApplied).toHaveLength(1);
    // Font size automatically scaled down to fit cleanly before "DATE" at x=260!
    expect(result.editsApplied[0].fontSize).toBeLessThan(result.editsApplied[0].originalFontSize);
    expect(result.verification.overlapsDetected).toBe(0);
    expect(result.verification.passed).toBe(true);
  });
});
