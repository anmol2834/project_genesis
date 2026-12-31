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
import type { AttachmentFormat } from '../../conversations/services/conversation-attachment.service.js';
import type { SourceFormat } from '../../knowledge/domain/categories.js';
import { normalizeText, parseQuantity } from '../../knowledge/domain/values.js';
import { inventoryDocument } from '../../knowledge/parsing/document.js';
import { inventorySpreadsheet } from '../../knowledge/parsing/spreadsheet.js';
import type { InventoryRegion } from '../../knowledge/parsing/types.js';
import { normalizeIdentifierCode } from '../../knowledge/services/knowledge-retrieval.service.js';
import { extractQuantity, extractSkuRefs } from '../../conversations/services/request-parser.service.js';
import { isAddressLikeLine, parseCommercialMessage } from '../../conversations/domain/commercial-source-parser.js';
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
  format: AttachmentFormat;
  fileHash: string;
  totalRegions: number;
  readableRegions: number;
  unreadableRegions: Array<{ key: string; page: number | null; reason: string }>;
  excludedRegions?: Array<{ key: string; kind: string; reason: string; rowCount: number }>;
  hiddenRowsCount?: number;
  missingFormulaCells?: string[];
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
const DISCOUNT_HEADER_RE = /\b(disc(?:ount)?(?:\s*%)?)\b/i;
const TAX_HEADER_RE = /\b(tax|gst|vat)(?:\s*rate|\s*%)?\b/i;
const HSN_HEADER_RE = /\b(hsn|sac)(?:[\s_-]?code)?\b/i;

const PDF_BOILERPLATE_LINE_RE =
  /^(?:(?:rfq\s*(?:no|number|ref|date)|ref(?:erence)?\s*(?:no|number)?|quote\s*ref|enquiry\s*(?:no|date)|inquiry\s*(?:no|date)|po\s*(?:no|number|date)|date|dated|gstin|gst\s*no|pan\s*no|cin|tan|vat\s*(?:id|no)|tax\s*id|phone|tel(?:ephone)?|mob(?:ile)?|contact(?:\s*person)?|email|e-mail|web(?:site)?|subject|attn|kind\s*attn|to|from|ship\s*to|bill\s*to|consignee|buyer(?:\s*name)?|customer(?:\s*name)?|vendor(?:\s*name)?|delivery\s*address|shipping\s*address|billing\s*address|payment\s*terms|delivery\s*terms|delivery\s*schedule|warranty\s*terms|validity|freight\s*terms|packing\s*(?:&|and)\s*forwarding|bank\s*(?:name|details|account)|account\s*(?:no|number|name)|a\/c\s*no|ifsc(?:\s*code)?|swift(?:\s*code)?|branch(?:\s*name)?)\s*[:#-]|page\s+\d+\s*(?:of\s+\d+)?$|dear\s+(?:sir|madam|team)\b|thank(?:s|\s+you)\b|(?:warm|best|kind)\s+regards\b|yours\s+(?:sincerely|faithfully|truly)\b|authorized\s+signatory\b|for\s+[A-Z][A-Za-z0-9&.\s]{2,50}\b(?:pvt\.?\s*ltd\.?|private\s+limited|limited|ltd\.?|llp|inc\.?)\s*$|e\.?\s*&\s*o\.?\s*e\.?$|subject\s+to\s+[\w\s]+\s+jurisdiction\b|terms\s*(?:&|and)\s*conditions\b|(?:sub[\s-]?total|grand\s+total|net\s+total|total\s+(?:amount|value|payable))\b)/i;

/**
 * Universal non-demand row filter for uploaded RFQ spreadsheets, CSVs, PDFs, and DOCX files.
 * Rejects commercial header/footer metadata (Bill To, Ship To, Bank Details, Payment/Delivery Terms,
 * Tax/GSTIN, Signatory, Street Addresses) ONLY when no real SKU code or order quantity is present.
 */
export function isNonDemandRfqRow(rawText: string, hasExplicitCode: boolean, hasExplicitQty: boolean): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return true;
  if (hasExplicitCode || hasExplicitQty) return false;
  if (isAddressLikeLine(trimmed)) return true;
  if (PDF_BOILERPLATE_LINE_RE.test(trimmed)) {
    // Bank/tax/legal/terms metadata rows are ALWAYS non-demand headers/footers
    if (
      /^(?:bank\s*(?:name|details|account)|account\s*(?:no|number|name)|a\/c\s*no|ifsc|swift|gstin|pan\s*no|cin|tan|payment\s*terms|delivery\s*(?:terms|schedule)|warranty\s*terms|validity|authorized\s+signatory)\b/i.test(
        trimmed,
      )
    ) {
      return true;
    }
    if (extractSkuRefs(trimmed).length > 0 || extractQuantity(trimmed) !== null) return false;
    return true;
  }
  return false;
}

const SECTION_HEADING_PREFIX_RE =
  /^(?:section|phase|floor|level|building|block|tower|wing|zone|package|category|group|part|area|location|annexure|schedule)\b/i;

function isDocumentBoilerplateLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return true;
  if (!PDF_BOILERPLATE_LINE_RE.test(trimmed)) return false;
  // Never drop a line if it carries a real SKU code or an explicit item quantity
  if (extractSkuRefs(trimmed).length > 0) return false;
  if (extractQuantity(trimmed) !== null) return false;
  return true;
}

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
    format: AttachmentFormat,
    buffer: Buffer,
  ): Promise<{ manifest: RfqSourceManifest; lines: ParsedRfqLine[] }> {
    const fileHash = createHash('sha256').update(buffer).digest('hex');
    const lines: ParsedRfqLine[] = [];
    const unreadableRegions: RfqSourceManifest['unreadableRegions'] = [];
    const excludedRegions: NonNullable<RfqSourceManifest['excludedRegions']> = [];
    const missingFormulaCells: string[] = [];
    let hiddenRowsCount = 0;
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

    if (format === 'jpg' || format === 'jpeg' || format === 'png') {
      totalRegions = 1;
      unreadableRegions.push({
        key: 'image:p1',
        page: 1,
        reason: `Uploaded ${format.toUpperCase()} image requires OCR extraction and human digit verification.`,
      });
    } else if (format === 'csv' || format === 'xlsx') {
      const inv = await inventorySpreadsheet(format, buffer, { maxRows: 50_000 });
      warnings = [...inv.warnings];
      totalRegions = inv.regions.length;
      for (const region of inv.regions) {
        if (region.sheetName) sheets.add(region.sheetName);
        if (region.kind === 'unreadable') {
          unreadableRegions.push({ key: region.key, page: null, reason: region.reason ?? 'Unreadable sheet region' });
          continue;
        }
        if (region.kind === 'hidden_sheet' || region.kind === 'footer' || region.outcome === 'excluded') {
          excludedRegions.push({
            key: region.key,
            kind: region.kind,
            reason: region.reason ?? 'Excluded non-line region (footer/hidden sheet)',
            rowCount: region.rows.length,
          });
          continue;
        }
        if (region.kind !== 'table' || region.rows.length === 0) continue;
        readableRegions += 1;
        const regMissingFormulas = Array.isArray(region.meta?.missingFormulaCells)
          ? (region.meta.missingFormulaCells as string[])
          : [];
        if (regMissingFormulas.length > 0) {
          missingFormulaCells.push(...regMissingFormulas);
          warnings.push(
            `Sheet "${region.sheetName ?? region.key}" contains ${regMissingFormulas.length} formula cell(s) without cached values (${regMissingFormulas.slice(0, 5).join(', ')}); verify quantities/amounts before quoting.`,
          );
        }
        for (const col of region.columns) {
          if (col.display.trim()) rawPassages.push(col.display.trim());
        }
        for (const row of region.rows.slice(0, 60)) {
          if (row.hidden) continue;
          const rowLine = row.cells.map((c) => c.display.trim()).filter(Boolean).join(' | ');
          if (rowLine) rawPassages.push(rowLine);
        }
        const tableStats = this.extractTableLines(region, pushLine);
        hiddenRowsCount += tableStats.hiddenRowsSkipped;
        if (tableStats.subtotalRowsSkipped > 0) {
          excludedRegions.push({
            key: `${region.key}:subtotals`,
            kind: 'subtotal_rows',
            reason: 'Subtotal / total summary rows excluded from demand lines',
            rowCount: tableStats.subtotalRowsSkipped,
          });
        }
      }
      if (hiddenRowsCount > 0) {
        warnings.push(`${hiddenRowsCount} hidden spreadsheet row(s) were skipped from active demand and recorded in the manifest.`);
      }
    } else {
      const inv = await inventoryDocument(format, buffer, { maxPages: 400 });
      warnings = [...inv.warnings];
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
            // Skip pure boilerplate headings, document metadata lines, and repeated street/postal address headers
            if (p.kind === 'heading' && rawLines.length === 1) return;
            if (isAddressLikeLine(rawLine) || isDocumentBoilerplateLine(rawLine)) return;
            const sharedCoordinated = this.detectCoordinatedSharedQty(rawLine);
            if (sharedCoordinated) {
              sharedCoordinated.parts.forEach((part, subIdx) => {
                pushLine({
                  lineKey: `p${p.page ?? 0}:o${p.ordinal}:l${idx + 1}:${subIdx + 1}`,
                  sheetName: null,
                  pageNumber: p.page,
                  rowOrdinal: p.ordinal * 100 + idx + 1,
                  rawText: rawLine,
                  extractedCode: null,
                  extractedDescription: part,
                  quantity: null,
                  unit: null,
                  requestedTier: null,
                  sharedHeading,
                  conditions: {
                    sharedRowQuantity: sharedCoordinated.sharedQty,
                    needsAllocation: true,
                    needsHumanReview: true,
                  },
                });
              });
              return;
            }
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

    // If scanned PDF/DOCX or JPG/PNG image has unreadable regions, route through configured OCR adapter explicitly
    const isImageFormat = format === 'jpg' || format === 'jpeg' || format === 'png';
    if (unreadableRegions.length > 0 && (format === 'pdf' || format === 'docx' || isImageFormat)) {
      if (this.ocr && (this.ocr.provider === 'textract' || (isImageFormat && this.ocr.provider === 'mock' && process.env.NODE_ENV === 'test'))) {
        try {
          const ocrRes = await this.ocr.detectText(buffer);
          if (ocrRes.lines.length > 0) {
            ocrStatus = this.ocr.provider === 'textract' ? 'completed' : 'mock_test';
            if (isImageFormat) readableRegions = 1;
            let ambiguousDigitLines = 0;
            ocrRes.lines.forEach((ocrLine, idx) => {
              const cleaned = ocrLine.text.trim();
              if (cleaned.length < 3) return;
              rawPassages.push(cleaned);
              const skus = extractSkuRefs(cleaned);
              const qty = extractQuantity(cleaned);
              const lowConfidence = ocrLine.confidence > 0 && ocrLine.confidence < 85;
              const looksHandwrittenAmbiguous =
                isImageFormat && ocrLine.confidence > 0 && ocrLine.confidence < 92 && /\d/.test(cleaned);
              const ocrAmbiguous = lowConfidence || looksHandwrittenAmbiguous;
              if (ocrAmbiguous) ambiguousDigitLines += 1;
              pushLine({
                lineKey: `ocr:p${ocrLine.page ?? unreadableRegions[0]?.page ?? 1}:l${idx + 1}`,
                sheetName: null,
                pageNumber: ocrLine.page ?? unreadableRegions[0]?.page ?? 1,
                rowOrdinal: idx + 1,
                rawText: cleaned,
                extractedCode: skus[0] ?? null,
                extractedDescription: cleaned,
                // Never guess a critical handwritten quantity when OCR confidence is ambiguous or missing!
                quantity: ocrAmbiguous || ocrLine.confidence <= 0 ? null : qty,
                unit: null,
                requestedTier: null,
                sharedHeading: isImageFormat ? 'OCR Image Extracted' : 'OCR Extracted',
                conditions: {
                  ocrConfidence: ocrLine.confidence,
                  ...(ocrLine.geometry ? { ocrGeometry: ocrLine.geometry } : {}),
                  ...(ocrAmbiguous || ocrLine.confidence <= 0
                    ? { ocrAmbiguous: true, needsHumanReview: true, rawOcrQuantityCandidate: qty }
                    : {}),
                },
              });
            });
            if (isImageFormat && ambiguousDigitLines === 0 && ocrStatus === 'completed') {
              unreadableRegions.length = 0;
            } else if (ambiguousDigitLines > 0) {
              warnings.push(
                `${ambiguousDigitLines} OCR line(s) had low confidence or ambiguous handwritten digits and require human review before quoting.`,
              );
            }
          } else {
            ocrStatus = 'failed';
            warnings.push('OCR returned no readable lines for scanned/image region(s).');
          }
        } catch (err) {
          ocrStatus = 'failed';
          warnings.push(`OCR failed: ${err instanceof Error ? err.message : 'unavailable'}`);
        }
      } else {
        ocrStatus = process.env.NODE_ENV === 'test' && this.ocr?.provider === 'mock' ? 'mock_test' : 'unavailable';
        warnings.push(
          `${unreadableRegions.length} scanned/image region(s) require configured OCR (AWS Textract) or manual verification.`,
        );
      }
    }

    const documentIntelligence = extractRfqDocumentIntelligence({
      fileName,
      format: (isImageFormat ? 'pdf' : format) as SourceFormat,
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
        ...(excludedRegions.length > 0 ? { excludedRegions } : {}),
        ...(hiddenRowsCount > 0 ? { hiddenRowsCount } : {}),
        ...(missingFormulaCells.length > 0 ? { missingFormulaCells: missingFormulaCells.slice(0, 50) } : {}),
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
  ): { hiddenRowsSkipped: number; subtotalRowsSkipped: number; addressRowsSkipped: number } {
    const cols = region.columns;
    const findCol = (re: RegExp) => cols.find((c) => re.test(c.headerPath.join(' ')) || re.test(c.display))?.ordinal ?? null;

    const codeCol = findCol(CODE_HEADER_RE);
    const descCol =
      findCol(/\b(description|desc|particulars|specification|spec|product[\s_-]?name|item[\s_-]?name|material[\s_-]?description)\b/i) ??
      findCol(DESC_HEADER_RE);
    const qtyCol = findCol(QTY_HEADER_RE);
    const unitCol = findCol(UNIT_HEADER_RE);
    const tierCol = findCol(TIER_HEADER_RE);
    const notesCol = findCol(NOTES_HEADER_RE);
    const discCol = findCol(DISCOUNT_HEADER_RE);
    const taxCol = findCol(TAX_HEADER_RE);
    const hsnCol = findCol(HSN_HEADER_RE);

    let currentSharedHeading: string | null = null;
    let hiddenRowsSkipped = 0;
    let subtotalRowsSkipped = 0;
    let addressRowsSkipped = 0;
    const SUBTOTAL_ROW_RE = /^(?:sub[\s-]?total|grand\s+total|total\s+(?:amount|qty|quantity|value|price|net)?|net\s+total|tax\s+total|gst\s+total)\b/i;

    for (const row of region.rows) {
      if (row.hidden) {
        hiddenRowsSkipped += 1;
        continue;
      }
      const nonEmpty = row.cells.filter((c) => c.display.trim().length > 0);
      if (nonEmpty.length === 0) continue;

      // Never treat subtotal / grand total summary rows inside a table as buyer demand lines!
      if (nonEmpty.some((c) => SUBTOTAL_ROW_RE.test(c.display.trim())) && !row.cells.find((c) => c.c === codeCol && c.display.trim())) {
        subtotalRowsSkipped += 1;
        continue;
      }

      // Single-cell section heading row inside a multi-column BOQ/RFQ table (e.g. "SECTION A: ELECTRICAL")
      // Works even when a SKU/Code column exists, provided the cell is NOT a SKU code and has NO order quantity!
      const onlyCellText = nonEmpty.length === 1 ? nonEmpty[0].display.trim() : '';
      const looksLikeSectionBanner =
        Boolean(onlyCellText) &&
        onlyCellText.length <= 100 &&
        !/\d{3,}/.test(onlyCellText) &&
        extractSkuRefs(onlyCellText).length === 0 &&
        extractQuantity(onlyCellText) === null &&
        (!codeCol ||
          SECTION_HEADING_PREFIX_RE.test(onlyCellText) ||
          (onlyCellText === onlyCellText.toUpperCase() && /[A-Z]{3,}/.test(onlyCellText) && !/\d/.test(onlyCellText)));
      if (cols.length > 1 && nonEmpty.length === 1 && looksLikeSectionBanner) {
        currentSharedHeading = onlyCellText;
        continue;
      }

      const cellAt = (ord: number | null) => (ord ? row.cells.find((c) => c.c === ord)?.display.trim() ?? '' : '');
      const hasMissingFormula = row.cells.some((c) => c.formula && c.display.trim() === '');
      const rawCode = cellAt(codeCol);
      const rawDesc = cellAt(descCol);
      const rawQty = cellAt(qtyCol);
      const rawUnit = cellAt(unitCol);
      const rawTier = cellAt(tierCol);
      const rawNotes = cellAt(notesCol);
      const rawDisc = cellAt(discCol);
      const rawTax = cellAt(taxCol);
      const rawHsn = cellAt(hsnCol);
      const parsedRowDiscountPct = (() => {
        if (!rawDisc) return null;
        const m = /(\d+(?:\.\d+)?)\s*%?/.exec(rawDisc);
        if (!m?.[1]) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
      })();
      const parsedRowTaxPct = (() => {
        if (!rawTax) return null;
        const m = /(\d+(?:\.\d+)?)\s*%?/.exec(rawTax);
        if (!m?.[1]) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
      })();
      const parsedRowHsn = rawHsn && /[A-Za-z0-9]{4,12}/.test(rawHsn) ? rawHsn.trim().toUpperCase() : null;

      const rawText = nonEmpty.map((c) => c.display.trim()).join(' | ');
      // Skip non-demand commercial metadata rows (addresses, Bill/Ship To, bank details, payment/delivery terms, signatories)
      // when no real SKU code or quantity is present!
      if (isNonDemandRfqRow(rawText, Boolean(rawCode), Boolean(rawQty))) {
        addressRowsSkipped += 1;
        continue;
      }
      const fallbackDesc = rawDesc || rawCode || rawText;
      if (!fallbackDesc) continue;

      // Multi-demand row split:
      // 1) If no explicit code column and commercial parser detects >= 2 SKUs in a single cell
      //    (e.g. "AX-01 and BX-02 each 10 quantities", "AX-01 + BX-02"), preserve EVERY SKU and its scoped quantity!
      const parsedCell = !rawCode ? parseCommercialMessage(fallbackDesc) : null;
      const parsedRowQty = rawQty ? parseQuantity(rawQty) : null;
      const rowQtyNumeric =
        parsedRowQty && (parsedRowQty.state === 'value' || parsedRowQty.state === 'zero')
          ? parsedRowQty.numeric
          : null;
      const hasUnparsedRawQty = Boolean(rawQty && rawQty !== '-' && rawQty !== '—' && rowQtyNumeric === null);

      if (parsedCell && parsedCell.lines.length >= 2) {
        const hasAnyPerItemQty = parsedCell.lines.some((l) => l.quantity !== null);
        parsedCell.lines.forEach((scopedLine, subIdx) => {
          // NEVER blindly duplicate a single row-level Qty (e.g. 20 beside "AX-01 + BX-02") onto every split line!
          const isAmbiguousSharedRowQty = !hasAnyPerItemQty && rowQtyNumeric !== null;
          const conditions: Record<string, unknown> = {};
          if (rawNotes) conditions.notes = rawNotes;
          if (hasMissingFormula) {
            conditions.staleOrMissingFormula = true;
            conditions.needsHumanReview = true;
          }
          if (isAmbiguousSharedRowQty) {
            conditions.sharedRowQuantity = rowQtyNumeric;
            conditions.needsAllocation = true;
            conditions.needsHumanReview = true;
          }
          if (hasUnparsedRawQty && !scopedLine.quantity) {
            conditions.unparsedQuantityRaw = rawQty;
            conditions.needsHumanReview = true;
          }
          pushLine({
            lineKey: `${region.sheetName ?? region.key}:r${row.sourceRow}:${subIdx + 1}`,
            sheetName: region.sheetName,
            pageNumber: null,
            rowOrdinal: row.sourceRow,
            rawText,
            extractedCode: scopedLine.sku,
            extractedDescription: scopedLine.rawSegment || scopedLine.sku,
            quantity: scopedLine.quantity,
            unit: scopedLine.unit || rawUnit || parsedRowQty?.unit || null,
            requestedTier: rawTier || null,
            sharedHeading: currentSharedHeading,
            conditions,
          });
        });
        continue;
      }

      // 1b) Coordinated shared-quantity detection ("12 hand dryers and sensor faucets" or "hand dryers and sensor faucets" + Qty column)
      const sharedCoordinatedCell = !rawCode ? this.detectCoordinatedSharedQty(fallbackDesc, rowQtyNumeric) : null;
      if (sharedCoordinatedCell) {
        sharedCoordinatedCell.parts.forEach((part, subIdx) => {
          const conditions: Record<string, unknown> = {
            sharedRowQuantity: rowQtyNumeric ?? sharedCoordinatedCell.sharedQty,
            needsAllocation: true,
            needsHumanReview: true,
          };
          if (rawNotes) conditions.notes = rawNotes;
          pushLine({
            lineKey: `${region.sheetName ?? region.key}:r${row.sourceRow}:${subIdx + 1}`,
            sheetName: region.sheetName,
            pageNumber: null,
            rowOrdinal: row.sourceRow,
            rawText,
            extractedCode: null,
            extractedDescription: part,
            quantity: null,
            unit: rawUnit || parsedRowQty?.unit || null,
            requestedTier: rawTier || null,
            sharedHeading: currentSharedHeading,
            conditions,
          });
        });
        continue;
      }

      // 2) Fallback multi-demand row split when a single cell contains " + " or " ; " separating plain-text items
      const demandParts = !rawCode ? this.splitMultiDemandLine(fallbackDesc) : [fallbackDesc];

      demandParts.forEach((part, subIdx) => {
        const partOwnQty = extractQuantity(part);
        // Never duplicate a single shared row-level Qty across multiple split items!
        const isAmbiguousSharedRowQty = demandParts.length > 1 && partOwnQty === null && rowQtyNumeric !== null;
        const qtyStr = isAmbiguousSharedRowQty ? null : (rowQtyNumeric ?? partOwnQty);
        const unitStr = rawUnit || parsedRowQty?.unit || null;
        const inferredSkus = rawCode ? [normalizeIdentifierCode(rawCode)] : extractSkuRefs(part);

        const conditions: Record<string, unknown> = {};
        if (rawNotes) conditions.notes = rawNotes;
        if (parsedRowDiscountPct !== null) conditions.discountPct = parsedRowDiscountPct;
        if (parsedRowTaxPct !== null) conditions.taxRatePct = parsedRowTaxPct;
        if (parsedRowHsn) conditions.hsnSacCode = parsedRowHsn;
        if (hasMissingFormula) {
          conditions.staleOrMissingFormula = true;
          conditions.needsHumanReview = true;
        }
        if (isAmbiguousSharedRowQty) {
          conditions.sharedRowQuantity = rowQtyNumeric;
          conditions.needsAllocation = true;
          conditions.needsHumanReview = true;
        }
        if (hasUnparsedRawQty && !qtyStr) {
          conditions.unparsedQuantityRaw = rawQty;
          conditions.needsHumanReview = true;
        }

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
          conditions,
        });
      });
    }
    return { hiddenRowsSkipped, subtotalRowsSkipped, addressRowsSkipped };
  }

  /**
   * Detects coordinated multi-item demand sharing a single leading or row-column quantity without "each",
   * e.g. "12 hand dryers and sensor faucets" or Description="hand dryers and sensor faucets", Qty=12
   * -> splits into two lines with needsAllocation = true so the quantity is NEVER silently duplicated!
   */
  private detectCoordinatedSharedQty(
    text: string,
    externalRowQty?: string | null,
  ): { sharedQty: string; parts: string[] } | null {
    const trimmed = text.trim();
    if (/\b(?:each|apiece|per\s+item|sabki|har\s+ek)\b/i.test(trimmed)) return null;
    if (/\b(?:supply\s+and\s+install|hot\s+and\s+cold|black\s+and\s+white|lock\s+and\s+key|plug\s+and\s+play|wash\s+and\s+dry)\b/i.test(trimmed)) {
      return null;
    }
    const leadQtyMatch =
      /^(\d+(?:\.\d+)?)\s+(?:(?:pcs|pieces?|units?|nos?\.?|sets?)\s+(?:of\s+)?)?([A-Za-z][A-Za-z0-9\s-]{2,60}?)\s+\band\b\s+([A-Za-z][A-Za-z0-9\s-]{2,60})$/i.exec(
        trimmed,
      );
    if (leadQtyMatch) {
      const left = leadQtyMatch[2].trim();
      const right = leadQtyMatch[3].trim();
      if (!/^\d/.test(right) && left.length >= 3 && right.length >= 3) {
        return { sharedQty: leadQtyMatch[1], parts: [left, right] };
      }
    }
    if (externalRowQty) {
      const bareCoordMatch =
        /^([A-Za-z][A-Za-z0-9\s-]{2,60}?)\s+\band\b\s+([A-Za-z][A-Za-z0-9\s-]{2,60})$/i.exec(trimmed);
      if (bareCoordMatch) {
        const left = bareCoordMatch[1].trim();
        const right = bareCoordMatch[2].trim();
        if (!/^\d/.test(right) && left.length >= 3 && right.length >= 3) {
          return { sharedQty: externalRowQty, parts: [left, right] };
        }
      }
    }
    return null;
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
