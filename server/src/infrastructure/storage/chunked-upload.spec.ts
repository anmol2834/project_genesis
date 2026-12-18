import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageService } from './storage.service.js';
import {
  chunkPartObjectKey,
  parseUploadChunkHeaders,
  receiveOrAssembleChunk,
} from './chunked-upload.js';

describe('chunked-upload helper', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeStorage() {
    const root = mkdtempSync(join(tmpdir(), 'proxipilot-chunk-'));
    tempDirs.push(root);
    const config = new ConfigService({
      storage: { driver: 'filesystem', filesystemRoot: root, bucket: 'test-bucket' },
    });
    return new StorageService(config);
  }

  it('parses absent chunk headers as null and rejects partial headers', () => {
    expect(parseUploadChunkHeaders({})).toBeNull();
    expect(() =>
      parseUploadChunkHeaders({ 'x-upload-chunk-index': '0', 'x-upload-chunk-total': '3' }),
    ).toThrow(/Incomplete chunked upload headers/);
  });

  it('assembles multi-chunk buffers in order and cleans temporary part files', async () => {
    const storage = makeStorage();
    const objectKey = 'workspaces/00000000-0000-4000-8000-000000000001/knowledge/uploads/u1/original.xlsx';
    const full = Buffer.concat([
      Buffer.from('PK\x03\x04'),
      Buffer.alloc(100, 0x41),
      Buffer.from('END-OF-XLSX'),
    ]);
    const c0 = full.subarray(0, 40);
    const c1 = full.subarray(40, 80);
    const c2 = full.subarray(80);

    const r0 = await receiveOrAssembleChunk({
      storage,
      objectKey,
      declaredSize: full.length,
      maxBytes: 10 * 1024 * 1024,
      body: c0,
      chunkMeta: parseUploadChunkHeaders({
        'x-upload-chunk-index': '0',
        'x-upload-chunk-total': '3',
        'x-upload-total-bytes': String(full.length),
      }),
    });
    expect(r0.complete).toBe(false);
    expect(await storage.objectExists(chunkPartObjectKey(objectKey, 0))).toBe(true);

    const r1 = await receiveOrAssembleChunk({
      storage,
      objectKey,
      declaredSize: full.length,
      maxBytes: 10 * 1024 * 1024,
      body: c1,
      chunkMeta: parseUploadChunkHeaders({
        'x-upload-chunk-index': '1',
        'x-upload-chunk-total': '3',
        'x-upload-total-bytes': String(full.length),
      }),
    });
    expect(r1.complete).toBe(false);

    const r2 = await receiveOrAssembleChunk({
      storage,
      objectKey,
      declaredSize: full.length,
      maxBytes: 10 * 1024 * 1024,
      body: c2,
      chunkMeta: parseUploadChunkHeaders({
        'x-upload-chunk-index': '2',
        'x-upload-chunk-total': '3',
        'x-upload-total-bytes': String(full.length),
      }),
    });
    expect(r2.complete).toBe(true);
    if (!r2.complete) throw new Error('Expected assembled buffer');
    expect(r2.buffer.equals(full)).toBe(true);
    await r2.cleanupParts();
    expect(await storage.objectExists(chunkPartObjectKey(objectKey, 0))).toBe(false);
    expect(await storage.objectExists(chunkPartObjectKey(objectKey, 1))).toBe(false);
    expect(await storage.objectExists(chunkPartObjectKey(objectKey, 2))).toBe(false);
  });

  it('rejects out-of-order final chunk when earlier parts are missing', async () => {
    const storage = makeStorage();
    const objectKey = 'workspaces/00000000-0000-4000-8000-000000000001/attachments/a1.xlsx';
    await expect(
      receiveOrAssembleChunk({
        storage,
        objectKey,
        declaredSize: 100,
        maxBytes: 1024,
        body: Buffer.alloc(20, 0x50),
        chunkMeta: { chunkIndex: 1, chunkTotal: 2, totalBytes: 100 },
      }),
    ).rejects.toThrow(/Upload part 1 of 2 is missing/);
  });
});
