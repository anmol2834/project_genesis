/**
 * Spreadsheet inventory for CSV and XLSX. Produces regions (tables, header
 * bands, titles/notes, footers, repeated headers, hidden sheets) with ordered
 * cells that keep raw text, displayed text, type and A1 address. Formulas are
 * never evaluated (the cached result is kept and flagged), macros and external
 * links are never touched, and legacy .xls is refused with an actionable error.
 */
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { DEFAULT_ZIP_LIMITS, isZip, listZipEntries, readZipEntry, UnsafeArchiveError, type ZipEntry } from './zip.js';
import {
  columnLetter,
  type InventoryRegion,
  type RawCellType,
  type RegionColumn,
  SourceParseError,
  type StagedCell,
  type StagedRow,
} from './types.js';
import { decodeTextBuffer } from './text.js';

export interface SheetMatrix {
  sheetName: string;
  hidden: boolean;
  rows: StagedRow[];
  /** Horizontal merges in header-ish rows: address of master → column span. */
  merges: Array<{ row: number; fromCol: number; toCol: number; text: string }>;
  hiddenColumns: Set<number>;
}

export interface SpreadsheetLimits {
  maxRows: number;
}

const isBlankCell = (cell: StagedCell) => cell.display.trim() === '';
const nonBlank = (row: StagedRow) => row.cells.filter((cell) => !isBlankCell(cell));
const looksNumeric = (text: string) => /^[\s₹$€£(+-]*[\d,.]+\s*%?\)?$/.test(text.trim());

const FOOTER_RE =
  /^(grand\s*total|sub-?\s*total|total\b|notes?\b|remarks?\b|\*|†|e\.?\s*&\s*o\.?\s*e|prices?\s+(are\s+)?subject|terms\b|disclaimer)/i;

const KNOWN_HEADER_TOKEN_RE =
  /\b(sku|code|name|title|item|product|service|price|mrp|rate|cost|amount|currency|curr|unit|uom|qty|quantity|stock|available|balance|warehouse|godown|location|region|city|manager|area|hsn|sac|moq|lead\s*time|warranty|capacity|specs?|specifications?|description|category|brand|family|variant|size|grade|finish|colour|color|basis|duration|sla|discount|valid|terms|notes?|remarks?)\b/i;

const IDENTIFIER_CODE_RE = /^(?:[A-Za-z]{1,6}[-_/]?\d[\w-]*|\d+[-_/][A-Za-z0-9-]+)$/;

/* ----------------------------------------------------------------------------
 * CSV
 * ------------------------------------------------------------------------- */

function decodeText(buffer: Buffer): string {
  return decodeTextBuffer(buffer);
}

function sniffDelimiter(text: string): ',' | ';' | '\t' | '|' {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  let inQuotes = false;
  for (const ch of text.slice(0, 8_192)) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '\n') break;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const [best, hits] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return (hits > 0 ? best : ',') as ',' | ';' | '\t' | '|';
}

export function csvToMatrix(buffer: Buffer, limits: SpreadsheetLimits): SheetMatrix {
  const text = decodeText(buffer);
  const delimiter = sniffDelimiter(text);
  let records: Array<{ record: string[]; info: { lines: number } }>;
  try {
    records = parseCsvSync(text, {
      delimiter,
      bom: true,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: false,
      info: true,
    }) as unknown as Array<{ record: string[]; info: { lines: number } }>;
  } catch (error) {
    throw new SourceParseError('csv_malformed', `The CSV could not be read: ${(error as Error).message}`);
  }
  if (records.length > limits.maxRows + 50) {
    throw new SourceParseError('too_many_rows', `The file has ${records.length} rows; the limit is ${limits.maxRows}.`);
  }
  // CSV "rows" are records: a quoted cell with embedded newlines stays one row,
  // and its address uses the record number like a spreadsheet would.
  const rows: StagedRow[] = records.map(({ record }, index) => {
    const rowNumber = index + 1;
    return {
      sourceRow: rowNumber,
      hidden: false,
      cells: record.map((value, col) => {
        const display = value ?? '';
        const t: RawCellType = display.trim() === '' ? 'blank' : looksNumeric(display) ? 'number' : 'string';
        return { c: col + 1, a: `${columnLetter(col + 1)}${rowNumber}`, raw: display, display, t, h: [] };
      }),
    };
  });
  return { sheetName: 'CSV', hidden: false, rows, merges: [], hiddenColumns: new Set() };
}

/* ----------------------------------------------------------------------------
 * XLSX
 * ------------------------------------------------------------------------- */

function padByFormat(value: number, numFmt: string | undefined): string | null {
  if (!numFmt) return null;
  if (/^0+$/.test(numFmt)) return String(Math.trunc(value)).padStart(numFmt.length, '0');
  return null;
}

function cellDisplay(cell: ExcelJS.Cell): { raw: string; display: string; t: RawCellType; formula: boolean } {
  const value = cell.value as unknown;
  if (value === null || value === undefined || value === '') return { raw: '', display: '', t: 'blank', formula: false };
  if (typeof value === 'number') {
    const padded = padByFormat(value, cell.numFmt);
    return { raw: String(value), display: padded ?? cell.text ?? String(value), t: 'number', formula: false };
  }
  if (typeof value === 'string') return { raw: value, display: value, t: 'string', formula: false };
  if (typeof value === 'boolean') return { raw: String(value), display: value ? 'TRUE' : 'FALSE', t: 'boolean', formula: false };
  if (value instanceof Date) {
    const iso = value.toISOString().slice(0, 10);
    return { raw: value.toISOString(), display: iso, t: 'date', formula: false };
  }
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if ('formula' in v || 'sharedFormula' in v) {
      const result = v.result;
      if (result === undefined || result === null) return { raw: '', display: '', t: 'formula', formula: true };
      if (result instanceof Date) return { raw: result.toISOString(), display: result.toISOString().slice(0, 10), t: 'formula', formula: true };
      if (typeof result === 'object' && result && 'error' in (result as object)) {
        return { raw: String((result as { error: unknown }).error), display: String((result as { error: unknown }).error), t: 'error', formula: true };
      }
      const text = typeof result === 'number' ? (padByFormat(result, cell.numFmt) ?? String(result)) : String(result);
      return { raw: String(result), display: text, t: 'formula', formula: true };
    }
    if ('richText' in v && Array.isArray(v.richText)) {
      const text = (v.richText as Array<{ text?: string }>).map((part) => part.text ?? '').join('');
      return { raw: text, display: text, t: 'string', formula: false };
    }
    if ('text' in v) return { raw: String(v.text ?? ''), display: String(v.text ?? ''), t: 'string', formula: false };
    if ('error' in v) return { raw: String(v.error), display: String(v.error), t: 'error', formula: false };
  }
  return { raw: String(value), display: String(value), t: 'string', formula: false };
}

/* ----------------------------------------------------------------------------
 * Fast selective OOXML (.xlsx) reader
 *
 * Reads ONLY workbook.xml, workbook.xml.rels, sharedStrings.xml, minimal
 * styles.xml (numFmts/cellXfs) and worksheet XML directly from the verified
 * ZIP buffer. Embedded media (xl/media/*), drawings, themes, fonts and fills
 * are never inflated — turning a 9.3 MB image-heavy catalog from ~18 s in
 * ExcelJS DOM mode down to ~150 ms while keeping 100% of values, formulas
 * (cached only), merges, hidden flags, dates and leading-zero formats.
 * ------------------------------------------------------------------------- */

const BUILTIN_DATE_NUMFMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function decodeXmlEntities(text: string): string {
  if (!text.includes('&') && !text.includes('_x')) return text;
  const decoded = text.includes('&')
    ? text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
        if (entity === 'amp') return '&';
        if (entity === 'lt') return '<';
        if (entity === 'gt') return '>';
        if (entity === 'quot') return '"';
        if (entity === 'apos') return "'";
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const cp = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
        }
        if (entity.startsWith('#')) {
          const cp = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
        }
        return match;
      })
    : text;
  if (!decoded.includes('_x')) return decoded;
  return decoded.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  if (!m) return undefined;
  return decodeXmlEntities(m[1] ?? m[2] ?? '');
}

function colLettersToNumber(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n;
}

function parseCellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  return { col: colLettersToNumber(m[1]), row: Number.parseInt(m[2], 10) };
}

function isDateFormatCode(formatCode: string | undefined): boolean {
  if (!formatCode) return false;
  // Strip quoted strings, escaped chars, and bracketed locale/color tokens.
  const cleaned = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '');
  return /[ydhHsS]/.test(cleaned) || /(?:^|[^0#?.,])m+(?:[^0#?.,]|$)/i.test(cleaned);
}

function excelSerialToIsoDate(serial: number, date1904: boolean): { iso: string; full: string } | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  // Excel 1900 system has the famous 1900-02-29 leap-year bug (serial 60).
  const adjusted = date1904 ? serial + 1462 : serial > 60 ? serial - 1 : serial;
  const epochMs = Date.UTC(1899, 11, 31) + Math.round(adjusted * 86_400_000);
  const dt = new Date(epochMs);
  if (Number.isNaN(dt.getTime())) return null;
  const full = dt.toISOString();
  return { iso: full.slice(0, 10), full };
}

function extractTextRuns(xml: string): string {
  // Concatenate all <t ...>...</t> elements inside <si> or <is>.
  let out = '';
  let pos = 0;
  for (;;) {
    const start = xml.indexOf('<t', pos);
    if (start < 0) break;
    const nextChar = xml[start + 2];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\r' && nextChar !== '\n' && nextChar !== '/') {
      pos = start + 2;
      continue;
    }
    const openEnd = xml.indexOf('>', start + 2);
    if (openEnd < 0) break;
    if (xml[openEnd - 1] === '/') {
      pos = openEnd + 1;
      continue;
    }
    const close = xml.indexOf('</t>', openEnd + 1);
    if (close < 0) break;
    out += decodeXmlEntities(xml.slice(openEnd + 1, close));
    pos = close + 4;
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let pos = 0;
  for (;;) {
    const start = xml.indexOf('<si', pos);
    if (start < 0) break;
    const c = xml[start + 3];
    if (c !== '>' && c !== ' ' && c !== '\t' && c !== '\r' && c !== '\n' && c !== '/') {
      pos = start + 3;
      continue;
    }
    const openEnd = xml.indexOf('>', start + 3);
    if (openEnd < 0) break;
    if (xml[openEnd - 1] === '/') {
      strings.push('');
      pos = openEnd + 1;
      continue;
    }
    const close = xml.indexOf('</si>', openEnd + 1);
    if (close < 0) break;
    let body = xml.slice(openEnd + 1, close);
    if (body.includes('<rPh')) body = body.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    strings.push(extractTextRuns(body));
    pos = close + 5;
  }
  return strings;
}

interface StyleNumFmtInfo {
  xfNumFmtCode: Array<string | undefined>;
  xfIsDate: boolean[];
}

function parseStylesNumFmts(xml: string | null): StyleNumFmtInfo {
  const xfNumFmtCode: Array<string | undefined> = [];
  const xfIsDate: boolean[] = [];
  if (!xml) return { xfNumFmtCode, xfIsDate };

  const customFmts = new Map<number, string>();
  const numFmtsStart = xml.indexOf('<numFmts');
  if (numFmtsStart >= 0) {
    const numFmtsEnd = xml.indexOf('</numFmts>', numFmtsStart);
    if (numFmtsEnd > numFmtsStart) {
      const block = xml.slice(numFmtsStart, numFmtsEnd);
      const re = /<numFmt\s+([^>]*?)\/?>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(block)) !== null) {
        const idStr = xmlAttr(m[1], 'numFmtId');
        const code = xmlAttr(m[1], 'formatCode');
        if (idStr && code !== undefined) customFmts.set(Number.parseInt(idStr, 10), code);
      }
    }
  }

  const cellXfsStart = xml.indexOf('<cellXfs');
  if (cellXfsStart >= 0) {
    const cellXfsEnd = xml.indexOf('</cellXfs>', cellXfsStart);
    if (cellXfsEnd > cellXfsStart) {
      const block = xml.slice(cellXfsStart, cellXfsEnd);
      const re = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(block)) !== null) {
        const idStr = xmlAttr(m[1], 'numFmtId');
        const id = idStr ? Number.parseInt(idStr, 10) : 0;
        const code = customFmts.get(id);
        xfNumFmtCode.push(code);
        xfIsDate.push(BUILTIN_DATE_NUMFMT_IDS.has(id) || isDateFormatCode(code));
      }
    }
  }
  return { xfNumFmtCode, xfIsDate };
}

function normalizeZipPath(target: string): string {
  const cleaned = target.replace(/\\/g, '/');
  if (cleaned.startsWith('/')) return cleaned.slice(1);
  if (cleaned.startsWith('xl/')) return cleaned;
  // Resolve ../ relative to xl/
  const parts = `xl/${cleaned}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function findEntry(entryMap: Map<string, ZipEntry>, lowerMap: Map<string, ZipEntry>, path: string): ZipEntry | undefined {
  return entryMap.get(path) ?? lowerMap.get(path.toLowerCase());
}

function parseWorksheetXml(
  xml: string,
  sheetName: string,
  hidden: boolean,
  sharedStrings: string[],
  styles: StyleNumFmtInfo,
  date1904: boolean,
  limits: SpreadsheetLimits,
  rowCounter: { total: number },
): SheetMatrix | null {
  const hiddenColumns = new Set<number>();
  const colsStart = xml.indexOf('<cols>');
  if (colsStart >= 0) {
    const colsEnd = xml.indexOf('</cols>', colsStart);
    if (colsEnd > colsStart) {
      const block = xml.slice(colsStart, colsEnd);
      const re = /<col\s+([^>]*?)\/?>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(block)) !== null) {
        const h = xmlAttr(m[1], 'hidden');
        if (h === '1' || h === 'true') {
          const min = Number.parseInt(xmlAttr(m[1], 'min') ?? '0', 10);
          const max = Number.parseInt(xmlAttr(m[1], 'max') ?? '0', 10);
          if (min > 0 && max >= min && max - min < 16_384) {
            for (let c = min; c <= max; c += 1) hiddenColumns.add(c);
          }
        }
      }
    }
  }

  // Parse merged cell ranges (slave address → master address, plus horizontal merges).
  const slaveToMaster = new Map<string, string>();
  const horizontalMergesByRow = new Map<number, Array<{ fromCol: number; toCol: number; masterAddr: string }>>();
  const mergeStart = xml.indexOf('<mergeCells');
  if (mergeStart >= 0) {
    const mergeEnd = xml.indexOf('</mergeCells>', mergeStart);
    if (mergeEnd > mergeStart) {
      const block = xml.slice(mergeStart, mergeEnd);
      const re = /<mergeCell\s+([^>]*?)\/?>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(block)) !== null) {
        const ref = xmlAttr(m[1], 'ref');
        if (!ref || !ref.includes(':')) continue;
        const [fromStr, toStr] = ref.split(':');
        const from = parseCellRef(fromStr);
        const to = parseCellRef(toStr);
        if (!from || !to) continue;
        const masterAddr = `${columnLetter(from.col)}${from.row}`;
        if (to.col > from.col) {
          const list = horizontalMergesByRow.get(from.row) ?? [];
          list.push({ fromCol: from.col, toCol: to.col, masterAddr });
          horizontalMergesByRow.set(from.row, list);
        }
        // Guard against absurdly huge merges (e.g. A1:XFD1048576).
        if ((to.row - from.row + 1) * (to.col - from.col + 1) <= 10_000) {
          for (let r = from.row; r <= to.row; r += 1) {
            for (let c = from.col; c <= to.col; c += 1) {
              if (r === from.row && c === from.col) continue;
              slaveToMaster.set(`${columnLetter(c)}${r}`, masterAddr);
            }
          }
        }
      }
    }
  }

  const sheetDataStart = xml.indexOf('<sheetData');
  if (sheetDataStart < 0) {
    // Namespaced OOXML (e.g. <x:sheetData>) falls back to ExcelJS.
    if (xml.includes('sheetData')) return null;
    return { sheetName, hidden, rows: [], merges: [], hiddenColumns };
  }
  const sheetDataOpenEnd = xml.indexOf('>', sheetDataStart);
  if (sheetDataOpenEnd < 0 || xml[sheetDataOpenEnd - 1] === '/') {
    return { sheetName, hidden, rows: [], merges: [], hiddenColumns };
  }
  const sheetDataEnd = xml.indexOf('</sheetData>', sheetDataOpenEnd);
  const sheetData = sheetDataEnd > sheetDataOpenEnd ? xml.slice(sheetDataOpenEnd + 1, sheetDataEnd) : xml.slice(sheetDataOpenEnd + 1);

  interface RawParsedRow {
    rowNumber: number;
    hidden: boolean;
    cellsByCol: Map<number, StagedCell>;
    maxCol: number;
  }

  const parsedRows: RawParsedRow[] = [];
  const masterDisplay = new Map<string, string>();
  let actualColumnCount = 0;
  let lastRowNum = 0;
  let pos = 0;

  while (pos < sheetData.length) {
    const rowStart = sheetData.indexOf('<row', pos);
    if (rowStart < 0) break;
    const rc = sheetData[rowStart + 4];
    if (rc !== '>' && rc !== ' ' && rc !== '\t' && rc !== '\r' && rc !== '\n' && rc !== '/') {
      pos = rowStart + 4;
      continue;
    }
    const rowOpenEnd = sheetData.indexOf('>', rowStart + 4);
    if (rowOpenEnd < 0) break;
    const selfClosingRow = sheetData[rowOpenEnd - 1] === '/';
    const rowAttrs = sheetData.slice(rowStart + 4, selfClosingRow ? rowOpenEnd - 1 : rowOpenEnd);
    const rAttr = xmlAttr(rowAttrs, 'r');
    const rowNumber = rAttr ? Number.parseInt(rAttr, 10) : lastRowNum + 1;
    lastRowNum = rowNumber;
    const rowHiddenAttr = xmlAttr(rowAttrs, 'hidden');
    const rowHidden = rowHiddenAttr === '1' || rowHiddenAttr === 'true';

    if (selfClosingRow) {
      pos = rowOpenEnd + 1;
      continue;
    }
    const rowClose = sheetData.indexOf('</row>', rowOpenEnd + 1);
    if (rowClose < 0) break;
    const rowBody = sheetData.slice(rowOpenEnd + 1, rowClose);
    pos = rowClose + 6;

    const cellsByCol = new Map<number, StagedCell>();
    let maxCol = 0;
    let hasValue = false;
    let lastCol = 0;
    let cPos = 0;

    while (cPos < rowBody.length) {
      const cStart = rowBody.indexOf('<c', cPos);
      if (cStart < 0) break;
      const cc = rowBody[cStart + 2];
      if (cc !== '>' && cc !== ' ' && cc !== '\t' && cc !== '\r' && cc !== '\n' && cc !== '/') {
        cPos = cStart + 2;
        continue;
      }
      const cOpenEnd = rowBody.indexOf('>', cStart + 2);
      if (cOpenEnd < 0) break;
      const selfClosingCell = rowBody[cOpenEnd - 1] === '/';
      const cAttrs = rowBody.slice(cStart + 2, selfClosingCell ? cOpenEnd - 1 : cOpenEnd);
      const refAttr = xmlAttr(cAttrs, 'r');
      let col = lastCol + 1;
      if (refAttr) {
        const parsed = parseCellRef(refAttr);
        if (parsed) col = parsed.col;
      }
      lastCol = col;

      let cellBody = '';
      if (selfClosingCell) {
        cPos = cOpenEnd + 1;
      } else {
        const cClose = rowBody.indexOf('</c>', cOpenEnd + 1);
        if (cClose < 0) break;
        cellBody = rowBody.slice(cOpenEnd + 1, cClose);
        cPos = cClose + 4;
      }

      const cellType = xmlAttr(cAttrs, 't');
      const styleIdxStr = xmlAttr(cAttrs, 's');
      const styleIdx = styleIdxStr ? Number.parseInt(styleIdxStr, 10) : -1;
      const hasFormula = /<f[\s/>]/.test(cellBody);

      let raw = '';
      let display = '';
      let t: RawCellType = 'blank';

      if (cellType === 'inlineStr') {
        const isStart = cellBody.indexOf('<is');
        if (isStart >= 0) {
          const text = extractTextRuns(cellBody.slice(isStart));
          if (text !== '') {
            raw = text;
            display = text;
            t = hasFormula ? 'formula' : 'string';
          }
        }
      } else {
        const vStart = cellBody.indexOf('<v');
        let vText: string | null = null;
        if (vStart >= 0) {
          const vOpenEnd = cellBody.indexOf('>', vStart + 2);
          if (vOpenEnd >= 0 && cellBody[vOpenEnd - 1] !== '/') {
            const vClose = cellBody.indexOf('</v>', vOpenEnd + 1);
            if (vClose >= 0) vText = decodeXmlEntities(cellBody.slice(vOpenEnd + 1, vClose));
          }
        }

        if (vText === null || vText === '') {
          if (hasFormula) {
            t = 'formula';
          }
        } else if (cellType === 's') {
          const idx = Number.parseInt(vText, 10);
          const str = sharedStrings[idx] ?? '';
          if (str !== '' || hasFormula) {
            raw = str;
            display = str;
            t = hasFormula ? 'formula' : str === '' ? 'blank' : 'string';
          }
        } else if (cellType === 'str') {
          raw = vText;
          display = vText;
          t = hasFormula ? 'formula' : 'string';
        } else if (cellType === 'b') {
          const bool = vText === '1' || vText.toLowerCase() === 'true';
          raw = String(bool);
          display = bool ? 'TRUE' : 'FALSE';
          t = hasFormula ? 'formula' : 'boolean';
        } else if (cellType === 'e') {
          raw = vText;
          display = vText;
          t = 'error';
        } else if (cellType === 'd') {
          raw = vText;
          display = vText.slice(0, 10);
          t = hasFormula ? 'formula' : 'date';
        } else {
          // Numeric (or Excel serial date).
          const num = Number(vText);
          if (Number.isFinite(num)) {
            if (styleIdx >= 0 && styles.xfIsDate[styleIdx]) {
              const dt = excelSerialToIsoDate(num, date1904);
              if (dt) {
                raw = dt.full;
                display = dt.iso;
                t = hasFormula ? 'formula' : 'date';
              } else {
                raw = String(num);
                display = String(num);
                t = hasFormula ? 'formula' : 'number';
              }
            } else {
              const padded = styleIdx >= 0 ? padByFormat(num, styles.xfNumFmtCode[styleIdx]) : null;
              raw = String(num);
              display = padded ?? String(num);
              t = hasFormula ? 'formula' : 'number';
            }
          } else {
            raw = vText;
            display = vText;
            t = hasFormula ? 'formula' : 'string';
          }
        }
      }

      const address = `${columnLetter(col)}${rowNumber}`;
      const mergedFrom = slaveToMaster.get(address);
      if (t !== 'blank' || hasFormula || mergedFrom) {
        const staged: StagedCell = { c: col, a: address, raw, display, t, h: [] };
        if (hasFormula) staged.formula = true;
        if (mergedFrom) staged.mergedFrom = mergedFrom;
        cellsByCol.set(col, staged);
        if (col > maxCol) maxCol = col;
        if (t !== 'blank' || hasFormula) {
          hasValue = true;
          if (display !== '') masterDisplay.set(address, display);
        }
      }
    }

    if (!hasValue) continue;
    rowCounter.total += 1;
    if (rowCounter.total > limits.maxRows + 50) {
      throw new SourceParseError('too_many_rows', `The workbook has more than ${limits.maxRows} rows.`);
    }
    if (maxCol > actualColumnCount) actualColumnCount = maxCol;
    parsedRows.push({ rowNumber, hidden: rowHidden, cellsByCol, maxCol });
  }

  const rows: StagedRow[] = [];
  const merges: SheetMatrix['merges'] = [];
  for (const pr of parsedRows) {
    const width = Math.max(pr.maxCol, actualColumnCount);
    const cells: StagedCell[] = [];
    for (let c = 1; c <= width; c += 1) {
      const existing = pr.cellsByCol.get(c);
      if (existing) {
        cells.push(existing);
      } else {
        const address = `${columnLetter(c)}${pr.rowNumber}`;
        const mergedFrom = slaveToMaster.get(address);
        const blank: StagedCell = { c, a: address, raw: '', display: '', t: 'blank', h: [] };
        if (mergedFrom) blank.mergedFrom = mergedFrom;
        cells.push(blank);
      }
    }
    const rowMerges = horizontalMergesByRow.get(pr.rowNumber);
    if (rowMerges) {
      for (const m of rowMerges) {
        merges.push({
          row: pr.rowNumber,
          fromCol: m.fromCol,
          toCol: m.toCol,
          text: masterDisplay.get(m.masterAddr) ?? '',
        });
      }
    }
    rows.push({ sourceRow: pr.rowNumber, hidden: pr.hidden, cells });
  }

  return { sheetName, hidden, rows, merges, hiddenColumns };
}

function readXlsxFast(buffer: Buffer, entries: ZipEntry[], limits: SpreadsheetLimits): SheetMatrix[] | null {
  const entryMap = new Map<string, ZipEntry>();
  const lowerMap = new Map<string, ZipEntry>();
  for (const e of entries) {
    entryMap.set(e.name, e);
    lowerMap.set(e.name.toLowerCase(), e);
  }
  const workbookEntry = findEntry(entryMap, lowerMap, 'xl/workbook.xml');
  const relsEntry = findEntry(entryMap, lowerMap, 'xl/_rels/workbook.xml.rels');
  if (!workbookEntry || !relsEntry) return null;

  const workbookXml = readZipEntry(buffer, workbookEntry).toString('utf8');
  const relsXml = readZipEntry(buffer, relsEntry).toString('utf8');

  const date1904Match = /<workbookPr\b[^>]*\bdate1904\s*=\s*(?:"(1|true)"|'(1|true)')/i.test(workbookXml);

  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\s+([^>]*?)\/?>/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRe.exec(relsXml)) !== null) {
    const id = xmlAttr(rm[1], 'Id');
    const target = xmlAttr(rm[1], 'Target');
    if (id && target) relTargets.set(id, normalizeZipPath(target));
  }

  const sheetSpecs: Array<{ name: string; hidden: boolean; path: string }> = [];
  const sheetRe = /<sheet\s+([^>]*?)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRe.exec(workbookXml)) !== null) {
    const name = xmlAttr(sm[1], 'name');
    const rId = xmlAttr(sm[1], 'r:id') ?? xmlAttr(sm[1], 'id');
    const state = xmlAttr(sm[1], 'state');
    if (!name || !rId) return null;
    const target = relTargets.get(rId);
    if (!target) return null;
    sheetSpecs.push({
      name,
      hidden: state === 'hidden' || state === 'veryHidden',
      path: target,
    });
  }
  if (!sheetSpecs.length) return null;

  const ssEntry = findEntry(entryMap, lowerMap, 'xl/sharedStrings.xml');
  const sharedStrings = ssEntry ? parseSharedStrings(readZipEntry(buffer, ssEntry).toString('utf8')) : [];
  const stylesEntry = findEntry(entryMap, lowerMap, 'xl/styles.xml');
  const styles = parseStylesNumFmts(stylesEntry ? readZipEntry(buffer, stylesEntry).toString('utf8') : null);

  const sheets: SheetMatrix[] = [];
  const rowCounter = { total: 0 };
  for (const spec of sheetSpecs) {
    const sheetEntry = findEntry(entryMap, lowerMap, spec.path);
    if (!sheetEntry) return null;
    const sheetXml = readZipEntry(buffer, sheetEntry).toString('utf8');
    const parsed = parseWorksheetXml(sheetXml, spec.name, spec.hidden, sharedStrings, styles, date1904Match, limits, rowCounter);
    if (!parsed) return null;
    sheets.push(parsed);
  }
  return sheets;
}

export async function xlsxToMatrices(buffer: Buffer, limits: SpreadsheetLimits): Promise<{ sheets: SheetMatrix[]; warnings: string[] }> {
  if (!isZip(buffer)) {
    throw new SourceParseError('signature_mismatch', 'This file is not a valid .xlsx workbook.');
  }
  const warnings: string[] = [];
  let entries: ZipEntry[];
  try {
    entries = listZipEntries(buffer, DEFAULT_ZIP_LIMITS);
    if (entries.some((e) => e.name.toLowerCase().includes('vbaproject.bin'))) {
      warnings.push('The workbook contains macros. They were not run or imported.');
    }
    if (entries.some((e) => e.name.startsWith('xl/externalLinks/'))) {
      warnings.push('The workbook links to other files. Linked values were not fetched; cached values were kept.');
    }
  } catch (error) {
    if (error instanceof UnsafeArchiveError) throw new SourceParseError('unsafe_archive', error.message);
    throw error;
  }
  try {
    const fastSheets = readXlsxFast(buffer, entries, limits);
    if (fastSheets) return { sheets: fastSheets, warnings };
  } catch (error) {
    if (error instanceof SourceParseError) throw error;
    if (error instanceof UnsafeArchiveError) throw new SourceParseError('unsafe_archive', error.message);
    // Fall back to ExcelJS for non-standard OOXML encodings.
  }
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch (error) {
    throw new SourceParseError('xlsx_unreadable', `The workbook could not be read: ${(error as Error).message}`);
  }
  const sheets: SheetMatrix[] = [];
  let totalRows = 0;
  workbook.eachSheet((worksheet) => {
    const hiddenColumns = new Set<number>();
    for (let c = 1; c <= worksheet.columnCount; c += 1) {
      if (worksheet.getColumn(c).hidden) hiddenColumns.add(c);
    }
    const rows: StagedRow[] = [];
    const merges: SheetMatrix['merges'] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      totalRows += 1;
      if (totalRows > limits.maxRows + 50) {
        throw new SourceParseError('too_many_rows', `The workbook has more than ${limits.maxRows} rows.`);
      }
      const cells: StagedCell[] = [];
      const width = Math.max(row.cellCount, worksheet.actualColumnCount);
      for (let c = 1; c <= width; c += 1) {
        const cell = row.getCell(c);
        const { raw, display, t, formula } = cellDisplay(cell);
        const staged: StagedCell = { c, a: cell.address, raw, display, t, h: [] };
        if (formula) staged.formula = true;
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) {
          staged.mergedFrom = cell.master.address;
        }
        cells.push(staged);
      }
      // Horizontal merges whose master sits in this row (header bands).
      const seen = new Set<string>();
      for (const staged of cells) {
        if (!staged.mergedFrom || seen.has(staged.mergedFrom)) continue;
        const master = worksheet.getCell(staged.mergedFrom);
        if (Number(master.row) !== rowNumber) continue;
        seen.add(staged.mergedFrom);
        const span = cells.filter((x) => x.mergedFrom === staged.mergedFrom).map((x) => x.c);
        merges.push({
          row: rowNumber,
          fromCol: Number(master.col),
          toCol: Math.max(...span),
          text: cellDisplay(master).display,
        });
      }
      rows.push({ sourceRow: rowNumber, hidden: Boolean(row.hidden), cells });
    });
    sheets.push({
      sheetName: worksheet.name,
      hidden: worksheet.state === 'hidden' || worksheet.state === 'veryHidden',
      rows,
      merges,
      hiddenColumns,
    });
  });
  return { sheets, warnings };
}

/* ----------------------------------------------------------------------------
 * Region detection (shared by CSV and XLSX)
 * ------------------------------------------------------------------------- */

function isHeaderLike(row: StagedRow): boolean {
  const filled = nonBlank(row);
  if (filled.length < 2) return false;
  const textual = filled.filter((cell) => cell.t === 'string' && !looksNumeric(cell.display) && cell.display.length <= 80);
  return textual.length >= Math.max(2, Math.ceil(filled.length * 0.6));
}

function region(
  base: Pick<InventoryRegion, 'key' | 'kind' | 'sheetName' | 'ordinal'> & Partial<InventoryRegion>,
): InventoryRegion {
  return {
    headerRows: [],
    firstRow: null,
    lastRow: null,
    columns: [],
    rows: [],
    outcome: 'excluded',
    reason: null,
    meta: {},
    ...base,
  };
}

function bounds(rows: StagedRow[]): { firstRow: number | null; lastRow: number | null } {
  return { firstRow: rows[0]?.sourceRow ?? null, lastRow: rows.at(-1)?.sourceRow ?? null };
}

/** A footer line: "Total" / notes with nothing but numbers beside it, never a product row. */
function isFooterRow(row: StagedRow, width: number): boolean {
  const filled = nonBlank(row);
  const first = filled[0]?.display.trim() ?? '';
  if (FOOTER_RE.test(first) && filled.slice(1).every((cell) => looksNumeric(cell.display))) return true;
  return width >= 4 && filled.length === 1 && filled[0].c === 1 && first.length > 25;
}

/** The row repeats the table's own header (page breaks in exports). */
function isRepeatOf(row: StagedRow, columns: readonly RegionColumn[]): boolean {
  const filled = nonBlank(row);
  const same = filled.filter((cell) => columns[cell.c - 1]?.display.toLowerCase() === cell.display.trim().toLowerCase()).length;
  return filled.length >= 2 && same >= Math.ceil(filled.length * 0.8);
}

/**
 * A row after a blank gap continues the table above UNLESS it genuinely looks
 * like a brand-new header block. A text-only data row (e.g. an SKU code plus
 * stainless steel specs) continues the table rather than becoming a header.
 */
function continuesTable(
  row: StagedRow,
  columns: readonly RegionColumn[],
  existingRows: readonly StagedRow[],
): boolean {
  const width = columns.length;
  const filled = nonBlank(row);
  if (filled.length < 2 || filled.some((cell) => cell.c > width)) return false;
  if (filled.some((cell) => cell.t === 'number' || cell.t === 'date' || looksNumeric(cell.display))) {
    return true;
  }
  if (!isHeaderLike(row)) return true;
  // Identifier / SKU-shaped cell (e.g. B-1, DLP-99, AV-FCT-310) proves this is a data row.
  if (filled.some((cell) => IDENTIFIER_CODE_RE.test(cell.display.trim()))) return true;
  const existingColHasNums = new Set(
    existingRows
      .flatMap((r) => r.cells)
      .filter((c) => c.t === 'number' || looksNumeric(c.display))
      .map((c) => c.c),
  );
  // Different schema cue: multiple cells are known header words when no numeric-column conflict exists.
  const headerWordHits = filled.filter((cell) => KNOWN_HEADER_TOKEN_RE.test(cell.display.trim())).length;
  if (headerWordHits >= 2 && filled.length >= Math.max(2, width - 1)) {
    return false;
  }
  // Same width and existing table also had string-dominant columns -> treat as continuation unless clearly header words.
  if (existingColHasNums.size === 0 && headerWordHits === 0 && filled.length <= width) {
    return true;
  }
  return headerWordHits === 0;
}

function detectHorizontalMatrixType(columns: readonly RegionColumn[]): 'horizontal_tier_matrix' | 'variant_matrix' | null {
  const labels = columns.map((c) => c.display.trim());
  const tierHits = labels.filter((l) => /\b(\d+\s*[-–to]+\s*\d+|\d+\s*\+|moq\s*\d+|qty\s*\d+|tier\s*\d+)\b/i.test(l)).length;
  if (tierHits >= 2) return 'horizontal_tier_matrix';
  const variantHits = labels.filter((l) => /^(size\s*)?(xs|s|m|l|xl|xxl|\d+\s*(?:mm|cm|inch|w|kw|v|l))$/i.test(l)).length;
  if (variantHits >= 3) return 'variant_matrix';
  return null;
}

function inferGroupBandRow(rows: readonly StagedRow[], headerIndex: number): StagedRow | null {
  if (headerIndex <= 0) return null;
  const candidate = rows[headerIndex - 1];
  const filled = nonBlank(candidate);
  const headerFilled = nonBlank(rows[headerIndex]);
  if (filled.length === 0 || headerFilled.length < 2) return null;
  if (filled.length < headerFilled.length && filled.every((c) => c.t === 'string' && !looksNumeric(c.display) && c.display.length <= 50)) {
    return candidate;
  }
  return null;
}

/** Splits trailing footer rows and repeated headers away from the data rows. */
function trimTable(rows: StagedRow[], columns: readonly RegionColumn[], width: number) {
  let data = rows;
  const footer: StagedRow[] = [];
  while (data.length > 0 && isFooterRow(data[data.length - 1], width)) {
    footer.unshift(data[data.length - 1]);
    data = data.slice(0, -1);
  }
  const repeated: StagedRow[] = [];
  data = data.filter((row) => {
    if (isRepeatOf(row, columns)) {
      repeated.push(row);
      return false;
    }
    return true;
  });
  return { data, footer, repeated };
}

export function detectRegions(sheet: SheetMatrix, sheetIndex: number): InventoryRegion[] {
  const prefix = `s${sheetIndex + 1}`;
  const regions: InventoryRegion[] = [];
  let ordinal = 0;
  const next = (kind: InventoryRegion['kind'], extra: Partial<InventoryRegion>) =>
    region({ key: `${prefix}:${kind}:${++ordinal}`, kind, sheetName: sheet.sheetName, ordinal, ...extra });

  if (sheet.hidden) {
    regions.push(
      next('hidden_sheet', {
        rows: sheet.rows,
        ...bounds(sheet.rows),
        outcome: 'excluded',
        reason: 'Hidden sheet: kept for reference, not imported',
      }),
    );
    return regions;
  }
  const filledRows = sheet.rows.filter((row) => nonBlank(row).length > 0);
  if (filledRows.length === 0) {
    regions.push(next('empty_sheet', { outcome: 'excluded', reason: 'Sheet is empty' }));
    return regions;
  }

  // Blocks of consecutive non-blank rows.
  const blocks: StagedRow[][] = [];
  let current: StagedRow[] = [];
  let lastRow = -1;
  for (const row of filledRows) {
    if (current.length > 0 && row.sourceRow !== lastRow + 1) {
      blocks.push(current);
      current = [];
    }
    current.push(row);
    lastRow = row.sourceRow;
  }
  if (current.length) blocks.push(current);

  let lastTable: { region: InventoryRegion; columns: RegionColumn[] } | null = null;
  for (const rawBlock of blocks) {
    let block = rawBlock;
    // A blank separator row does not end a table: the next block continues it
    // unless it starts with a header of its own. Leading single-cell rows are
    // section labels ("Spraying drones") between the parts.
    if (lastTable) {
      const labels: StagedRow[] = [];
      while (block.length > 1 && nonBlank(block[0]).length === 1) labels.push(block.shift()!);
      const first = block[0];
      const sameHeader = first && isRepeatOf(first, lastTable.columns);
      if (first && (sameHeader || continuesTable(first, lastTable.columns, lastTable.region.rows))) {
        if (labels.length) {
          regions.push(next('title', { rows: labels, ...bounds(labels), outcome: 'excluded', reason: 'Section label inside the table (kept as context, not rows)' }));
        }
        const rest = sameHeader ? block.slice(1) : block;
        const { data, footer, repeated } = trimTable(rest, lastTable.columns, lastTable.columns.length);
        for (const row of data) {
          for (const cell of row.cells) cell.h = lastTable.columns[cell.c - 1]?.headerPath ?? [];
        }
        const table = lastTable.region;
        table.rows.push(...data);
        if (data.length) {
          table.lastRow = data.at(-1)!.sourceRow;
          table.firstRow ??= data[0].sourceRow;
          table.outcome = 'awaiting_review';
          table.reason = null;
        }
        const allRepeated = sameHeader ? [first, ...repeated] : repeated;
        if (allRepeated.length) {
          regions.push(next('repeated_header', { rows: allRepeated, ...bounds(allRepeated), outcome: 'excluded', reason: 'Header repeated inside the table' }));
        }
        if (footer.length) {
          regions.push(next('footer', { rows: footer, ...bounds(footer), outcome: 'excluded', reason: 'Totals or notes below the table' }));
        }
        continue;
      }
      block = [...labels, ...block];
    }
    const headerIndex = block.findIndex(isHeaderLike);
    const preamble = headerIndex > 0 ? block.slice(0, headerIndex) : headerIndex < 0 ? [] : [];
    // Merged or group band directly above the header row gives each column a parent heading.
    let band: StagedRow | null = null;
    if (headerIndex > 0) {
      const candidate = block[headerIndex - 1];
      if (
        sheet.merges.some((m) => m.row === candidate.sourceRow && m.toCol > m.fromCol) ||
        inferGroupBandRow(block, headerIndex) === candidate
      ) {
        band = candidate;
        preamble.pop();
      }
    }
    if (preamble.length > 0) {
      regions.push(
        next('title', {
          rows: preamble,
          ...bounds(preamble),
          outcome: 'excluded',
          reason: 'Title or note above the table (kept as context, not rows)',
        }),
      );
    }
    if (headerIndex < 0) {
      const wide = block.some((row) => nonBlank(row).length >= 2);
      const isSingleColumnCatalog = !wide && block.length >= 2;
      if (!wide && !isSingleColumnCatalog) {
        regions.push(next('notes', { rows: block, ...bounds(block), outcome: 'excluded', reason: 'Single-line note outside a table' }));
        continue;
      }
      if (isSingleColumnCatalog) {
        const firstCell = nonBlank(block[0])[0]?.display.trim() ?? '';
        const hasHeader = KNOWN_HEADER_TOKEN_RE.test(firstCell) && block.length >= 2;
        const dataRows = hasHeader ? block.slice(1) : block;
        const colLabel = hasHeader ? firstCell : 'Column A';
        const columns: RegionColumn[] = [
          { ordinal: 1, letter: 'A', headerPath: [colLabel], display: colLabel },
        ];
        for (const row of dataRows) {
          for (const cell of row.cells) cell.h = [colLabel];
        }
        const singleColRegion = next('table', {
          rows: dataRows,
          headerRows: hasHeader ? [block[0].sourceRow] : [],
          columns,
          ...bounds(dataRows),
          outcome: 'awaiting_review',
          reason: hasHeader
            ? null
            : 'Single-column catalogue without headers: confirm what this column represents',
          meta: { singleColumn: true, headerless: !hasHeader },
        });
        regions.push(singleColRegion);
        lastTable = { region: singleColRegion, columns };
        continue;
      }
      const width = Math.max(...block.map((row) => row.cells.length));
      const columns: RegionColumn[] = Array.from({ length: width }, (_, i) => ({
        ordinal: i + 1,
        letter: columnLetter(i + 1),
        headerPath: [`Column ${columnLetter(i + 1)}`],
        display: `Column ${columnLetter(i + 1)}`,
      }));
      const headerless = next('table', {
        rows: block,
        columns,
        ...bounds(block),
        outcome: 'awaiting_review',
        reason: 'No header row found: name each column before publishing',
        meta: { headerless: true },
      });
      regions.push(headerless);
      lastTable = { region: headerless, columns };
      continue;
    }

    const header = block[headerIndex];
    const width = Math.max(header.cells.length, ...block.slice(headerIndex + 1).map((row) => row.cells.length));
    // Propagate non-empty group headers across blank cells under them (group band carry-forward).
    let activeBandLabel = '';
    const columns: RegionColumn[] = [];
    for (let c = 1; c <= width; c += 1) {
      const headerCell = header.cells.find((cell) => cell.c === c);
      let text = headerCell?.display.trim() ?? '';
      if (!text && headerCell?.mergedFrom) {
        text = header.cells.find((cell) => cell.a === headerCell.mergedFrom)?.display.trim() ?? '';
      }
      const bandMerge = band ? sheet.merges.find((m) => m.row === band!.sourceRow && c >= m.fromCol && c <= m.toCol) : undefined;
      const directBand = band?.cells.find((cell) => cell.c === c)?.display.trim() || '';
      if (bandMerge?.text.trim()) activeBandLabel = bandMerge.text.trim();
      else if (directBand) activeBandLabel = directBand;
      const bandText = bandMerge?.text.trim() || directBand || (band && !sheet.merges.some((m) => m.row === band!.sourceRow) ? activeBandLabel : '');
      const label = text || `(blank header ${columnLetter(c)})`;
      columns.push({
        ordinal: c,
        letter: columnLetter(c),
        headerPath: bandText ? [bandText, label] : [label],
        display: label,
      });
    }

    const { data, footer, repeated } = trimTable(block.slice(headerIndex + 1), columns, width);
    for (const row of data) {
      for (const cell of row.cells) cell.h = columns[cell.c - 1]?.headerPath ?? [];
    }
    if (band) {
      regions.push(next('header_band', { rows: [band], ...bounds([band]), outcome: 'processed', reason: 'Group headings applied to the columns below' }));
    }
    const matrixType = detectHorizontalMatrixType(columns);
    const tableRegion = next('table', {
        rows: data,
        columns,
        headerRows: band ? [band.sourceRow, header.sourceRow] : [header.sourceRow],
        ...bounds(data),
        outcome: data.length > 0 ? 'awaiting_review' : 'excluded',
        reason: data.length > 0 ? null : 'Header without data rows',
        meta: {
          hiddenColumns: columns.filter((col) => sheet.hiddenColumns.has(col.ordinal)).map((col) => col.letter),
          hiddenRows: data.filter((row) => row.hidden).map((row) => row.sourceRow),
          formulaCells: data.flatMap((row) => row.cells.filter((cell) => cell.formula).map((cell) => cell.a)).slice(0, 50),
          missingFormulaCells: data
            .flatMap((row) => row.cells.filter((cell) => cell.formula && cell.display.trim() === '').map((cell) => cell.a))
            .slice(0, 50),
          ...(matrixType ? { matrixType } : {}),
        },
      });
    regions.push(tableRegion);
    lastTable = { region: tableRegion, columns };
    if (repeated.length) {
      regions.push(next('repeated_header', { rows: repeated, ...bounds(repeated), outcome: 'excluded', reason: 'Header repeated inside the table' }));
    }
    if (footer.length) {
      regions.push(next('footer', { rows: footer, ...bounds(footer), outcome: 'excluded', reason: 'Totals or notes below the table' }));
    }
  }
  return regions;
}

export async function inventorySpreadsheet(
  format: 'csv' | 'xlsx' | 'xls',
  buffer: Buffer,
  limits: SpreadsheetLimits,
): Promise<{ regions: InventoryRegion[]; warnings: string[] }> {
  if (format === 'xls') {
    throw new SourceParseError(
      'legacy_format_unsupported',
      'Legacy .xls workbooks cannot be read safely here. Open the file in Excel and save it as .xlsx or CSV UTF-8, then upload it again.',
    );
  }
  if (format === 'csv') {
    if (isZip(buffer)) throw new SourceParseError('signature_mismatch', 'This file is a workbook, not a CSV. Upload it as .xlsx.');
    const sheet = csvToMatrix(buffer, limits);
    return { regions: detectRegions(sheet, 0), warnings: [] };
  }
  const { sheets, warnings } = await xlsxToMatrices(buffer, limits);
  return { regions: sheets.flatMap((sheet, index) => detectRegions(sheet, index)), warnings };
}
