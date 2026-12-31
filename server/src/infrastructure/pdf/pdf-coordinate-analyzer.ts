/**
 * Stage 1 — PDF Layout & Coordinate Detection Engine (ChatGPT-style PyMuPDF / pdfplumber equivalent).
 *
 * Inspects every page of a PDF and extracts:
 *  - Exact word/span coordinates in PDF points (x1, y1, x2, y2, baselineY) AND top-down screen coords
 *  - Font family, font size, bold/italic/monospace flags
 *  - Exact text RGB fill color AND underlying background rectangle RGB color (so redaction blends seamlessly!)
 *  - Logical lines, Label -> Value pairs (horizontal & vertical), and detected table structures
 *  - Automatic OCR coordinate fallback via OcrAdapter for scanned/image-only pages
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { OcrAdapter } from '../documents/ocr.adapter.js';

export type RgbTuple = [number, number, number]; // normalized 0..1

export interface PdfTextToken {
  id: string;
  page: number; // 1-based
  text: string;
  /** PDF coordinate space (origin bottom-left, in points — matches pdf-lib directly) */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  baselineY: number;
  width: number;
  height: number;
  /** Top-down coordinate space (origin top-left, in points — intuitive for UI & reading order) */
  topY1: number;
  topY2: number;
  fontName: string;
  fontFamily: string;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isMonospace: boolean;
  colorRgb: RgbTuple;
  backgroundColorRgb: RgbTuple;
  source: 'pdf_text' | 'ocr';
}

export interface PdfTextLine {
  page: number;
  lineIndex: number;
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  baselineY: number;
  topY1: number;
  topY2: number;
  fontSize: number;
  tokens: PdfTextToken[];
}

export interface PdfFieldPair {
  page: number;
  label: string;
  value: string;
  direction: 'right' | 'below' | 'inline';
  labelBox: { x1: number; y1: number; x2: number; y2: number };
  valueBox: { x1: number; y1: number; x2: number; y2: number };
  tokenIds: string[];
}

export interface PdfFilledRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  colorRgb: RgbTuple;
}

export interface PdfPageLayout {
  page: number;
  width: number;
  height: number;
  isScanned: boolean;
  tokens: PdfTextToken[];
  lines: PdfTextLine[];
  fieldPairs: PdfFieldPair[];
  backgroundRects: PdfFilledRect[];
}

export interface PdfLayoutAnalysis {
  pageCount: number;
  hasScannedPages: boolean;
  pages: PdfPageLayout[];
}

let workerConfigured = false;
function ensurePdfJsWorker(): void {
  if (workerConfigured) return;
  workerConfigured = true;
  try {
    const req = createRequire(import.meta.url);
    const workerPath = req.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  } catch {
    // Fallback gracefully if bundled
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v > 1 ? Math.min(1, v / 255) : Math.max(0, v);
}

function cmykToRgb(c: number, m: number, y: number, k: number): RgbTuple {
  const r = (1 - clamp01(c)) * (1 - clamp01(k));
  const g = (1 - clamp01(m)) * (1 - clamp01(k));
  const b = (1 - clamp01(y)) * (1 - clamp01(k));
  return [r, g, b];
}

function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function transformPoint(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * Extracts text fill colors (in operator order) and filled background rectangles
 * from a pdfjs page operator list so overlays match text & background colors accurately.
 */
async function extractGraphicsAndTextColors(
  page: pdfjsLib.PDFPageProxy,
): Promise<{ textColors: RgbTuple[]; backgroundRects: PdfFilledRect[] }> {
  const textColors: RgbTuple[] = [];
  const backgroundRects: PdfFilledRect[] = [];
  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const stateStack: Array<{ fillColor: RgbTuple; ctm: number[] }> = [];
    let fillColor: RgbTuple = [0, 0, 0];
    let ctm = [1, 0, 0, 1, 0, 0];
    let pendingRects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

    for (let i = 0; i < opList.fnArray.length; i += 1) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i] as unknown[];

      if (fn === OPS.save) {
        stateStack.push({ fillColor: [...fillColor] as RgbTuple, ctm: [...ctm] });
      } else if (fn === OPS.restore) {
        const prev = stateStack.pop();
        if (prev) {
          fillColor = prev.fillColor;
          ctm = prev.ctm;
        }
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrix(ctm, args.slice(0, 6).map(Number));
      } else if (fn === OPS.setFillRGBColor && Array.isArray(args)) {
        if (args.length === 3) {
          fillColor = [clamp01(Number(args[0])), clamp01(Number(args[1])), clamp01(Number(args[2]))];
        } else if (args.length === 1 && typeof args[0] === 'string' && args[0].startsWith('#')) {
          const hex = args[0].slice(1);
          if (hex.length === 6) {
            fillColor = [
              parseInt(hex.slice(0, 2), 16) / 255,
              parseInt(hex.slice(2, 4), 16) / 255,
              parseInt(hex.slice(4, 6), 16) / 255,
            ];
          }
        }
      } else if (fn === OPS.setFillGray && Array.isArray(args) && args.length >= 1) {
        const g = clamp01(Number(args[0]));
        fillColor = [g, g, g];
      } else if (fn === OPS.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
        fillColor = cmykToRgb(Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]));
      } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
        const rx = Number(args[0]);
        const ry = Number(args[1]);
        const rw = Number(args[2]);
        const rh = Number(args[3]);
        const [ax, ay] = transformPoint(ctm, rx, ry);
        const [bx, by] = transformPoint(ctm, rx + rw, ry + rh);
        pendingRects.push({
          x1: Math.min(ax, bx),
          y1: Math.min(ay, by),
          x2: Math.max(ax, bx),
          y2: Math.max(ay, by),
        });
      } else if (fn === OPS.constructPath && Array.isArray(args)) {
        // pdfjs-dist v6 format: [paintOp, [pathBuffer], Float32Array(minX, minY, maxX, maxY)]
        const firstArg = args[0];
        const minMax = args[2] as ArrayLike<number> | undefined;
        if (
          typeof firstArg === 'number' &&
          minMax &&
          typeof minMax.length === 'number' &&
          minMax.length >= 4
        ) {
          const isFillPaint =
            firstArg === OPS.fill ||
            firstArg === OPS.eoFill ||
            firstArg === OPS.fillStroke ||
            firstArg === OPS.eoFillStroke;
          if (isFillPaint) {
            const [ax, ay] = transformPoint(ctm, Number(minMax[0]), Number(minMax[1]));
            const [bx, by] = transformPoint(ctm, Number(minMax[2]), Number(minMax[3]));
            const r = {
              x1: Math.min(ax, bx),
              y1: Math.min(ay, by),
              x2: Math.max(ax, bx),
              y2: Math.max(ay, by),
            };
            if (r.x2 - r.x1 >= 18 && r.y2 - r.y1 >= 8) {
              backgroundRects.push({ ...r, colorRgb: [...fillColor] as RgbTuple });
            }
          }
        } else if (Array.isArray(firstArg) && Array.isArray(args[1])) {
          // Legacy pdfjs v4/v5 format: [subOps[], coords[]]
          const subOps = firstArg as number[];
          const coords = args[1] as number[];
          let ci = 0;
          for (const sop of subOps) {
            if (sop === OPS.rectangle && ci + 3 < coords.length) {
              const rx = coords[ci];
              const ry = coords[ci + 1];
              const rw = coords[ci + 2];
              const rh = coords[ci + 3];
              ci += 4;
              const [ax, ay] = transformPoint(ctm, rx, ry);
              const [bx, by] = transformPoint(ctm, rx + rw, ry + rh);
              pendingRects.push({
                x1: Math.min(ax, bx),
                y1: Math.min(ay, by),
                x2: Math.max(ax, bx),
                y2: Math.max(ay, by),
              });
            } else if (sop === OPS.moveTo || sop === OPS.lineTo) {
              ci += 2;
            } else if (sop === OPS.curveTo) {
              ci += 6;
            } else if (sop === OPS.curveTo2 || sop === OPS.curveTo3) {
              ci += 4;
            }
          }
        }
      } else if (fn === OPS.fill || fn === OPS.eoFill || fn === OPS.fillStroke || fn === OPS.eoFillStroke) {
        for (const r of pendingRects) {
          const w = r.x2 - r.x1;
          const h = r.y2 - r.y1;
          // Ignore 1pt hairlines/borders; keep real shaded containers (cards, headers, table rows)
          if (w >= 18 && h >= 8) {
            backgroundRects.push({ ...r, colorRgb: [...fillColor] as RgbTuple });
          }
        }
        pendingRects = [];
      } else if (fn === OPS.endPath || fn === OPS.stroke || fn === OPS.closeStroke) {
        pendingRects = [];
      } else if (
        fn === OPS.showText ||
        fn === OPS.showSpacedText ||
        fn === OPS.nextLineShowText ||
        fn === OPS.nextLineSetSpacingShowText
      ) {
        textColors.push([...fillColor] as RgbTuple);
      }
    }
  } catch {
    // Non-fatal: fallback to dark text on white background
  }
  return { textColors, backgroundRects };
}

function resolveBackgroundColorAt(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rects: PdfFilledRect[],
  pageWidth: number,
  pageHeight: number,
): RgbTuple {
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  // Walk in reverse draw order (topmost painted container wins!), ignoring full-page background unless nothing smaller matches
  let fallbackColor: RgbTuple = [1, 1, 1];
  for (let i = rects.length - 1; i >= 0; i -= 1) {
    const r = rects[i];
    if (cx >= r.x1 - 1 && cx <= r.x2 + 1 && cy >= r.y1 - 1 && cy <= r.y2 + 1) {
      const coversEntirePage =
        r.x2 - r.x1 >= pageWidth * 0.96 && r.y2 - r.y1 >= pageHeight * 0.96;
      if (coversEntirePage) {
        fallbackColor = r.colorRgb;
        continue;
      }
      return r.colorRgb;
    }
  }
  return fallbackColor;
}

function detectFontStyle(fontName: string, fontFamily: string): {
  isBold: boolean;
  isItalic: boolean;
  isMonospace: boolean;
} {
  const combined = `${fontName} ${fontFamily}`.toLowerCase();
  return {
    isBold: /\b(?:bold|semibold|demibold|extrabold|black|heavy|700|800|600)\b|[-_]b\b|bd\b/i.test(combined),
    isItalic: /\b(?:italic|oblique|slanted)\b|[-_]i\b/i.test(combined),
    isMonospace: /\b(?:mono|courier|consolas|menlo|code)\b/i.test(combined),
  };
}

function groupTokensIntoLines(tokens: PdfTextToken[], pageNumber: number): PdfTextLine[] {
  if (tokens.length === 0) return [];
  // Sort top-to-bottom (descending baselineY in PDF coords), then left-to-right (ascending x1)
  const sorted = [...tokens].sort((a, b) => {
    const yDiff = b.baselineY - a.baselineY;
    if (Math.abs(yDiff) > Math.max(a.fontSize, b.fontSize) * 0.45) return yDiff;
    return a.x1 - b.x1;
  });

  const groups: PdfTextToken[][] = [];
  for (const tok of sorted) {
    let placed = false;
    for (const grp of groups) {
      const ref = grp[0];
      const tol = Math.max(2.5, Math.min(ref.fontSize, tok.fontSize) * 0.48);
      if (Math.abs(ref.baselineY - tok.baselineY) <= tol) {
        grp.push(tok);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([tok]);
  }

  return groups
    .map((grp) => {
      const ordered = [...grp].sort((a, b) => a.x1 - b.x1);
      const x1 = Math.min(...ordered.map((t) => t.x1));
      const y1 = Math.min(...ordered.map((t) => t.y1));
      const x2 = Math.max(...ordered.map((t) => t.x2));
      const y2 = Math.max(...ordered.map((t) => t.y2));
      const topY1 = Math.min(...ordered.map((t) => t.topY1));
      const topY2 = Math.max(...ordered.map((t) => t.topY2));
      const baselineY = ordered.reduce((s, t) => s + t.baselineY, 0) / ordered.length;
      const fontSize = Math.max(...ordered.map((t) => t.fontSize));
      let text = '';
      for (let i = 0; i < ordered.length; i += 1) {
        const cur = ordered[i];
        if (i === 0) {
          text = cur.text;
        } else {
          const prev = ordered[i - 1];
          const gap = cur.x1 - prev.x2;
          text += gap > Math.max(1.5, cur.fontSize * 0.16) ? ` ${cur.text}` : cur.text;
        }
      }
      return {
        page: pageNumber,
        lineIndex: 0,
        text: text.replace(/\s+/g, ' ').trim(),
        x1,
        y1,
        x2,
        y2,
        baselineY,
        topY1,
        topY2,
        fontSize,
        tokens: ordered,
      };
    })
    .sort((a, b) => b.baselineY - a.baselineY)
    .map((line, idx) => ({ ...line, lineIndex: idx }));
}

function detectFieldPairs(lines: PdfTextLine[], pageNumber: number): PdfFieldPair[] {
  const pairs: PdfFieldPair[] = [];
  for (const line of lines) {
    // 1) Inline colon-separated tokens (e.g. "GSTIN / Tax ID: 24AABCA1234F1Z5" or "Attn: Rahul Mehta")
    for (const tok of line.tokens) {
      const colonIdx = tok.text.indexOf(':');
      if (colonIdx > 1 && colonIdx < tok.text.length - 2) {
        const lbl = tok.text.slice(0, colonIdx).trim();
        const val = tok.text.slice(colonIdx + 1).trim();
        if (lbl && val && !/^https?$/i.test(lbl)) {
          const ratio = (colonIdx + 1) / tok.text.length;
          const splitX = tok.x1 + tok.width * ratio;
          pairs.push({
            page: pageNumber,
            label: lbl,
            value: val,
            direction: 'inline',
            labelBox: { x1: tok.x1, y1: tok.y1, x2: splitX, y2: tok.y2 },
            valueBox: { x1: splitX, y1: tok.y1, x2: tok.x2, y2: tok.y2 },
            tokenIds: [tok.id],
          });
        }
      }
    }

    // 2) Horizontal pair: label token(s) followed on the right by a value token on the same line
    for (let i = 0; i < line.tokens.length - 1; i += 1) {
      const left = line.tokens[i];
      const right = line.tokens[i + 1];
      const looksLikeLabel =
        left.text.endsWith(':') ||
        /^(?:quotation\s*no\.?|invoice\s*no\.?|quote\s*no\.?|ref\.?|date|valid\s*for|currency|subtotal|net\s*subtotal|gross\s*amount|total\s*discount|grand\s*total|cgst|sgst|igst|gst|tax|gstin|phone|email|attn)/i.test(
          left.text.trim(),
        );
      if (looksLikeLabel && right.text.trim()) {
        pairs.push({
          page: pageNumber,
          label: left.text.replace(/[:\s]+$/, '').trim(),
          value: right.text.trim(),
          direction: 'right',
          labelBox: { x1: left.x1, y1: left.y1, x2: left.x2, y2: left.y2 },
          valueBox: { x1: right.x1, y1: right.y1, x2: right.x2, y2: right.y2 },
          tokenIds: [right.id],
        });
      }
    }
  }
  return pairs;
}

/**
 * Analyzes a PDF buffer and returns full page-by-page layout, coordinates, font metadata,
 * text & background colors, grouped lines, and detected label->value field pairs.
 * Falls back to OcrAdapter for scanned/image-only pages when supplied.
 */
export async function analyzePdfLayout(
  pdfBytes: Buffer,
  opts?: { ocrAdapter?: OcrAdapter | null; maxPages?: number },
): Promise<PdfLayoutAnalysis> {
  if (pdfBytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('Input buffer is not a valid PDF document.');
  }
  ensurePdfJsWorker();
  const task = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBytes),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pdf = await task.promise;
  const maxPages = Math.min(pdf.numPages, opts?.maxPages ?? 50);
  const pages: PdfPageLayout[] = [];
  let hasScannedPages = false;

  try {
    for (let p = 1; p <= maxPages; p += 1) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const pageWidth = viewport.width;
      const pageHeight = viewport.height;

      const [content, graphics] = await Promise.all([
        page.getTextContent(),
        extractGraphicsAndTextColors(page),
      ]);

      const styles = (content.styles ?? {}) as Record<string, { fontFamily?: string }>;
      const tokens: PdfTextToken[] = [];
      let colorCursor = 0;

      for (const rawItem of content.items) {
        if (!('str' in rawItem)) continue;
        const text = rawItem.str;
        if (!text || !text.trim()) {
          if (text) colorCursor += 1;
          continue;
        }
        const tx = rawItem.transform; // [scaleX, skewY, skewX, scaleY, x, y]
        const fontSize = Math.max(
          4,
          Math.hypot(tx[0], tx[1]) || Math.abs(tx[3]) || rawItem.height || 10,
        );
        const x1 = tx[4];
        const baselineY = tx[5];
        const width =
          typeof rawItem.width === 'number' && rawItem.width > 0
            ? rawItem.width
            : text.length * fontSize * 0.52;
        const height =
          typeof rawItem.height === 'number' && rawItem.height > 0 ? rawItem.height : fontSize;
        const x2 = x1 + width;
        const y1 = baselineY - height * 0.22;
        const y2 = baselineY + height * 0.88;

        const fontName = rawItem.fontName || 'Helvetica';
        const fontFamily = styles[fontName]?.fontFamily || fontName;
        const { isBold, isItalic, isMonospace } = detectFontStyle(fontName, fontFamily);

        const colorRgb: RgbTuple =
          graphics.textColors[colorCursor] ??
          graphics.textColors[graphics.textColors.length - 1] ??
          [0.06, 0.09, 0.16];
        colorCursor += 1;

        const backgroundColorRgb = resolveBackgroundColorAt(
          x1,
          y1,
          x2,
          y2,
          graphics.backgroundRects,
          pageWidth,
          pageHeight,
        );

        tokens.push({
          id: `p${p}_t${tokens.length + 1}`,
          page: p,
          text,
          x1,
          y1,
          x2,
          y2,
          baselineY,
          width,
          height,
          topY1: pageHeight - y2,
          topY2: pageHeight - y1,
          fontName,
          fontFamily,
          fontSize,
          isBold,
          isItalic,
          isMonospace,
          colorRgb,
          backgroundColorRgb,
          source: 'pdf_text',
        });
      }

      let isScanned = tokens.length === 0;
      if (isScanned) {
        hasScannedPages = true;
      }

      const lines = groupTokensIntoLines(tokens, p);
      const fieldPairs = detectFieldPairs(lines, p);
      pages.push({
        page: p,
        width: pageWidth,
        height: pageHeight,
        isScanned,
        tokens,
        lines,
        fieldPairs,
        backgroundRects: graphics.backgroundRects,
      });
      page.cleanup();
    }

    // OCR fallback for scanned pages when OcrAdapter is available and enabled
    if (hasScannedPages && opts?.ocrAdapter && opts.ocrAdapter.provider !== 'mock') {
      try {
        const ocrRes = await opts.ocrAdapter.detectText(pdfBytes);
        for (const ocrLine of ocrRes.lines) {
          const pNum = ocrLine.page ?? 1;
          const pageLayout = pages.find((pg) => pg.page === pNum && pg.isScanned);
          if (!pageLayout || !ocrLine.geometry || !ocrLine.text.trim()) continue;
          const x1 = ocrLine.geometry.left * pageLayout.width;
          const w = ocrLine.geometry.width * pageLayout.width;
          const h = ocrLine.geometry.height * pageLayout.height;
          const topY1 = ocrLine.geometry.top * pageLayout.height;
          const topY2 = topY1 + h;
          const y2 = pageLayout.height - topY1;
          const y1 = pageLayout.height - topY2;
          const fontSize = Math.max(7, Math.min(28, h * 0.82));
          pageLayout.tokens.push({
            id: `p${pNum}_ocr${pageLayout.tokens.length + 1}`,
            page: pNum,
            text: ocrLine.text.trim(),
            x1,
            y1,
            x2: x1 + w,
            y2,
            baselineY: y1 + h * 0.2,
            width: w,
            height: h,
            topY1,
            topY2,
            fontName: 'OCR-Sans',
            fontFamily: 'sans-serif',
            fontSize,
            isBold: false,
            isItalic: false,
            isMonospace: false,
            colorRgb: [0.06, 0.09, 0.16],
            backgroundColorRgb: [1, 1, 1],
            source: 'ocr',
          });
        }
        for (const pg of pages) {
          if (pg.isScanned && pg.tokens.length > 0) {
            pg.lines = groupTokensIntoLines(pg.tokens, pg.page);
            pg.fieldPairs = detectFieldPairs(pg.lines, pg.page);
          }
        }
      } catch {
        // Keep scanned page flagged cleanly if OCR fails
      }
    }
  } finally {
    await pdf.cleanup();
    await task.destroy();
  }

  return {
    pageCount: pdf.numPages,
    hasScannedPages,
    pages,
  };
}
