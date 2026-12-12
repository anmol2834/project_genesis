/**
 * Document inventory for PDF, DOCX, Markdown and plain text. Output is a list
 * of passages with heading ancestry, page/paragraph anchors and table text.
 * Paragraphs that state an exception ("Except…", "However…", "This does not
 * apply…") are marked so they stay attached to the clause they qualify.
 * Scanned pages without a text layer become `unreadable` regions; legacy .doc
 * is refused with an actionable error rather than converted unsafely.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { isZip, listZipEntries, readZipEntry, UnsafeArchiveError } from './zip.js';
import { type InventoryRegion, SourceParseError, type StagedPassage } from './types.js';
import { createRequire } from 'node:module';
import { decodeTextBuffer, looksLikeText } from './text.js';

const EXCEPTION_RE =
  /^(exceptions?\b|except\b|excluding\b|however\b|note\s*[:-]|this (policy |clause |section )?(does not|shall not) apply|not applicable\b|provided that\b|unless\b)/i;
const NUMBERED_HEADING_RE = /^((?:\d+\.)*\d+)[.)]?\s+(\S.*)$/;

interface Block {
  kind: 'heading' | 'paragraph' | 'list_item' | 'table';
  level: number;
  text: string;
  page: number | null;
  locator: Record<string, unknown>;
}

function headingLevelFromNumber(text: string): number | null {
  const match = NUMBERED_HEADING_RE.exec(text);
  if (!match) return null;
  return match[1].split('.').length;
}

function looksLikeHeading(text: string): boolean {
  const t = text.trim();
  if (t.length === 0 || t.length > 90 || /[.:;,]$/.test(t)) return false;
  if (NUMBERED_HEADING_RE.test(t) && t.split(/\s+/).length <= 12) return true;
  const letters = t.replace(/[^A-Za-z]/g, '');
  return letters.length >= 4 && letters === letters.toUpperCase();
}

function blocksToPassages(blocks: Block[]): { passages: StagedPassage[]; regions: InventoryRegion[] } {
  const passages: StagedPassage[] = [];
  const stack: Array<{ level: number; text: string }> = [];
  let paragraph = 0;
  let ordinal = 0;
  for (const block of blocks) {
    if (!block.text.trim()) continue;
    if (block.kind === 'heading') {
      while (stack.length && stack[stack.length - 1].level >= block.level) stack.pop();
      stack.push({ level: block.level, text: block.text.trim() });
      passages.push({
        ordinal: ++ordinal,
        kind: 'heading',
        text: block.text.trim(),
        headingPath: stack.map((s) => s.text),
        page: block.page,
        paragraph: null,
        locator: block.locator,
      });
      continue;
    }
    paragraph += 1;
    passages.push({
      ordinal: ++ordinal,
      kind: block.kind === 'paragraph' && EXCEPTION_RE.test(block.text.trim()) ? 'exception' : block.kind,
      text: block.text.trim(),
      headingPath: stack.map((s) => s.text),
      page: block.page,
      paragraph,
      locator: { ...block.locator, paragraph },
    });
  }
  return { passages, regions: [] };
}

/* ------------------------------------------------------------------ PDF -- */

let pdfWorkerConfigured = false;
function ensurePdfWorker(): void {
  if (pdfWorkerConfigured) return;
  // Resolved from this module, so the worker is found whatever the process cwd is.
  let workerPath: string;
  try {
    workerPath = createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
  } catch {
    workerPath = resolve(process.cwd(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs');
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  pdfWorkerConfigured = true;
}

/**
 * Joins the text runs of one PDF line. A wide horizontal gap is a column
 * boundary in a table or a two-column layout, kept as " | " so cells such as
 * "Model" and "Price" never merge into one phrase.
 */
export function joinLineParts(parts: Array<{ x: number; w: number; s: string }>, size: number): string {
  const sorted = [...parts].sort((a, b) => a.x - b.x);
  const gapLimit = Math.max(12, (size || 10) * 1.5);
  let out = '';
  let prevEnd: number | null = null;
  for (const p of sorted) {
    const text = p.s.replace(/\s+/g, ' ');
    if (!text.trim()) {
      if (prevEnd !== null && p.w > 0) prevEnd = Math.max(prevEnd, p.x + p.w);
      continue;
    }
    if (prevEnd === null) out = text.trim();
    else if (p.w > 0 && p.x - prevEnd > gapLimit) out = `${out.trimEnd()} | ${text.trim()}`;
    else out = `${out.trimEnd()} ${text.trim()}`;
    prevEnd = p.w > 0 ? p.x + p.w : null;
  }
  return out.replace(/\s+/g, ' ').trim();
}

async function pdfBlocks(buffer: Buffer, maxPages: number): Promise<{ blocks: Block[]; unreadablePages: number[]; pageCount: number }> {
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new SourceParseError('signature_mismatch', 'This file is not a valid PDF.');
  }
  ensurePdfWorker();
  const task = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pdf = await task.promise.catch((error: Error) => {
    throw new SourceParseError('pdf_unreadable', `The PDF could not be opened: ${error.message}`);
  });
  if (pdf.numPages > maxPages) {
    await task.destroy();
    throw new SourceParseError('too_many_pages', `The PDF has ${pdf.numPages} pages; the limit is ${maxPages}.`);
  }
  type Line = { y: number; size: number; text: string; page: number };
  const lines: Line[] = [];
  const unreadablePages: number[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const byY = new Map<number, { size: number; parts: Array<{ x: number; w: number; s: string }> }>();
    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue;
      const y = Math.round(item.transform[5]);
      const size = Math.abs(item.transform[3]) || item.height || 0;
      const entry = byY.get(y) ?? { size: 0, parts: [] };
      entry.size = Math.max(entry.size, size);
      entry.parts.push({ x: item.transform[4], w: typeof item.width === 'number' ? item.width : 0, s: item.str });
      byY.set(y, entry);
    }
    const pageLines = [...byY.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([y, v]) => ({
        y,
        size: v.size,
        text: joinLineParts(v.parts, v.size),
        page: pageNumber,
      }))
      .filter((line) => line.text.length > 0);
    if (pageLines.length === 0) unreadablePages.push(pageNumber);
    lines.push(...pageLines);
    page.cleanup();
  }
  await pdf.cleanup();
  await task.destroy();

  const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] ?? 10;
  const blocks: Block[] = [];
  let current: Block | null = null;
  let prev: Line | null = null;
  for (const line of lines) {
    const numbered = headingLevelFromNumber(line.text);
    const big = line.size >= median * 1.15;
    const isHeading = (big && line.text.length <= 120) || (numbered !== null && looksLikeHeading(line.text));
    if (isHeading) {
      if (current) blocks.push(current);
      current = null;
      blocks.push({
        kind: 'heading',
        level: numbered ?? (line.size >= median * 1.6 ? 1 : 2),
        text: line.text,
        page: line.page,
        locator: { page: line.page },
      });
      prev = line;
      continue;
    }
    const gap = prev && prev.page === line.page ? prev.y - line.y : Infinity;
    const newParagraph =
      !current || gap > line.size * 1.9 || line.page !== current.page || /^[-•*·]\s|^\(?[a-z0-9]{1,3}[.)]\s/i.test(line.text);
    if (newParagraph) {
      if (current) blocks.push(current);
      current = {
        kind: /^[-•*·]\s/.test(line.text) ? 'list_item' : 'paragraph',
        level: 0,
        text: line.text,
        page: line.page,
        locator: { page: line.page },
      };
    } else {
      current!.text = `${current!.text} ${line.text}`;
    }
    prev = line;
  }
  if (current) blocks.push(current);
  return { blocks, unreadablePages, pageCount: pdf.numPages };
}

/* ----------------------------------------------------------------- DOCX -- */

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function paragraphText(xml: string): string {
  let out = '';
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g;
  for (const match of xml.matchAll(re)) {
    if (match[1] !== undefined) out += decodeXml(match[1]);
    else if (match[0] === '<w:tab/>') out += '\t';
    else out += '\n';
  }
  return out;
}

function docxBlocks(buffer: Buffer): Block[] {
  if (!isZip(buffer)) throw new SourceParseError('signature_mismatch', 'This file is not a valid .docx document.');
  let xml: string;
  try {
    const entries = listZipEntries(buffer);
    const doc = entries.find((e) => e.name === 'word/document.xml');
    if (!doc) throw new SourceParseError('signature_mismatch', 'This file is not a Word document.');
    xml = readZipEntry(buffer, doc).toString('utf8');
  } catch (error) {
    if (error instanceof UnsafeArchiveError) throw new SourceParseError('unsafe_archive', error.message);
    throw error;
  }
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? '';
  const blocks: Block[] = [];
  let pos = 0;
  let paragraphIndex = 0;
  let tableIndex = 0;
  while (pos < body.length) {
    const nextP = body.slice(pos).search(/<w:p[\s>]/);
    const nextT = body.indexOf('<w:tbl>', pos);
    const pAt = nextP < 0 ? -1 : pos + nextP;
    if (pAt < 0 && nextT < 0) break;
    if (nextT >= 0 && (pAt < 0 || nextT < pAt)) {
      // Table: find the matching close tag (tables can nest).
      let depth = 0;
      const tagRe = /<w:tbl>|<\/w:tbl>/g;
      tagRe.lastIndex = nextT;
      let end = body.length;
      for (let m = tagRe.exec(body); m; m = tagRe.exec(body)) {
        depth += m[0] === '<w:tbl>' ? 1 : -1;
        if (depth === 0) {
          end = m.index + m[0].length;
          break;
        }
      }
      const tableXml = body.slice(nextT, end);
      tableIndex += 1;
      const rows = [...tableXml.matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g)].map((row) =>
        [...row[0].matchAll(/<w:tc[\s>][\s\S]*?<\/w:tc>/g)].map((cell) => paragraphText(cell[0]).replace(/\s+/g, ' ').trim()),
      );
      rows.forEach((cells, rowIndex) => {
        if (cells.some(Boolean)) {
          blocks.push({
            kind: 'table',
            level: 0,
            text: cells.join(' | '),
            page: null,
            locator: { table: tableIndex, tableRow: rowIndex + 1 },
          });
        }
      });
      pos = end;
      continue;
    }
    const close = body.indexOf('</w:p>', pAt);
    const selfClose = body.slice(pAt, body.indexOf('>', pAt) + 1).endsWith('/>');
    const end = selfClose ? body.indexOf('>', pAt) + 1 : close < 0 ? body.length : close + 6;
    const pXml = body.slice(pAt, end);
    pos = end;
    const text = paragraphText(pXml).trim();
    if (!text) continue;
    paragraphIndex += 1;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(pXml)?.[1] ?? '';
    const headingMatch = /^(?:Heading|heading)\s?(\d)$/.exec(style) ?? (style === 'Title' ? ['', '1'] : null);
    if (headingMatch) {
      blocks.push({ kind: 'heading', level: Number(headingMatch[1]), text, page: null, locator: { docxParagraph: paragraphIndex, style } });
    } else if (looksLikeHeading(text) && /<w:b\/>|<w:b w:val="(1|true)"\/>/.test(pXml)) {
      blocks.push({ kind: 'heading', level: headingLevelFromNumber(text) ?? 2, text, page: null, locator: { docxParagraph: paragraphIndex } });
    } else {
      blocks.push({
        kind: /<w:numPr>/.test(pXml) ? 'list_item' : 'paragraph',
        level: 0,
        text,
        page: null,
        locator: { docxParagraph: paragraphIndex },
      });
    }
  }
  return blocks;
}

/* ------------------------------------------------------------ MD / TXT -- */

function decodeTextOrThrow(buffer: Buffer): string {
  if (!looksLikeText(buffer)) {
    throw new SourceParseError('signature_mismatch', 'This file is binary, not plain text.');
  }
  return decodeTextBuffer(buffer);
}

function textBlocks(text: string, markdown: boolean): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let buffer: string[] = [];
  let startLine = 0;
  const flush = () => {
    if (buffer.length) {
      const joined = buffer.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) blocks.push({ kind: 'paragraph', level: 0, text: joined, page: null, locator: { line: startLine } });
    }
    buffer = [];
  };
  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    const lineNo = index + 1;
    const md = markdown ? /^(#{1,6})\s+(.*)$/.exec(line) : null;
    if (md) {
      flush();
      blocks.push({ kind: 'heading', level: md[1].length, text: md[2].trim(), page: null, locator: { line: lineNo } });
      return;
    }
    if (markdown && /^\s*\|.*\|\s*$/.test(line)) {
      flush();
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) return; // separator row
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      blocks.push({ kind: 'table', level: 0, text: cells.join(' | '), page: null, locator: { line: lineNo } });
      return;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line) && !(!markdown && looksLikeHeading(line))) {
      flush();
      blocks.push({ kind: 'list_item', level: 0, text: line.replace(/^\s*([-*•])\s+/, '').trim(), page: null, locator: { line: lineNo } });
      return;
    }
    if (!line.trim()) {
      flush();
      return;
    }
    if (!markdown && buffer.length === 0 && looksLikeHeading(line)) {
      blocks.push({ kind: 'heading', level: headingLevelFromNumber(line.trim()) ?? 1, text: line.trim(), page: null, locator: { line: lineNo } });
      return;
    }
    if (buffer.length === 0) startLine = lineNo;
    buffer.push(line.trim());
  });
  flush();
  return blocks;
}

/* --------------------------------------------------------------- facade -- */

export async function inventoryDocument(
  format: 'pdf' | 'docx' | 'doc' | 'md' | 'txt',
  buffer: Buffer,
  limits: { maxPages: number },
): Promise<{ regions: InventoryRegion[]; passages: Map<string, StagedPassage[]>; warnings: string[] }> {
  if (format === 'doc') {
    if (buffer.subarray(0, 4).toString('hex') === 'd0cf11e0') {
      throw new SourceParseError(
        'legacy_format_unsupported',
        'Legacy .doc files cannot be converted safely here. Save the document as .docx or PDF and upload it again.',
      );
    }
    throw new SourceParseError('signature_mismatch', 'This file is not a Word document.');
  }
  let blocks: Block[];
  const unreadable: number[] = [];
  let pageCount: number | null = null;
  if (format === 'pdf') {
    const result = await pdfBlocks(buffer, limits.maxPages);
    blocks = result.blocks;
    unreadable.push(...result.unreadablePages);
    pageCount = result.pageCount;
  } else if (format === 'docx') blocks = docxBlocks(buffer);
  else blocks = textBlocks(decodeTextOrThrow(buffer), format === 'md');

  const { passages } = blocksToPassages(blocks);
  const regions: InventoryRegion[] = [];
  const byRegion = new Map<string, StagedPassage[]>();
  // One region per top-level section (or one for the whole document).
  let regionOrdinal = 0;
  const keyByTop = new Map<string, string>();
  for (const passage of passages) {
    const top = passage.headingPath[0] ?? '(untitled)';
    let key = keyByTop.get(top);
    if (!key) {
      key = `doc:${++regionOrdinal}`;
      keyByTop.set(top, key);
      byRegion.set(key, []);
      regions.push({
        key,
        kind: 'document_section',
        sheetName: null,
        ordinal: regionOrdinal,
        headerRows: [],
        firstRow: passage.page,
        lastRow: passage.page,
        columns: [],
        rows: [],
        outcome: 'awaiting_review',
        reason: null,
        meta: { heading: top },
      });
    }
    byRegion.get(key)!.push(passage);
    const region = regions.find((r) => r.key === key)!;
    if (passage.page !== null) region.lastRow = passage.page;
  }
  for (const page of unreadable) {
    regions.push({
      key: `unreadable:page:${page}`,
      kind: 'unreadable',
      sheetName: null,
      ordinal: ++regionOrdinal,
      headerRows: [],
      firstRow: page,
      lastRow: page,
      columns: [],
      rows: [],
      outcome: 'unreadable',
      reason: 'Scanned page without a text layer: OCR is not available, so this page is kept out of publication',
      meta: { page },
    });
  }
  const warnings: string[] = [];
  if (pageCount !== null && unreadable.length === pageCount) {
    warnings.push('No readable text was found. The file looks like a scan; upload a text PDF or DOCX.');
  }
  return { regions, passages: byRegion, warnings };
}
