export type RawCellType = 'string' | 'number' | 'date' | 'boolean' | 'blank' | 'formula' | 'error';

/** One source cell, in column order. Never keyed by header (duplicates survive). */
export interface StagedCell {
  /** 1-based column ordinal within the sheet. */
  c: number;
  /** A1-style address, e.g. "C14". */
  a: string;
  /** Original text as stored (for numbers: the stored value as text). */
  raw: string;
  /** Text as the user saw it (number format applied, leading zeros kept). */
  display: string;
  t: RawCellType;
  /** Header path for this column, e.g. ["Pricing", "Rate"]. */
  h: string[];
  /** Cell held a formula; we keep its cached result and never evaluate it. */
  formula?: true;
  /** Part of a merged area whose value lives in another cell. */
  mergedFrom?: string;
}

export interface StagedRow {
  sourceRow: number;
  hidden: boolean;
  cells: StagedCell[];
}

export interface RegionColumn {
  ordinal: number;
  letter: string;
  headerPath: string[];
  display: string;
}

export type RegionKind =
  | 'table'
  | 'title'
  | 'header_band'
  | 'footer'
  | 'repeated_header'
  | 'hidden_sheet'
  | 'empty_sheet'
  | 'notes'
  | 'document_section'
  | 'unreadable';

export interface InventoryRegion {
  key: string;
  kind: RegionKind;
  sheetName: string | null;
  ordinal: number;
  headerRows: number[];
  firstRow: number | null;
  lastRow: number | null;
  columns: RegionColumn[];
  rows: StagedRow[];
  outcome: 'processed' | 'excluded' | 'awaiting_review' | 'unreadable';
  reason: string | null;
  meta: Record<string, unknown>;
}

export interface StagedPassage {
  ordinal: number;
  kind: 'heading' | 'paragraph' | 'list_item' | 'table' | 'exception';
  text: string;
  headingPath: string[];
  page: number | null;
  paragraph: number | null;
  locator: Record<string, unknown>;
}

export interface DocumentSection {
  key: string;
  headingPath: string[];
  passages: StagedPassage[];
}

export interface ParsedSource {
  kind: 'tabular' | 'document';
  regions: InventoryRegion[];
  /** For documents: passages grouped by region key. */
  passages: Map<string, StagedPassage[]>;
  warnings: string[];
}

export class SourceParseError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SourceParseError';
  }
}

export function columnLetter(ordinal: number): string {
  let n = ordinal;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
