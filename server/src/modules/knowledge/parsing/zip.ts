/**
 * Minimal, bounded ZIP reader for Office Open XML containers (DOCX, XLSX
 * pre-checks). It reads the central directory only, enforces entry-count and
 * total-uncompressed-size limits before inflating anything (zip-bomb guard),
 * and never follows external references: it just returns named entries.
 */
import { inflateRawSync } from 'node:zlib';

export class UnsafeArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeArchiveError';
  }
}

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalUncompressed: number;
  maxEntryUncompressed: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 5_000,
  maxTotalUncompressed: 300 * 1024 * 1024,
  maxEntryUncompressed: 150 * 1024 * 1024,
};

export function isZip(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
}

export function listZipEntries(buffer: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipEntry[] {
  // End of central directory: scan the last 64 KiB + 22 bytes.
  const minEocd = Math.max(0, buffer.length - 0xffff - 22);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minEocd; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UnsafeArchiveError('Not a valid ZIP container');
  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count > limits.maxEntries) throw new UnsafeArchiveError(`Archive has ${count} entries`);
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new UnsafeArchiveError('Corrupt central directory');
    }
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLength);
    if (uncompressedSize > limits.maxEntryUncompressed) throw new UnsafeArchiveError(`Entry ${name} is too large`);
    if (compressedSize > 0 && uncompressedSize / compressedSize > 1_000) {
      throw new UnsafeArchiveError(`Entry ${name} has a suspicious compression ratio`);
    }
    total += uncompressedSize;
    if (total > limits.maxTotalUncompressed) throw new UnsafeArchiveError('Archive expands beyond the allowed size');
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  const pos = entry.localHeaderOffset;
  if (buffer.readUInt32LE(pos) !== 0x04034b50) throw new UnsafeArchiveError('Corrupt local header');
  const nameLength = buffer.readUInt16LE(pos + 26);
  const extraLength = buffer.readUInt16LE(pos + 28);
  const start = pos + 30 + nameLength + extraLength;
  const data = buffer.subarray(start, start + entry.compressedSize);
  let out: Buffer;
  if (entry.method === 0) out = Buffer.from(data);
  else if (entry.method === 8) out = inflateRawSync(data, { maxOutputLength: entry.uncompressedSize + 1 });
  else throw new UnsafeArchiveError(`Unsupported compression method ${entry.method}`);
  if (out.length !== entry.uncompressedSize) throw new UnsafeArchiveError(`Entry ${entry.name} size mismatch`);
  return out;
}

export function readZipText(buffer: Buffer, name: string, limits?: ZipLimits): string | null {
  const entry = listZipEntries(buffer, limits).find((e) => e.name === name);
  return entry ? readZipEntry(buffer, entry).toString('utf8') : null;
}
