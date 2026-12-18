/**
 * RFQ attachment inventory & line extractor.
 *
 * Reuses the safe knowledge spreadsheet and document parsers to:
 *  - Inventory every sheet, page, table, header, and unreadable region.
 *  - Assign stable line IDs with source coordinates (sheet/page/row).
 *  - Preserve duplicate lines (never silently deduplicating buyer demand rows!).
 *  - Split multi-demand rows (e.g. "SKU-A x 10 + SKU-B x 20") while preserving
 *    source coordinates.
 *  - Compute a normalized `groupKey` so identical technical descriptions can
 *    share one discovery search while keeping distinct line IDs, quantities,
 *    and price tiers.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { OcrAdapter } from '../../../infrastructure/documents/ocr.adapter.js';
import type { SourceFormat } from '../../knowledge/domain/categories.js';
import { normalizeText, parseQuantity } from '../../knowledge/domain/values.js';
import { inventoryDocument } from '../../knowledge/parsing/document.js';
import { inventorySpreadsheet } from '../../knowledge/parsing/spreadsheet.js';
import type { InventoryRegion } from '../../knowledge/parsing/types.js';
import { normalizeIdentifierCode } from '../../knowledge/services/knowledge-retrieval.service.js';
import { extractQuantity, extractSkuRefs } from '../../conversations/services/request-parser.service.js';
import { extractRfqDocumentIntelligence, type RfqDocumentIntelligence } from '../rfq-document-intelligence.js';

export interface ParsedRfqLine {
  lineOrdinal: number;
  lineKey: string;
  sheetName: string | null;
  pageNumber: number | null;
  rowOrdinal: number | null;
  rawText: string;
  extractedCode: string | null;
  extractedDescription: string;
  quantity: string | null;
  unit: string | null;
  requestedTier: string | null;
  sharedHeading: string | null;
  conditions: Record<string, unknown>;
  isDuplicate: boolean;
  groupKey: string;
}

export interface RfqSourceManifest {
  fileName: string;
  format: SourceFormat;
  fileHash: string;
  totalRegions: number;
  readableRegions: number;
  unreadableRegions: Array<{ key: string; page: number | null; reason: string }>;
  sheets: string[];
  extractedLineCount: number;
  ocrStatus: 'not_needed' | 'completed' | 'unavailable' | 'failed' | 'mock_test';
  warnings: string[];
  documentIntelligence?: RfqDocumentIntelligence;
}

const CODE_HEADER_RE = /\b(sku|item[\s_-]?code|part[\s_-]?(?:no|num|number|code)|model(?:[\s_-]?(?:no|code))?|product[\s_-]?code|material[\s_-]?code|code)\b/i;
const DESC_HEADER_RE = /\b(item|product|description|desc|particulars|specification|spec|service|name|material|requirement)\b/i;
const QTY_HEADER_RE = /\b(qty|quantity|nos|units?|count|volume|order[\s_-]?qty|required)\b/i;
const UNIT_HEADER_RE = /\b(uom|unit|measure)\b/i;
const TIER_HEADER_RE = /\b(tier|price[\s_-]?list|segment|buyer[\s_-]?type|channel|dealer|wholesale|retail)\b/i;
const NOTES_HEADER_RE = /\b(notes?|remarks?|condition|spec|delivery|location)\b/i;

function computeGroupKey(
  code: string | null,
  description: string,
  sharedHeading?: string | null,
  conditions?: Record<string, unknown>,
): string {
  const normDesc = normalizeText(description);
  const normHeading = sharedHeading ? normalizeText(sharedHeading) : '';
  const normNotes = typeof conditions?.notes === 'string' ? normalizeText(conditions.notes) : '';
  const basis = code
    ? `code:${normalizeIdentifierCode(code).toLowerCase()}|desc:${normDesc}|hdr:${normHeading}|notes:${normNotes}`
    : `desc:${normDesc}|hdr:${normHeading}|notes:${normNotes}`;
  return createHash('sha256').update(basis).digest('hex').slice(0, 24);
}

@Injectable()
export class RfqParserService {
  constructor(@Optional() @Inject(OcrAdapter) private readonly ocr?: OcrAdapter) {}

  async parseAttachment(
    fileName: string,
    format: SourceFormat,
    buffer: Buffer,
  ): Promise<{ manifest: RfqSourceManifest; lines: ParsedRfqLine[] }> {
    const fileHash = createHash('sha256').update(buffer).digest('hex');
    const lines: ParsedRfqLine[] = [];
    const unreadableRegions: RfqSourceManifest['unreadableRegions'] = [];
    const sheets = new Set<string>();
    const seenSignatures = new Set<string>();
    const rawPassages: string[] = [];
    let totalRegions = 0;
    let readableRegions = 0;
    let ocrStatus: RfqSourceManifest['ocrStatus'] = 'not_needed';
    let warnings: string[] = [];

    const pushLine = (entry: Omit<ParsedRfqLine, 'lineOrdinal' | 'isDuplicate' | 'groupKey'>) => {
      const sig = `${(entry.extractedCode ?? '').toLowerCase()}|${normalizeText(entry.extractedDescription)}|${entry.quantity ?? ''}`;
      const isDuplicate = seenSignatures.has(sig);
      seenSignatures.add(sig);
      lines.push({
        ...entry,
        lineOrdinal: lines.length + 1,
        isDuplicate,
        groupKey: computeGroupKey(entry.extractedCode, entry.extractedDescription, entry.sharedHeading, entry.conditions),
      });
    };

    if (format === 'csv' || format === 'xlsx') {
      const inv = await inventorySpreadsheet(format, buffer, { maxRows: 50_000 });
      warnings = inv.warnings;
      totalRegions = inv.regions.length;
      for (const region of inv.regions) {
        if (region.sheetName) sheets.add(region.sheetName);
        if (region.kind === 'unreadable') {
          unreadableRegions.push({ key: region.key, page: null, reason: region.reason ?? 'Unreadable sheet region' });
          continue;
        }
        if (region.kind !== 'table' || region.rows.length === 0) continue;
        readableRegions += 1;
        for (const col of region.columns) {
          if (col.display.trim()) rawPassages.push(col.display.trim());
        }
        for (const row of region.rows.slice(0, 60)) {
          const rowLine = row.cells.map((c) => c.display.trim()).filter(Boolean).join(' | ');
          if (rowLine) rawPassages.push(rowLine);
        }
        this.extractTableLines(region, pushLine);
      }
    } else {
      const inv = await inventoryDocument(format, buffer, { maxPages: 400 });
      warnings = inv.warnings;
      totalRegions = inv.regions.length;
      for (const region of inv.regions) {
        if (region.kind === 'unreadable') {
          unreadableRegions.push({
            key: region.key,
            page: typeof region.meta?.page === 'number' ? region.meta.page : region.firstRow,
            reason: region.reason ?? 'Unreadable scanned page (no text layer)',
          });
          continue;
        }
        const passages = inv.passages.get(region.key) ?? [];
        if (passages.length > 0) readableRegions += 1;
        for (const p of passages) {
          if (p.text.trim()) rawPassages.push(p.text.trim());
          const sharedHeading = p.headingPath.join(' > ') || null;
          const rawLines = p.text
            .split(/\n+/)
            .map((l) => l.trim())
            .filter((l) => l.length >= 3);
          rawLines.forEach((rawLine, idx) => {
            // Skip pure boilerplate headings
            if (p.kind === 'heading' && rawLines.length === 1) return;
            const subParts = this.splitMultiDemandLine(rawLine);
            subParts.forEach((part, subIdx) => {
              const skus = extractSkuRefs(part);
              const qty = extractQuantity(part);
              pushLine({
                lineKey: `p${p.page ?? 0}:o${p.ordinal}:l${idx + 1}${subParts.length > 1 ? `:${subIdx + 1}` : ''}`,
                sheetName: null,
                pageNumber: p.page,
                rowOrdinal: p.ordinal * 100 + idx + 1,
                rawText: rawLine,
                extractedCode: skus[0] ?? null,
                extractedDescription: part,
                quantity: qty,
                unit: null,
                requestedTier: null,
                sharedHeading,
                conditions: {},
              });
            });
          });
        }
      }
    }

    // If scanned PDF/image has unreadable regions, route through configured OCR adapter explicitly
    if (unreadableRegions.length > 0 && (format === 'pdf' || format === 'docx')) {
      if (this.ocr && this.ocr.provider === 'textract') {
        try {
          const ocrRes = await this.ocr.detectText(buffer);
          if (ocrRes.lines.length > 0) {
            ocrStatus = 'completed';
            ocrRes.lines.forEach((ocrLine, idx) => {
              const cleaned = ocrLine.text.trim();
              if (cleaned.length < 3) return;
              rawPassages.push(cleaned);
              const skus = extractSkuRefs(cleaned);
              const qty = extractQuantity(cleaned);
              const lowConfidence = ocrLine.confidence > 0 && ocrLine.confidence < 85;
              pushLine({
                lineKey: `ocr:l${idx + 1}`,
                sheetName: null,
                pageNumber: unreadableRegions[0]?.page ?? 1,
                rowOrdinal: idx + 1,
                rawText: cleaned,
                extractedCode: skus[0] ?? null,
                extractedDescription: cleaned,
                quantity: qty,
                unit: null,
                requestedTier: null,
                sharedHeading: 'OCR Extracted',
                conditions: lowConfidence ? { ocrAmbiguous: true, ocrConfidence: ocrLine.confidence } : { ocrConfidence: ocrLine.confidence },
              });
            });
          } else {
            ocrStatus = 'failed';
            warnings.push('OCR returned no readable lines for scanned region(s).');
          }
        } catch (err) {
          ocrStatus = 'failed';
          warnings.push(`OCR failed: ${err instanceof Error ? err.message : 'unavailable'}`);
        }
      } else {
        ocrStatus = process.env.NODE_ENV === 'test' && this.ocr?.provider === 'mock' ? 'mock_test' : 'unavailable';
        warnings.push(
          `${unreadableRegions.length} scanned/unreadable region(s) require configured OCR (AWS Textract) or manual verification.`,
        );
      }
    }

    const documentIntelligence = extractRfqDocumentIntelligence({
      fileName,
      format,
      rawPassages,
      lines,
    });

    return {
      manifest: {
        fileName,
        format,
        fileHash,
        totalRegions,
        readableRegions,
        unreadableRegions,
        sheets: [...sheets],
        extractedLineCount: lines.length,
        ocrStatus,
        warnings,
        documentIntelligence,
      },
      lines,
    };
  }

  private extractTableLines(
    region: InventoryRegion,
    pushLine: (entry: Omit<ParsedRfqLine, 'lineOrdinal' | 'isDuplicate' | 'groupKey'>) => void,
  ): void {
    const cols = region.columns;
    const findCol = (re: RegExp) => cols.find((c) => re.test(c.headerPath.join(' ')) || re.test(c.display))?.ordinal ?? null;

    const codeCol = findCol(CODE_HEADER_RE);
    const descCol = findCol(DESC_HEADER_RE);
    const qtyCol = findCol(QTY_HEADER_RE);
    const unitCol = findCol(UNIT_HEADER_RE);
    const tierCol = findCol(TIER_HEADER_RE);
    const notesCol = findCol(NOTES_HEADER_RE);

    let currentSharedHeading: string | null = null;
    for (const row of region.rows) {
      const nonEmpty = row.cells.filter((c) => c.display.trim().length > 0);
      if (nonEmpty.length === 0) continue;

      // Single-cell section heading row inside a BOQ/RFQ table (e.g. "SECTION A: ELECTRICAL")
      if (nonEmpty.length === 1 && nonEmpty[0].display.length <= 100 && !/\d{3,}/.test(nonEmpty[0].display) && !codeCol) {
        currentSharedHeading = nonEmpty[0].display.trim();
        continue;
      }

      const cellAt = (ord: number | null) => (ord ? row.cells.find((c) => c.c === ord)?.display.trim() ?? '' : '');
      const rawCode = cellAt(codeCol);
      const rawDesc = cellAt(descCol);
      const rawQty = cellAt(qtyCol);
      const rawUnit = cellAt(unitCol);
      const rawTier = cellAt(tierCol);
      const rawNotes = cellAt(notesCol);

      const rawText = nonEmpty.map((c) => c.display.trim()).join(' | ');
      const fallbackDesc = rawDesc || rawCode || rawText;
      if (!fallbackDesc) continue;

      // Multi-demand row split when a single cell contains " + " or " ; " separating two explicit items
      const demandParts = !rawCode ? this.splitMultiDemandLine(fallbackDesc) : [fallbackDesc];

      demandParts.forEach((part, subIdx) => {
        const parsedQty = rawQty ? parseQuantity(rawQty) : null;
        const qtyStr =
          parsedQty && (parsedQty.state === 'value' || parsedQty.state === 'zero')
            ? parsedQty.numeric
            : extractQuantity(part);
        const unitStr = rawUnit || parsedQty?.unit || null;
        const inferredSkus = rawCode ? [normalizeIdentifierCode(rawCode)] : extractSkuRefs(part);

        pushLine({
          lineKey: `${region.sheetName ?? region.key}:r${row.sourceRow}${demandParts.length > 1 ? `:${subIdx + 1}` : ''}`,
          sheetName: region.sheetName,
          pageNumber: null,
          rowOrdinal: row.sourceRow,
          rawText,
          extractedCode: inferredSkus[0] ?? null,
          extractedDescription: part,
          quantity: qtyStr,
          unit: unitStr,
          requestedTier: rawTier || null,
          sharedHeading: currentSharedHeading,
          conditions: rawNotes ? { notes: rawNotes } : {},
        });
      });
    }
  }

  /** Splits explicit multi-demand lines like "SKU-101 (10 pcs) + SKU-102 (20 pcs)" while leaving single descriptions intact. */
  private splitMultiDemandLine(text: string): string[] {
    if (!/\s+(?:\+|;)\s+/.test(text)) return [text];
    const parts = text
      .split(/\s+(?:\+|;)\s+/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 3);
    if (parts.length <= 1) return [text];
    // Split only if at least two segments contain a SKU or quantity marker
    const meaningful = parts.filter((p) => extractSkuRefs(p).length > 0 || extractQuantity(p) !== null);
    return meaningful.length >= 2 ? parts : [text];
  }
}
