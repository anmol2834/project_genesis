/**
 * Stage 2 — Exact Target Identification Engine (Spatial Coordinate Lookup).
 *
 * Translates natural-language (English & Hinglish) or structured PDF edit requests
 * into exact target bounding boxes on the PDF layout:
 *  1. Relative-to-Label (`"Invoice number ke aage wali value INV-999 kar do"`,
 *     `"Change Quotation No to QT-999"`, `"Change GSTIN to 27..."`):
 *     Locates the label coordinates (x1, y1, x2, y2) and identifies the exact value
 *     immediately to the right (+X on same Y-band), inline after `:`, or below (+Y aligned on X-band).
 *  2. Table Cell Intersection (`"Change discount of DAHD0081 to 15%"`):
 *     Intersects the row anchor Y-band (SKU/title) with the column header X-band (`DISC.`, `QTY`, `UNIT PRICE`, `AMOUNT`).
 *  3. Exact / Substring Text Match (`"Replace Rahul Mehta with Priya Sharma"`):
 *     Matches contiguous tokens or proportional character slices within a single token.
 *  4. Explicit Coordinate Box (`bbox: [x1, y1, x2, y2]`):
 *     Directly targets user/AI-selected coordinates.
 */
import type { PdfLayoutAnalysis, PdfPageLayout, PdfTextLine, PdfTextToken, RgbTuple } from './pdf-coordinate-analyzer.js';

export type TargetDirection = 'right' | 'below' | 'auto';

export interface PdfEditRequest {
  /** Natural-language mode selector (inferred automatically when omitted). */
  mode?: 'relative_to_label' | 'table_cell' | 'exact_text' | 'bbox';
  /** 1-based page number hint (searches all pages when omitted). */
  page?: number;
  /** Anchor label whose adjacent value should be replaced (e.g. "Quotation No", "Invoice Number", "GSTIN", "Grand Total"). */
  anchorLabel?: string;
  /** Spatial relation from anchorLabel to target value ('right' default, falls back to 'below' when 'auto'). */
  direction?: TargetDirection;
  /** Table row identifier (SKU, product name, or row ordinal) for table_cell mode. */
  rowAnchor?: string;
  /** Table column header (e.g. "Qty", "Unit Price", "Disc.", "Amount", "HSN/SAC") for table_cell mode. */
  columnHeader?: string;
  /** Exact existing text to find & replace. */
  matchText?: string;
  /** Explicit PDF coordinate box [x1, y1, x2, y2] in bottom-left PDF points. */
  bbox?: [number, number, number, number];
  /** Replacement text to overlay. */
  replacementText: string;
  /** Optional explicit font size override in points. */
  fontSize?: number;
  /** Optional explicit hex text color override (e.g. "#0f172a"). */
  colorHex?: string;
  /** Optional explicit alignment override. */
  align?: 'left' | 'center' | 'right';
}

export interface ResolvedPdfTarget {
  request: PdfEditRequest;
  page: number;
  pageWidth: number;
  pageHeight: number;
  matchedBy: 'inline_colon' | 'right_of_label' | 'below_label' | 'table_cell' | 'exact_text' | 'explicit_bbox';
  anchorLabel?: string;
  anchorBox?: { x1: number; y1: number; x2: number; y2: number };
  originalText: string;
  replacementText: string;
  /** Exact PDF-point bounding box to redact & overlay */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  baselineY: number;
  /** Safe clear horizontal space before hitting the next non-target token or right margin */
  maxAvailableWidth: number;
  /** Safe clear space on the left (for right-aligned numbers growing leftward) */
  maxLeftAvailableWidth: number;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isMonospace: boolean;
  colorRgb: RgbTuple;
  backgroundColorRgb: RgbTuple;
  align: 'left' | 'center' | 'right';
  targetTokenIds: string[];
}

const LABEL_SYNONYMS: Record<string, string[]> = {
  'quotation number': ['quotation no.', 'quotation no', 'quote no.', 'quote no', 'ref', 'reference', 'qtn no'],
  'quotation no': ['quotation no.', 'quotation number', 'quote no.', 'quote no', 'ref', 'reference'],
  'invoice number': ['invoice no.', 'invoice no', 'inv no.', 'inv no', 'quotation no.', 'quotation no', 'ref'],
  'invoice no': ['invoice no.', 'invoice number', 'inv no.', 'quotation no.'],
  'date': ['date', 'quote date', 'quotation date', 'dated'],
  'valid for': ['valid for', 'validity', 'valid until', 'valid till'],
  'validity': ['valid for', 'validity', 'valid until'],
  'currency': ['currency'],
  'gstin': ['gstin / tax id', 'gstin/tax id', 'gstin', 'tax id', 'gst no'],
  'contact person': ['attn', 'attention', 'contact person', 'contact'],
  'attn': ['attn', 'attention', 'contact person'],
  'grand total': ['grand total (excl. tax)', 'grand total', 'total payable', 'net payable', 'final total'],
  'subtotal': ['net subtotal', 'subtotal', 'sub total'],
  'discount': ['total discount', 'order discount', 'discount', 'disc.', 'disc'],
  'qty': ['qty', 'qty / effort', 'quantity', 'nos'],
  'quantity': ['qty', 'qty / effort', 'quantity'],
  'unit price': ['unit price', 'rate', 'price'],
  'rate': ['unit price', 'rate', 'price'],
  'amount': ['amount', 'total', 'line total'],
  'hsn': ['hsn/sac', 'hsn', 'sac'],
};

function normLabel(s: string): string {
  return s
    .toLowerCase()
    .replace(/[:.\-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function expandLabelAliases(label: string): string[] {
  const base = normLabel(label);
  const out = new Set<string>([base]);
  for (const [k, vals] of Object.entries(LABEL_SYNONYMS)) {
    if (base === k || vals.some((v) => normLabel(v) === base)) {
      out.add(k);
      for (const v of vals) out.add(normLabel(v));
    }
  }
  return [...out];
}

function inferAlignment(text: string, x1: number, x2: number, pageWidth: number): 'left' | 'center' | 'right' {
  const t = text.trim();
  // Currency, percentages, and numeric values align right so columns stay crisp
  if (/^[−\-+]?(?:₹|\$|€|£|Rs\.?\s*)?\d[\d,]*(?:\.\d+)?%?$/.test(t)) {
    return 'right';
  }
  const mid = (x1 + x2) / 2;
  if (Math.abs(mid - pageWidth / 2) < pageWidth * 0.06 && x1 > pageWidth * 0.25 && x2 < pageWidth * 0.75) {
    return 'center';
  }
  return 'left';
}

function parseHexColor(hex: string | undefined): RgbTuple | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function computeClearSpace(
  page: PdfPageLayout,
  y1: number,
  y2: number,
  x1: number,
  x2: number,
  excludeIds: Set<string>,
): { maxAvailableWidth: number; maxLeftAvailableWidth: number } {
  let rightBoundary = page.width - 14;
  let leftBoundary = 14;
  for (const tok of page.tokens) {
    if (excludeIds.has(tok.id)) continue;
    const verticalOverlap = Math.min(y2, tok.y2) - Math.max(y1, tok.y1);
    if (verticalOverlap <= 1) continue;
    if (tok.x1 >= x2 - 2 && tok.x1 < rightBoundary) {
      rightBoundary = Math.max(x2, tok.x1 - 4);
    }
    if (tok.x2 <= x1 + 2 && tok.x2 > leftBoundary) {
      leftBoundary = Math.min(x1, tok.x2 + 4);
    }
  }
  return {
    maxAvailableWidth: Math.max(x2 - x1, rightBoundary - x1),
    maxLeftAvailableWidth: Math.max(x2 - x1, x2 - leftBoundary),
  };
}

/**
 * Parses a natural-language (English / Hinglish) direct PDF edit command into structured
 * `PdfEditRequest[]` instructions.
 *
 * Examples supported:
 *  - "Invoice number ke aage wali value INV-2026-999 kar do"
 *  - "Quotation no ke right side wali value QT-999 badal do"
 *  - "Change Quotation No to QT/26-27/00500"
 *  - "Change GSTIN to 27AABCM1234F1Z5"
 *  - "Replace Rahul Mehta with Priya Sharma"
 *  - "Change discount of DAHD0081 to 15%"
 *  - "Change Grand Total to ₹95,000.00"
 */
export function parseDirectPdfEditInstructions(rawInstruction: string): PdfEditRequest[] {
  const norm = rawInstruction.normalize('NFKC').trim();
  if (!norm) return [];

  // Split multi-edit instructions joined by newlines or semicolons
  const clauses = norm
    .split(/(?:\n+|;\s*)/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 4);

  const edits: PdfEditRequest[] = [];

  for (const clause of clauses) {
    const pageM = /\b(?:on\s+)?page\s*#?\s*(\d+)\b/i.exec(clause);
    const page = pageM ? Number(pageM[1]) : undefined;
    const work = clause.replace(/\b(?:on\s+)?page\s*#?\s*\d+\b/gi, '').trim();

    // 1) Hinglish spatial right/below of label:
    //    "<label> ke aage wali value <newVal> kar do / badal do / set karo"
    //    "<label> ke niche wali value <newVal> kar do"
    const hinglishSpatial =
      /^(.+?)\s+ke\s+(aage|right(?:\s+side)?|saamne|samne|baad|niche|neeche|below)\s+(?:wali\s+|wala\s+)?(?:value|text|number|no\.?|naam|name|amount|price)?\s*(?:ko\s+)?["']?([^"']+?)["']?\s*(?:kar\s*do|kardo|karo|badal\s*do|badlo|set\s*karo|likh\s*do|rakh\s*do)\.?$/i.exec(
        work,
      );
    if (hinglishSpatial?.[1] && hinglishSpatial[3]) {
      const dir = /niche|neeche|below/i.test(hinglishSpatial[2]) ? 'below' : 'right';
      edits.push({
        mode: 'relative_to_label',
        page,
        anchorLabel: hinglishSpatial[1].replace(/^(?:please|pls)\s+/i, '').trim(),
        direction: dir,
        replacementText: hinglishSpatial[3].trim(),
      });
      continue;
    }

    // 2) Table cell edit:
    //    "Change discount of DAHD0081 to 15%" / "Update unit price for DAHD0081 to ₹12,500"
    //    "Set qty of DAHD0081 to 25"
    const tableCellRe =
      /^(?:please\s+|pls\s+)?(?:change|update|set|edit|modify)\s+(?:the\s+)?(qty|quantity|unit\s+price|rate|price|disc(?:ount)?|amount|hsn(?:\s*\/\s*sac)?)\s+(?:of|for|in\s+row|on)\s+([A-Za-z0-9][A-Za-z0-9\-_/]{2,32})\s+(?:to|as|=)\s+["']?(.+?)["']?\.?$/i.exec(
        work,
      );
    if (tableCellRe?.[1] && tableCellRe[2] && tableCellRe[3]) {
      edits.push({
        mode: 'table_cell',
        page,
        columnHeader: tableCellRe[1].trim(),
        rowAnchor: tableCellRe[2].trim(),
        replacementText: tableCellRe[3].trim(),
      });
      continue;
    }

    // 3) Explicit Replace X with Y:
    //    "Replace 'Rahul Mehta' with 'Priya Sharma'" / "Change 'QT-101' to 'QT-202'"
    const replaceRe =
      /^(?:please\s+|pls\s+)?(?:replace|swap|substitute)\s+(?:the\s+text\s+)?["']?(.+?)["']?\s+(?:with|by|to)\s+["']?(.+?)["']?\.?$/i.exec(
        work,
      );
    if (replaceRe?.[1] && replaceRe[2]) {
      edits.push({
        mode: 'exact_text',
        page,
        matchText: replaceRe[1].trim(),
        replacementText: replaceRe[2].trim(),
      });
      continue;
    }

    // 4) "Change/Update/Set <label or text> to <newValue>"
    //    First checked as relative_to_label if label is a known field/label, else exact_text fallback in resolver!
    const changeToRe =
      /^(?:please\s+|pls\s+)?(?:change|update|set|edit|modify|correct|fix)\s+(?:the\s+)?(?:value\s+(?:next\s+to|after|of|below)\s+)?["']?(.+?)["']?\s+(?:to|as|=|into)\s+["']?(.+?)["']?\.?$/i.exec(
        work,
      );
    if (changeToRe?.[1] && changeToRe[2]) {
      const target = changeToRe[1].trim();
      const val = changeToRe[2].trim();
      const belowHint = /\bbelow\b/i.test(work);
      edits.push({
        mode: 'relative_to_label',
        page,
        anchorLabel: target,
        matchText: target,
        direction: belowHint ? 'below' : 'auto',
        replacementText: val,
      });
      continue;
    }

    // 5) Hinglish "<target> ko <newVal> kar do / badal do"
    const hinglishDirect =
      /^(.+?)\s+ko\s+["']?([^"']+?)["']?\s+(?:kar\s*do|kardo|karo|badal\s*do|badlo|bana\s*do)\.?$/i.exec(work);
    if (hinglishDirect?.[1] && hinglishDirect[2]) {
      const target = hinglishDirect[1].replace(/^(?:please|pls)\s+/i, '').trim();
      edits.push({
        mode: 'relative_to_label',
        page,
        anchorLabel: target,
        matchText: target,
        direction: 'auto',
        replacementText: hinglishDirect[2].trim(),
      });
    }
  }

  return edits;
}

function findExactTextInPage(
  page: PdfPageLayout,
  matchText: string,
  req: PdfEditRequest,
): ResolvedPdfTarget | null {
  const needle = matchText.trim().toLowerCase();
  if (!needle) return null;

  for (const line of page.lines) {
    // 1) Substring match inside a single token (computes exact proportional X-slice!)
    for (const tok of line.tokens) {
      const low = tok.text.toLowerCase();
      const idx = low.indexOf(needle);
      if (idx >= 0) {
        const isWhole = idx === 0 && needle.length === tok.text.length;
        const startRatio = idx / Math.max(1, tok.text.length);
        const endRatio = (idx + needle.length) / Math.max(1, tok.text.length);
        const x1 = tok.x1 + tok.width * startRatio;
        const x2 = tok.x1 + tok.width * endRatio;
        const origSub = tok.text.slice(idx, idx + needle.length);
        const clear = computeClearSpace(page, tok.y1, tok.y2, x1, x2, new Set([tok.id]));
        const maxRight = isWhole ? clear.maxAvailableWidth : Math.max(x2 - x1, tok.x2 - x1);
        return {
          request: req,
          page: page.page,
          pageWidth: page.width,
          pageHeight: page.height,
          matchedBy: 'exact_text',
          originalText: origSub,
          replacementText: req.replacementText,
          x1,
          y1: tok.y1,
          x2,
          y2: tok.y2,
          baselineY: tok.baselineY,
          maxAvailableWidth: maxRight,
          maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
          fontSize: req.fontSize ?? tok.fontSize,
          isBold: tok.isBold,
          isItalic: tok.isItalic,
          isMonospace: tok.isMonospace,
          colorRgb: parseHexColor(req.colorHex) ?? tok.colorRgb,
          backgroundColorRgb: tok.backgroundColorRgb,
          align: req.align ?? inferAlignment(origSub, x1, x2, page.width),
          targetTokenIds: [tok.id],
        };
      }
    }

    // 2) Contiguous multi-token match on the same line
    const lineLow = line.text.toLowerCase();
    if (lineLow.includes(needle)) {
      for (let s = 0; s < line.tokens.length; s += 1) {
        let joined = '';
        for (let e = s; e < line.tokens.length; e += 1) {
          joined = e === s ? line.tokens[e].text : `${joined} ${line.tokens[e].text}`;
          if (joined.replace(/\s+/g, ' ').trim().toLowerCase() === needle) {
            const slice = line.tokens.slice(s, e + 1);
            const first = slice[0];
            const x1 = Math.min(...slice.map((t) => t.x1));
            const y1 = Math.min(...slice.map((t) => t.y1));
            const x2 = Math.max(...slice.map((t) => t.x2));
            const y2 = Math.max(...slice.map((t) => t.y2));
            const ids = slice.map((t) => t.id);
            const clear = computeClearSpace(page, y1, y2, x1, x2, new Set(ids));
            return {
              request: req,
              page: page.page,
              pageWidth: page.width,
              pageHeight: page.height,
              matchedBy: 'exact_text',
              originalText: joined.trim(),
              replacementText: req.replacementText,
              x1,
              y1,
              x2,
              y2,
              baselineY: first.baselineY,
              maxAvailableWidth: clear.maxAvailableWidth,
              maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
              fontSize: req.fontSize ?? first.fontSize,
              isBold: first.isBold,
              isItalic: first.isItalic,
              isMonospace: first.isMonospace,
              colorRgb: parseHexColor(req.colorHex) ?? first.colorRgb,
              backgroundColorRgb: first.backgroundColorRgb,
              align: req.align ?? inferAlignment(joined.trim(), x1, x2, page.width),
              targetTokenIds: ids,
            };
          }
        }
      }
    }
  }

  return null;
}

function findRelativeToLabelInPage(
  page: PdfPageLayout,
  anchorLabel: string,
  direction: TargetDirection,
  req: PdfEditRequest,
): ResolvedPdfTarget | null {
  const aliases = expandLabelAliases(anchorLabel);

  // 1) Check inline colon pairs FIRST (e.g. "GSTIN / Tax ID: 24AABCA1234F1Z5", "Attn: Rahul Mehta")
  for (const line of page.lines) {
    for (const tok of line.tokens) {
      const colonIdx = tok.text.indexOf(':');
      if (colonIdx > 1 && colonIdx < tok.text.length - 1) {
        const leftPart = normLabel(tok.text.slice(0, colonIdx));
        if (aliases.some((a) => leftPart === a || leftPart.includes(a))) {
          const valRaw = tok.text.slice(colonIdx + 1);
          const leadingSpaces = valRaw.length - valRaw.trimStart().length;
          const valStartChar = colonIdx + 1 + leadingSpaces;
          const valText = valRaw.trim();
          const ratio = valStartChar / Math.max(1, tok.text.length);
          const x1 = tok.x1 + tok.width * ratio;
          const x2 = tok.x2;
          const clear = computeClearSpace(page, tok.y1, tok.y2, x1, x2, new Set([tok.id]));
          return {
            request: req,
            page: page.page,
            pageWidth: page.width,
            pageHeight: page.height,
            matchedBy: 'inline_colon',
            anchorLabel: tok.text.slice(0, colonIdx).trim(),
            anchorBox: { x1: tok.x1, y1: tok.y1, x2: x1, y2: tok.y2 },
            originalText: valText,
            replacementText: req.replacementText,
            x1,
            y1: tok.y1,
            x2,
            y2: tok.y2,
            baselineY: tok.baselineY,
            maxAvailableWidth: clear.maxAvailableWidth,
            maxLeftAvailableWidth: x2 - x1,
            fontSize: req.fontSize ?? tok.fontSize,
            isBold: tok.isBold,
            isItalic: tok.isItalic,
            isMonospace: tok.isMonospace,
            colorRgb: parseHexColor(req.colorHex) ?? tok.colorRgb,
            backgroundColorRgb: tok.backgroundColorRgb,
            align: req.align ?? inferAlignment(valText, x1, x2, page.width),
            targetTokenIds: [tok.id],
          };
        }
      }
    }
  }

  // 2) Locate anchor token span across lines
  let anchorLine: PdfTextLine | null = null;
  let anchorSpan: PdfTextToken[] = [];
  for (const line of page.lines) {
    for (let s = 0; s < line.tokens.length; s += 1) {
      let acc = '';
      for (let e = s; e < Math.min(line.tokens.length, s + 5); e += 1) {
        acc = e === s ? line.tokens[e].text : `${acc} ${line.tokens[e].text}`;
        const nAcc = normLabel(acc);
        if (aliases.some((a) => nAcc === a || (a.length >= 4 && nAcc.startsWith(a) && nAcc.length <= a.length + 10))) {
          anchorLine = line;
          anchorSpan = line.tokens.slice(s, e + 1);
          break;
        }
      }
      if (anchorSpan.length > 0) break;
    }
    if (anchorSpan.length > 0) break;
  }

  if (!anchorLine || anchorSpan.length === 0) return null;

  const anchorBox = {
    x1: Math.min(...anchorSpan.map((t) => t.x1)),
    y1: Math.min(...anchorSpan.map((t) => t.y1)),
    x2: Math.max(...anchorSpan.map((t) => t.x2)),
    y2: Math.max(...anchorSpan.map((t) => t.y2)),
  };
  const anchorText = anchorSpan.map((t) => t.text).join(' ').trim();
  const lastAnchorIdx = anchorLine.tokens.indexOf(anchorSpan[anchorSpan.length - 1]);

  // 2a) Search RIGHT (+X on the exact same Y-band!)
  if (direction === 'right' || direction === 'auto') {
    const rightCandidates = anchorLine.tokens.slice(lastAnchorIdx + 1);
    if (rightCandidates.length > 0) {
      // Collect contiguous value tokens before a large multi-field gap (e.g. meta bar "QUOTATION NO. QT-108   DATE 27 Dec")
      const valueTokens: PdfTextToken[] = [rightCandidates[0]];
      for (let i = 1; i < rightCandidates.length; i += 1) {
        const prev = rightCandidates[i - 1];
        const cur = rightCandidates[i];
        const gap = cur.x1 - prev.x2;
        const looksLikeNextLabel =
          /^(?:date|valid\s*for|currency|gstin|phone|email|ship\s*to)$/i.test(cur.text.trim()) ||
          (cur.text === cur.text.toUpperCase() && cur.text.length >= 4 && gap > cur.fontSize * 1.4);
        if (gap > Math.max(18, cur.fontSize * 2.2) || looksLikeNextLabel) break;
        valueTokens.push(cur);
      }
      const first = valueTokens[0];
      const x1 = Math.min(...valueTokens.map((t) => t.x1));
      const y1 = Math.min(...valueTokens.map((t) => t.y1));
      const x2 = Math.max(...valueTokens.map((t) => t.x2));
      const y2 = Math.max(...valueTokens.map((t) => t.y2));
      const origText = valueTokens.map((t) => t.text).join(' ').trim();
      const ids = valueTokens.map((t) => t.id);
      const clear = computeClearSpace(page, y1, y2, x1, x2, new Set(ids));
      return {
        request: req,
        page: page.page,
        pageWidth: page.width,
        pageHeight: page.height,
        matchedBy: 'right_of_label',
        anchorLabel: anchorText,
        anchorBox,
        originalText: origText,
        replacementText: req.replacementText,
        x1,
        y1,
        x2,
        y2,
        baselineY: first.baselineY,
        maxAvailableWidth: clear.maxAvailableWidth,
        maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
        fontSize: req.fontSize ?? first.fontSize,
        isBold: first.isBold,
        isItalic: first.isItalic,
        isMonospace: first.isMonospace,
        colorRgb: parseHexColor(req.colorHex) ?? first.colorRgb,
        backgroundColorRgb: first.backgroundColorRgb,
        align: req.align ?? inferAlignment(origText, x1, x2, page.width),
        targetTokenIds: ids,
      };
    }
  }

  // 2b) Search BELOW (+Y in top-down = lower baselineY in PDF points, X-aligned with anchor!)
  if (direction === 'below' || direction === 'auto') {
    const belowLines = page.lines.filter(
      (l) => l.baselineY < anchorLine!.baselineY - 2 && anchorLine!.baselineY - l.baselineY <= 48,
    );
    for (const bl of belowLines) {
      const aligned = bl.tokens.filter((t) => t.x2 >= anchorBox.x1 - 12 && t.x1 <= anchorBox.x2 + 60);
      if (aligned.length > 0) {
        const first = aligned[0];
        const x1 = Math.min(...aligned.map((t) => t.x1));
        const y1 = Math.min(...aligned.map((t) => t.y1));
        const x2 = Math.max(...aligned.map((t) => t.x2));
        const y2 = Math.max(...aligned.map((t) => t.y2));
        const origText = aligned.map((t) => t.text).join(' ').trim();
        const ids = aligned.map((t) => t.id);
        const clear = computeClearSpace(page, y1, y2, x1, x2, new Set(ids));
        return {
          request: req,
          page: page.page,
          pageWidth: page.width,
          pageHeight: page.height,
          matchedBy: 'below_label',
          anchorLabel: anchorText,
          anchorBox,
          originalText: origText,
          replacementText: req.replacementText,
          x1,
          y1,
          x2,
          y2,
          baselineY: first.baselineY,
          maxAvailableWidth: clear.maxAvailableWidth,
          maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
          fontSize: req.fontSize ?? first.fontSize,
          isBold: first.isBold,
          isItalic: first.isItalic,
          isMonospace: first.isMonospace,
          colorRgb: parseHexColor(req.colorHex) ?? first.colorRgb,
          backgroundColorRgb: first.backgroundColorRgb,
          align: req.align ?? inferAlignment(origText, x1, x2, page.width),
          targetTokenIds: ids,
        };
      }
    }
  }

  return null;
}

function findTableCellInPage(
  page: PdfPageLayout,
  rowAnchor: string,
  columnHeader: string,
  req: PdfEditRequest,
): ResolvedPdfTarget | null {
  const colAliases = expandLabelAliases(columnHeader);
  let colBox: { x1: number; x2: number; headerBaselineY: number } | null = null;

  for (const line of page.lines) {
    // Pass 1: exact single-token header match first so column X-bounds never swallow preceding columns!
    for (const tok of line.tokens) {
      const nTok = normLabel(tok.text);
      if (colAliases.some((a) => nTok === a)) {
        colBox = { x1: tok.x1, x2: tok.x2, headerBaselineY: line.baselineY };
        break;
      }
    }
    if (colBox) break;

    // Pass 2: adjacent multi-word column headers only when tokens sit close together (no column gap!)
    for (let s = 0; s < line.tokens.length; s += 1) {
      let acc = line.tokens[s].text;
      for (let e = s + 1; e < Math.min(line.tokens.length, s + 3); e += 1) {
        const gap = line.tokens[e].x1 - line.tokens[e - 1].x2;
        if (gap > Math.max(12, line.tokens[e].fontSize * 1.6)) break;
        acc = `${acc} ${line.tokens[e].text}`;
        const nAcc = normLabel(acc);
        if (colAliases.some((a) => nAcc === a || nAcc.includes(a))) {
          colBox = {
            x1: Math.min(...line.tokens.slice(s, e + 1).map((t) => t.x1)),
            x2: Math.max(...line.tokens.slice(s, e + 1).map((t) => t.x2)),
            headerBaselineY: line.baselineY,
          };
          break;
        }
      }
      if (colBox) break;
    }
    if (colBox) break;
  }
  if (!colBox) return null;

  const rowNeedle = rowAnchor.trim().toLowerCase();
  const rowLineIdx = page.lines.findIndex(
    (l) => l.baselineY < colBox!.headerBaselineY - 4 && l.text.toLowerCase().includes(rowNeedle),
  );
  if (rowLineIdx < 0) return null;

  // Check both the matched line AND the line immediately above it (because SKU subline often sits 10-16pt below the item title + numeric columns!)
  const candidateLines = [page.lines[rowLineIdx]];
  if (rowLineIdx > 0) {
    const above = page.lines[rowLineIdx - 1];
    if (above.baselineY - page.lines[rowLineIdx].baselineY <= 22 && above.baselineY < colBox.headerBaselineY - 4) {
      candidateLines.push(above);
    }
  }

  for (const rl of candidateLines) {
    const cellTokens = rl.tokens.filter(
      (t) => t.x2 >= colBox!.x1 - 24 && t.x1 <= colBox!.x2 + 24,
    );
    if (cellTokens.length > 0) {
      const first = cellTokens[0];
      const x1 = Math.min(...cellTokens.map((t) => t.x1));
      const y1 = Math.min(...cellTokens.map((t) => t.y1));
      const x2 = Math.max(...cellTokens.map((t) => t.x2));
      const y2 = Math.max(...cellTokens.map((t) => t.y2));
      const origText = cellTokens.map((t) => t.text).join(' ').trim();
      const ids = cellTokens.map((t) => t.id);
      const clear = computeClearSpace(page, y1, y2, x1, x2, new Set(ids));
      return {
        request: req,
        page: page.page,
        pageWidth: page.width,
        pageHeight: page.height,
        matchedBy: 'table_cell',
        anchorLabel: `${rowAnchor} × ${columnHeader}`,
        originalText: origText,
        replacementText: req.replacementText,
        x1,
        y1,
        x2,
        y2,
        baselineY: first.baselineY,
        maxAvailableWidth: clear.maxAvailableWidth,
        maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
        fontSize: req.fontSize ?? first.fontSize,
        isBold: first.isBold,
        isItalic: first.isItalic,
        isMonospace: first.isMonospace,
        colorRgb: parseHexColor(req.colorHex) ?? first.colorRgb,
        backgroundColorRgb: first.backgroundColorRgb,
        align: req.align ?? inferAlignment(origText, x1, x2, page.width),
        targetTokenIds: ids,
      };
    }
  }
  return null;
}

/**
 * Resolves a `PdfEditRequest` against the extracted `PdfLayoutAnalysis`, locating the exact
 * page, bounding box, font metadata, alignment, and background color for Stage 3 redaction + overlay.
 */
export function resolvePdfEditTarget(
  layout: PdfLayoutAnalysis,
  req: PdfEditRequest,
): ResolvedPdfTarget | null {
  const candidatePages = req.page
    ? layout.pages.filter((p) => p.page === req.page)
    : layout.pages;

  if (req.mode === 'bbox' && req.bbox) {
    const pg = candidatePages[0] ?? layout.pages[0];
    if (!pg) return null;
    const [x1, y1, x2, y2] = req.bbox;
    const clear = computeClearSpace(pg, y1, y2, x1, x2, new Set());
    return {
      request: req,
      page: pg.page,
      pageWidth: pg.width,
      pageHeight: pg.height,
      matchedBy: 'explicit_bbox',
      originalText: '',
      replacementText: req.replacementText,
      x1,
      y1,
      x2,
      y2,
      baselineY: y1 + (y2 - y1) * 0.22,
      maxAvailableWidth: clear.maxAvailableWidth,
      maxLeftAvailableWidth: clear.maxLeftAvailableWidth,
      fontSize: req.fontSize ?? Math.max(8, Math.min(18, (y2 - y1) * 0.78)),
      isBold: false,
      isItalic: false,
      isMonospace: false,
      colorRgb: parseHexColor(req.colorHex) ?? [0.06, 0.09, 0.16],
      backgroundColorRgb: [1, 1, 1],
      align: req.align ?? 'left',
      targetTokenIds: [],
    };
  }

  for (const pg of candidatePages) {
    if (req.mode === 'table_cell' && req.rowAnchor && req.columnHeader) {
      const hit = findTableCellInPage(pg, req.rowAnchor, req.columnHeader, req);
      if (hit) return hit;
    }
    if ((req.mode === 'relative_to_label' || !req.mode) && req.anchorLabel) {
      const hit = findRelativeToLabelInPage(pg, req.anchorLabel, req.direction ?? 'auto', req);
      if (hit) return hit;
    }
    if (req.matchText) {
      const hit = findExactTextInPage(pg, req.matchText, req);
      if (hit) return hit;
    }
    if (req.anchorLabel && !req.matchText) {
      const hit = findExactTextInPage(pg, req.anchorLabel, req);
      if (hit) return hit;
    }
  }

  return null;
}
