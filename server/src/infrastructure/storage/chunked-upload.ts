import { HttpStatus } from '@nestjs/common';
import { apiError } from '../../common/utils/api-error.js';
import type { StorageService } from './storage.service.js';

export const DEFAULT_UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_CHUNKS = 512;

export interface UploadChunkMeta {
  chunkIndex: number;
  chunkTotal: number;
  totalBytes: number;
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/**
 * Parses optional chunked upload headers (`X-Upload-Chunk-Index`,
 * `X-Upload-Chunk-Total`, `X-Upload-Total-Bytes`) so large files can traverse
 * reverse proxies with tight per-request body ceilings (such as 4.5 MB edges)
 * while still verifying exact size, checksum and file magic bytes once assembled.
 */
export function parseUploadChunkHeaders(
  headers: Record<string, string | string[] | undefined>,
): UploadChunkMeta | null {
  const idxRaw = singleHeader(headers['x-upload-chunk-index']);
  const totalRaw = singleHeader(headers['x-upload-chunk-total']);
  const sizeRaw = singleHeader(headers['x-upload-total-bytes']);

  if (idxRaw === undefined && totalRaw === undefined && sizeRaw === undefined) {
    return null;
  }
  if (idxRaw === undefined || totalRaw === undefined || sizeRaw === undefined) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      'invalid_chunk_headers',
      'Incomplete chunked upload headers.',
    );
  }

  const chunkIndex = Number(idxRaw);
  const chunkTotal = Number(totalRaw);
  const totalBytes = Number(sizeRaw);

  if (
    !Number.isInteger(chunkTotal) ||
    chunkTotal < 1 ||
    chunkTotal > MAX_UPLOAD_CHUNKS ||
    !Number.isInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex >= chunkTotal ||
    !Number.isInteger(totalBytes) ||
    totalBytes <= 0
  ) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      'invalid_chunk_headers',
      'Invalid chunked upload indices or total size.',
    );
  }

  return { chunkIndex, chunkTotal, totalBytes };
}

export function chunkPartObjectKey(objectKey: string, chunkIndex: number): string {
  return `${objectKey}.part.${String(chunkIndex).padStart(4, '0')}`;
}

export async function cleanupUploadChunks(
  storage: StorageService,
  objectKey: string,
  chunkTotal: number,
): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  for (let i = 0; i < chunkTotal; i += 1) {
    tasks.push(storage.deleteObject(chunkPartObjectKey(objectKey, i)).catch(() => undefined));
  }
  await Promise.allSettled(tasks);
}

/**
 * Accepts either a single-shot buffer (`meta === null`) or one part of a
 * chunked upload. Non-final parts are persisted privately and return
 * `assembled: null`; the final part assembles all parts in order into a
 * single Buffer for full checksum and signature verification.
 */
export async function receiveOrAssembleChunk(params: {
  storage: StorageService;
  objectKey: string;
  declaredSize: number;
  maxBytes: number;
  body: Buffer;
  chunkMeta: UploadChunkMeta | null;
}): Promise<
  | {
      complete: false;
      chunkIndex: number;
      chunkTotal: number;
      receivedChunkBytes: number;
    }
  | {
      complete: true;
      buffer: Buffer;
      cleanupParts: () => Promise<void>;
    }
> {
  const { storage, objectKey, declaredSize, maxBytes, body, chunkMeta } = params;
  if (!chunkMeta) {
    return {
      complete: true,
      buffer: body,
      cleanupParts: async () => undefined,
    };
  }

  if (body.length <= 0 || body.length > maxBytes) {
    throw apiError(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'file_too_large',
      'The uploaded chunk exceeds the accepted size limit.',
    );
  }
  if (chunkMeta.totalBytes !== declaredSize) {
    throw apiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'size_mismatch',
      'The declared total upload size does not match the upload grant.',
    );
  }
  if (chunkMeta.totalBytes > maxBytes) {
    throw apiError(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'file_too_large',
      'The file is larger than the accepted limit.',
    );
  }

  const cleanup = () => cleanupUploadChunks(storage, objectKey, chunkMeta.chunkTotal);
  const partKey = chunkPartObjectKey(objectKey, chunkMeta.chunkIndex);
  await storage.putObject(partKey, body, 'application/octet-stream');

  if (chunkMeta.chunkIndex < chunkMeta.chunkTotal - 1) {
    return {
      complete: false,
      chunkIndex: chunkMeta.chunkIndex,
      chunkTotal: chunkMeta.chunkTotal,
      receivedChunkBytes: body.length,
    };
  }

  const parts: Buffer[] = [];
  for (let i = 0; i < chunkMeta.chunkTotal - 1; i += 1) {
    const key = chunkPartObjectKey(objectKey, i);
    const part = await storage.getObjectBuffer(key).catch(() => null);
    if (!part) {
      throw apiError(
        HttpStatus.CONFLICT,
        'chunk_missing',
        `Upload part ${i + 1} of ${chunkMeta.chunkTotal} is missing. Retry the upload.`,
      );
    }
    parts.push(part);
  }
  parts.push(body);
  const assembled = Buffer.concat(parts);
  return {
    complete: true,
    buffer: assembled,
    cleanupParts: cleanup,
  };
}
