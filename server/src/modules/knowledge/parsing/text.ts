/**
 * Plain-text decoding shared by CSV, TXT and MD. Excel's "Unicode Text" and
 * many Windows tools write UTF-16 with a byte-order mark; Excel's plain "CSV"
 * is windows-1252. UTF-8 (with or without BOM) is tried first.
 */

export function utf16Bom(buffer: Buffer): 'utf-16le' | 'utf-16be' | null {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le';
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be';
  return null;
}

/** True for text the parsers can read: UTF-16 with a BOM, or no NUL bytes. */
export function looksLikeText(buffer: Buffer): boolean {
  if (utf16Bom(buffer)) return buffer.length % 2 === 0;
  return !buffer.subarray(0, 8_192).includes(0);
}

export function decodeTextBuffer(buffer: Buffer): string {
  const bom = utf16Bom(buffer);
  if (bom === 'utf-16le') return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  if (bom === 'utf-16be') {
    // TextDecoder has no big-endian UTF-16 in Node: swap byte pairs first.
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return new TextDecoder('utf-16le').decode(swapped);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}
