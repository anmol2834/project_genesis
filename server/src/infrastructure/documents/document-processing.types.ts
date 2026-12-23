export interface PdfPageText {
  pageNumber: number;
  text: string;
}

export interface SpreadsheetRowRef {
  sheetName: string;
  rowNumber: number;
  cells: string[];
}

export interface PreprocessedImageResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: string;
}

export interface OcrLineGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OcrResult {
  provider: 'mock' | 'textract';
  lines: Array<{
    text: string;
    confidence: number;
    page?: number;
    geometry?: OcrLineGeometry | null;
  }>;
}
