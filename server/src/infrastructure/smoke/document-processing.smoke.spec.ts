import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { appConfig } from '../../config/app.config.js';
import { aiConfig } from '../../config/ai.config.js';
import { DocumentProcessingService } from '../documents/document-processing.service.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { OcrAdapter } from '../documents/ocr.adapter.js';
import { PdfModule } from '../pdf/pdf.module.js';
import { PdfService } from '../pdf/pdf.service.js';

describe('Document Processing & Playwright PDF Smoke Suite', () => {
  it(
    'renders a local HTML fixture with ₹ using Playwright Chromium and re-parses page text via PDF.js',
    { timeout: 30_000 },
    async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [appConfig, aiConfig],
          }),
          PdfModule,
          DocumentsModule,
        ],
      }).compile();

      const pdfService = moduleRef.get(PdfService);
      const docsService = moduleRef.get(DocumentProcessingService);

      const pdfBuffer = await pdfService.renderHtmlToPdf(`
        <main>
          <h1>ProxiPilot Infrastructure Fixture</h1>
          <p>Tenant: Alpha Industrial Supply</p>
          <p>Verified Total: ₹1,48,500.00</p>
        </main>
      `);

      expect(pdfBuffer.byteLength).toBeGreaterThan(1_000);
      expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      const pages = await docsService.extractPdfPages(pdfBuffer);
      expect(pages).toHaveLength(1);
      expect(pages[0].pageNumber).toBe(1);
      expect(pages[0].text).toContain('ProxiPilot Infrastructure Fixture');
      expect(pages[0].text).toContain('₹1,48,500.00');

      await moduleRef.close();
    },
  );

  it('parses multi-sheet XLSX and CSV fixtures preserving sheetName and rowNumber references', async () => {
    const docsService = new DocumentProcessingService();

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('CatalogRates');
    sheet.addRow(['SKU', 'Description', 'Rate']);
    sheet.addRow(['VALVE-100', 'SS316 Flange Valve', '₹12,450.00']);
    const xlsxBuffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const xlsxRows = await docsService.parseXlsx(xlsxBuffer);
    expect(xlsxRows).toHaveLength(2);
    expect(xlsxRows[1]).toEqual({
      sheetName: 'CatalogRates',
      rowNumber: 2,
      cells: ['VALVE-100', 'SS316 Flange Valve', '₹12,450.00'],
    });

    const csvBuffer = Buffer.from('code,name\nITEM-1,Industrial Gasket\n', 'utf8');
    const csvRows = docsService.parseCsv(csvBuffer, 'upload.csv');
    expect(csvRows).toHaveLength(2);
    expect(csvRows[1]).toEqual({
      sheetName: 'upload.csv',
      rowNumber: 2,
      cells: ['ITEM-1', 'Industrial Gasket'],
    });
  });

  it('preprocesses an image with Sharp and runs local mock OCR adapter', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [appConfig, aiConfig],
        }),
        DocumentsModule,
      ],
    }).compile();

    const docsService = moduleRef.get(DocumentProcessingService);
    const ocrAdapter = moduleRef.get(OcrAdapter);

    const pngFixture = await sharp({
      create: {
        width: 32,
        height: 24,
        channels: 3,
        background: { r: 240, g: 240, b: 245 },
      },
    })
      .png()
      .toBuffer();

    const processed = await docsService.preprocessImage(pngFixture);
    expect(processed.width).toBe(32);
    expect(processed.height).toBe(24);
    expect(processed.format).toBe('png');

    const ocr = await ocrAdapter.detectText(processed.buffer);
    expect(ocr.provider).toBe('mock');
    expect(ocr.lines.length).toBeGreaterThan(0);

    await moduleRef.close();
  });
});
