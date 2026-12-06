import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Injectable } from '@nestjs/common';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import type {
  PdfPageText,
  PreprocessedImageResult,
  SpreadsheetRowRef,
} from './document-processing.types.js';

let workerConfigured = false;

function ensurePdfWorkerConfigured(): void {
  if (workerConfigured) return;
  const workerPath = resolve(
    process.cwd(),
    'node_modules',
    'pdfjs-dist',
    'legacy',
    'build',
    'pdf.worker.mjs',
  );
  pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  workerConfigured = true;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    if ('text' in value) {
      return formatCellValue((value as { text?: unknown }).text);
    }
    if ('result' in value) {
      return formatCellValue((value as { result?: unknown }).result);
    }
    return JSON.stringify(value);
  }
  return '';
}

@Injectable()
export class DocumentProcessingService {
  async extractPdfPages(buffer: Buffer): Promise<PdfPageText[]> {
    ensurePdfWorkerConfigured();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
    });
    const pdf = await loadingTask.promise;

    const pages: PdfPageText[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const rawText = textContent.items
        .map((item) => {
          if (!('str' in item)) return '';
          return `${item.str}${item.hasEOL ? ' ' : ''}`;
        })
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      pages.push({ pageNumber, text: rawText });
    }
    await pdf.cleanup();
    await loadingTask.destroy();
    return pages;
  }

  async parseXlsx(buffer: Buffer): Promise<SpreadsheetRowRef[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

    const rows: SpreadsheetRowRef[] = [];
    workbook.eachSheet((worksheet) => {
      worksheet.eachRow((row, rowNumber) => {
        const rawValues = Array.isArray(row.values) ? row.values.slice(1) : [];
        const cells = rawValues.map((value) => formatCellValue(value));
        rows.push({
          sheetName: worksheet.name,
          rowNumber,
          cells,
        });
      });
    });

    return rows;
  }

  parseCsv(buffer: Buffer, sheetName = 'csv'): SpreadsheetRowRef[] {
    const records = parseCsvSync(buffer, {
      skip_empty_lines: true,
      relax_column_count: true,
    }) as unknown[][];

    return records.map((record, index) => ({
      sheetName,
      rowNumber: index + 1,
      cells: record.map((cell) => formatCellValue(cell)),
    }));
  }

  async preprocessImage(buffer: Buffer): Promise<PreprocessedImageResult> {
    const pipeline = sharp(buffer).rotate().grayscale().normalize();
    const { data, info } = await pipeline
      .png({ compressionLevel: 6 })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: data,
      width: info.width,
      height: info.height,
      format: info.format,
    };
  }
}
