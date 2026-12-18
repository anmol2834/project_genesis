/**
 * Upload path: short-lived private grant → bytes PUT to the API → finalize
 * against the stored object. The browser never gets storage credentials or
 * a bucket URL; the object key never contains the user's file name.
 *
 * Idempotency: the grant and finalize are keyed by the client's
 * idempotency key + a hash of the request. Same key + same payload returns
 * the same logical result; same key + different payload is a 409.
 * Identical bytes uploaded intentionally later get a NEW key and therefore a
 * new, independent source version.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import {
  DEFAULT_UPLOAD_CHUNK_BYTES,
  type UploadChunkMeta,
  receiveOrAssembleChunk,
} from '../../../infrastructure/storage/chunked-upload.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import {
  CATEGORY_FORMATS,
  type KnowledgeCategorySlug,
  PARSER_VERSION,
  type SourceFormat,
  type Visibility,
  formatFromFileName,
} from '../domain/categories.js';
import { audit, one, textArray, type Tx } from '../knowledge.db.js';
import { KnowledgeJobsService } from './knowledge-jobs.service.js';
import { looksLikeText } from '../parsing/text.js';

const GRANT_TTL_MINUTES = 15;

export interface UploadGrantInput {
  categorySlug: KnowledgeCategorySlug;
  fileName: string;
  sizeBytes: number;
  sha256?: string;
  visibility: Visibility;
  idempotencyKey: string;
  /** Upload a new version of an existing source instead of a new source. */
  sourceId?: string;
  tags?: string[];
}

interface UploadRow {
  id: string;
  workspace_id: string;
  created_by: string | null;
  category_slug: KnowledgeCategorySlug;
  file_name: string;
  format: SourceFormat;
  declared_size: string;
  declared_sha256: string | null;
  visibility: Visibility;
  max_bytes: string;
  object_key: string;
  status: 'granted' | 'received' | 'finalized' | 'rejected' | 'expired';
  received_size: string | null;
  received_sha256: string | null;
  idempotency_key: string;
  request_hash: string;
  source_id: string | null;
  source_version_id: string | null;
  import_id: string | null;
  tags: string[];
  failure_code: string | null;
  expires_at: string;
  /** Computed on the database clock (never compared with the app clock). */
  expired?: boolean;
}

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

/** Magic-byte check: the bytes must be what the extension claims. */
export function signatureMatches(format: SourceFormat, buffer: Buffer): boolean {
  const head = buffer.subarray(0, 8);
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isPdf = head.subarray(0, 5).toString('latin1') === '%PDF-';
  const isOle = head.subarray(0, 4).toString('hex') === 'd0cf11e0';
  switch (format) {
    case 'xlsx':
    case 'docx':
      return isZip;
    case 'pdf':
      return isPdf;
    case 'csv':
    case 'md':
    case 'txt': {
      if (isZip || isPdf || isOle) return false;
      return looksLikeText(buffer);
    }
  }
}

@Injectable()
export class KnowledgeUploadService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
  ) {}

  /** The limit the API will actually accept; the client shows it before any transfer. */
  limits() {
    return {
      maxBytes: this.maxBytes,
      recommendedChunkBytes: DEFAULT_UPLOAD_CHUNK_BYTES,
      maxRowsPerFile: this.config.get<number>('knowledge.maxRowsPerFile', 50_000),
      maxDocumentPages: this.config.get<number>('knowledge.maxDocumentPages', 400),
      acceptedFormats: CATEGORY_FORMATS,
      storageConfigured: this.storage.isConfigured,
    };
  }

  get maxBytes(): number {
    return this.config.get<number>('storage.uploadMaxBytes', 10 * 1024 * 1024);
  }

  async grant(workspaceId: string, userId: string, input: UploadGrantInput, requestId?: string) {
    if (!this.storage.isConfigured) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'storage_unavailable', 'File storage is not configured on this server.');
    }
    const rawExt = input.fileName.trim().split('.').pop()?.toLowerCase() ?? '';
    if (rawExt === 'xls' || rawExt === 'doc') {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'legacy_format_unsupported',
        `Legacy .${rawExt} files are not supported. Save the file as .${rawExt}x${rawExt === 'xls' ? ' or .csv' : ''} and upload it again.`,
      );
    }
    const format = formatFromFileName(input.fileName);
    if (!format || !CATEGORY_FORMATS[input.categorySlug].includes(format)) {
      throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'unsupported_format', `This category does not accept ${format ? `.${format}` : 'this'} files.`);
    }
    if (input.sizeBytes <= 0) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'empty_file', 'The file is empty.');
    if (input.sizeBytes > this.maxBytes) {
      throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'file_too_large', `Files up to ${Math.floor(this.maxBytes / 1024 / 1024)} MB are accepted.`);
    }
    const requestHash = sha256(
      JSON.stringify([input.categorySlug, input.fileName, input.sizeBytes, input.sha256 ?? null, input.visibility, input.sourceId ?? null, input.tags ?? []]),
    );

    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const existing = await this.byKey(tx, workspaceId, input.idempotencyKey);
        if (existing) {
          if (existing.request_hash !== requestHash) {
            throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This upload key was already used for a different file.');
          }
          return this.grantView(workspaceId, existing);
        }
        if (input.sourceId) {
          const source = await one<{ category_slug: string }>(
            tx,
            sql`SELECT category_slug FROM knowledge_sources WHERE workspace_id = ${workspaceId} AND id = ${input.sourceId} AND deleted_at IS NULL`,
          );
          if (!source || source.category_slug !== input.categorySlug) {
            throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'That source does not exist in this workspace.');
          }
        }
        const id = randomUUID();
        const objectKey = `workspaces/${workspaceId}/knowledge/uploads/${id}/original.${format}`;
        const row = await one<UploadRow>(
          tx,
          sql`INSERT INTO knowledge_uploads (id, workspace_id, created_by, category_slug, file_name, format, declared_size, declared_sha256,
                visibility, max_bytes, object_key, idempotency_key, request_hash, source_id, tags, expires_at)
              VALUES (${id}, ${workspaceId}, ${userId}, ${input.categorySlug}, ${input.fileName}, ${format}, ${input.sizeBytes},
                ${input.sha256?.toLowerCase() ?? null}, ${input.visibility}, ${this.maxBytes}, ${objectKey}, ${input.idempotencyKey},
                ${requestHash}, ${input.sourceId ?? null}, ${textArray((input.tags ?? []).slice(0, 12).map((t) => t.slice(0, 40)))},
                now() + make_interval(mins => ${GRANT_TTL_MINUTES}))
              RETURNING *`,
        );
        await audit(tx, { workspaceId, userId, action: 'knowledge.upload.granted', targetType: 'knowledge_upload', targetId: id, metadata: { format, sizeBytes: input.sizeBytes }, requestId });
        return this.grantView(workspaceId, row!);
      },
      { userId },
    );
  }

  private grantView(workspaceId: string, row: UploadRow) {
    return {
      uploadId: row.id,
      status: row.status,
      method: 'PUT' as const,
      uploadPath: `/v1/workspaces/${workspaceId}/knowledge/uploads/${row.id}/content`,
      contentType: 'application/octet-stream',
      maxBytes: Number(row.max_bytes),
      expiresAt: new Date(row.expires_at).toISOString(),
      sourceId: row.source_id,
      importId: row.import_id,
    };
  }

  private byKey(tx: Tx, workspaceId: string, key: string) {
    return one<UploadRow>(tx, sql`SELECT * FROM knowledge_uploads WHERE workspace_id = ${workspaceId} AND idempotency_key = ${key}`);
  }

  private async load(tx: Tx, workspaceId: string, uploadId: string, userId: string): Promise<UploadRow> {
    const row = await one<UploadRow>(
      tx,
      sql`SELECT *, expires_at < now() AS expired FROM knowledge_uploads WHERE workspace_id = ${workspaceId} AND id = ${uploadId} FOR UPDATE`,
    );
    // Only the member who requested the grant may use it.
    if (!row || row.created_by !== userId) throw apiError(HttpStatus.NOT_FOUND, 'upload_not_found', 'Upload not found.');
    return row;
  }

  async receive(
    workspaceId: string,
    userId: string,
    uploadId: string,
    body: unknown,
    chunkMeta: UploadChunkMeta | null = null,
  ) {
    if (!Buffer.isBuffer(body)) {
      throw apiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'invalid_body', 'Send the file bytes as application/octet-stream.');
    }
    const row = await this.database.withTenant(workspaceId, (tx) => this.load(tx, workspaceId, uploadId, userId), { userId });
    if (row.status === 'finalized') return { uploadId, status: row.status, receivedBytes: Number(row.received_size) };
    if (row.status !== 'granted' && row.status !== 'received') {
      throw apiError(HttpStatus.CONFLICT, 'upload_closed', 'This upload can no longer receive bytes.');
    }
    if (row.expired) {
      await this.reject(workspaceId, uploadId, 'expired');
      throw apiError(HttpStatus.GONE, 'upload_expired', 'This upload grant has expired. Start the upload again.');
    }
    const stage = await receiveOrAssembleChunk({
      storage: this.storage,
      objectKey: row.object_key,
      declaredSize: Number(row.declared_size),
      maxBytes: Number(row.max_bytes),
      body,
      chunkMeta,
    });
    if (!stage.complete) {
      return {
        uploadId,
        status: 'chunk_received' as const,
        chunkIndex: stage.chunkIndex,
        chunkTotal: stage.chunkTotal,
        receivedChunkBytes: stage.receivedChunkBytes,
      };
    }

    const fullBuffer = stage.buffer;
    try {
      const checks: Array<[boolean, string, string]> = [
        [fullBuffer.length === Number(row.declared_size), 'size_mismatch', 'The received file size does not match the declared size.'],
        [fullBuffer.length <= Number(row.max_bytes), 'file_too_large', 'The file is larger than the accepted limit.'],
        [!row.declared_sha256 || sha256(fullBuffer) === row.declared_sha256, 'checksum_mismatch', 'The file checksum does not match.'],
        [signatureMatches(row.format, fullBuffer), 'signature_mismatch', `The file content is not a valid .${row.format} file.`],
      ];
      for (const [ok, code, message] of checks) {
        if (!ok) {
          await this.reject(workspaceId, uploadId, code);
          throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, code, message);
        }
      }
      await this.storage.putObject(row.object_key, fullBuffer, 'application/octet-stream');
      await this.database.withTenant(
        workspaceId,
        (tx) =>
          tx.execute(sql`UPDATE knowledge_uploads SET status = 'received', received_size = ${fullBuffer.length}, received_sha256 = ${sha256(fullBuffer)}, updated_at = now()
                         WHERE workspace_id = ${workspaceId} AND id = ${uploadId} AND status IN ('granted','received')`),
        { userId },
      );
      return { uploadId, status: 'received' as const, receivedBytes: fullBuffer.length };
    } finally {
      await stage.cleanupParts().catch(() => undefined);
    }
  }

  private async reject(workspaceId: string, uploadId: string, code: string) {
    await this.database.withTenant(workspaceId, (tx) =>
      tx.execute(sql`UPDATE knowledge_uploads SET status = ${code === 'expired' ? 'expired' : 'rejected'}, failure_code = ${code}, updated_at = now()
                     WHERE workspace_id = ${workspaceId} AND id = ${uploadId} AND status IN ('granted','received')`),
    );
  }

  /**
   * Verifies the STORED object (not the request) and creates the immutable
   * source version, the import and its parse job in one transaction.
   */
  async finalize(workspaceId: string, userId: string, uploadId: string, requestId?: string) {
    const pre = await this.database.withTenant(workspaceId, (tx) => this.load(tx, workspaceId, uploadId, userId), { userId });
    if (pre.status === 'finalized') return this.finalizeView(pre);
    if (pre.status !== 'received') throw apiError(HttpStatus.CONFLICT, 'upload_incomplete', 'Upload the file bytes before finalizing.');

    const stored = await this.storage.getObjectBuffer(pre.object_key).catch(() => null);
    if (!stored || stored.length !== Number(pre.received_size) || sha256(stored) !== pre.received_sha256) {
      await this.reject(workspaceId, uploadId, 'object_mismatch');
      // A rejected upload is never parsed: its bytes are not kept.
      await this.storage.deleteObject(pre.object_key).catch(() => undefined);
      throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'object_mismatch', 'The stored file does not match what was uploaded. Upload it again.');
    }

    const result = await this.database.withTenant(
      workspaceId,
      async (tx) => {
        const row = await this.load(tx, workspaceId, uploadId, userId);
        if (row.status === 'finalized') return this.finalizeView(row);
        const ws = await one<{ business_type: string | null }>(tx, sql`SELECT business_type FROM workspaces WHERE id = ${workspaceId}`);
        let sourceId = row.source_id;
        if (!sourceId) {
          // Re-uploading a file with the same name in the same workspace and
          // category creates a new version of that source instead of spawning
          // a duplicate source whose rows would be skipped as owned elsewhere.
          const existingSource = await one<{ id: string }>(
            tx,
            sql`SELECT id FROM knowledge_sources
                WHERE workspace_id = ${workspaceId}
                  AND category_slug = ${row.category_slug}
                  AND source_kind = 'file'
                  AND deleted_at IS NULL
                  AND lower(btrim(display_name)) = lower(btrim(${row.file_name}))
                ORDER BY (active_version_id IS NOT NULL) DESC, updated_at DESC, created_at DESC
                LIMIT 1
                FOR UPDATE`,
          );
          if (existingSource) {
            sourceId = existingSource.id;
          } else {
            const created = await one<{ id: string }>(
              tx,
              sql`INSERT INTO knowledge_sources (workspace_id, category_slug, display_name, source_kind, visibility, business_type, created_by, tags)
                  VALUES (${workspaceId}, ${row.category_slug}, ${row.file_name}, 'file', ${row.visibility}, ${ws?.business_type ?? null}, ${userId}, ${textArray(row.tags ?? [])})
                  RETURNING id`,
            );
            sourceId = created!.id;
          }
        }
        const source = await one<{ latest_version_number: number; deleted_at: string | null }>(
          tx,
          // A published source keeps the visibility of its live version until the new one is published.
          sql`UPDATE knowledge_sources SET latest_version_number = latest_version_number + 1, updated_at = now(),
                visibility = CASE WHEN active_version_id IS NULL THEN ${row.visibility} ELSE visibility END,
                tags = CASE
                  WHEN cardinality(${textArray(row.tags ?? [])}) > 0 THEN ARRAY(SELECT DISTINCT t FROM unnest(tags || ${textArray(row.tags ?? [])}) AS t)
                  ELSE tags
                END
              WHERE workspace_id = ${workspaceId} AND id = ${sourceId} AND deleted_at IS NULL
              RETURNING latest_version_number, deleted_at`,
        );
        if (!source) throw apiError(HttpStatus.NOT_FOUND, 'source_not_found', 'That source was deleted.');
        const version = await one<{ id: string }>(
          tx,
          sql`INSERT INTO knowledge_source_versions (workspace_id, source_id, version_number, format, original_file_name, content_type,
                object_key, size_bytes, sha256, visibility, uploaded_by, idempotency_key, request_hash, status)
              VALUES (${workspaceId}, ${sourceId}, ${source.latest_version_number}, ${row.format}, ${row.file_name}, 'application/octet-stream',
                ${row.object_key}, ${row.received_size}, ${row.received_sha256}, ${row.visibility}, ${userId}, ${`upload:${row.idempotency_key}`},
                ${row.request_hash}, 'processing')
              RETURNING id`,
        );
        const imp = await one<{ id: string }>(
          tx,
          sql`INSERT INTO knowledge_imports (workspace_id, source_id, source_version_id, category_slug, business_type, parser_version, created_by)
              VALUES (${workspaceId}, ${sourceId}, ${version!.id}, ${row.category_slug}, ${ws?.business_type ?? null}, ${PARSER_VERSION}, ${userId})
              RETURNING id`,
        );
        await this.jobs.enqueue(tx, { workspaceId, kind: 'parse_import', refId: imp!.id, dedupeKey: `parse:${imp!.id}` });
        const updated = await one<UploadRow>(
          tx,
          sql`UPDATE knowledge_uploads SET status = 'finalized', source_id = ${sourceId}, source_version_id = ${version!.id}, import_id = ${imp!.id}, updated_at = now()
              WHERE workspace_id = ${workspaceId} AND id = ${uploadId} RETURNING *`,
        );
        await audit(tx, {
          workspaceId,
          userId,
          action: 'knowledge.source_version.created',
          targetType: 'knowledge_source_version',
          targetId: version!.id,
          metadata: { sourceId, importId: imp!.id, format: row.format, sizeBytes: Number(row.received_size) },
          requestId,
        });
        return this.finalizeView(updated!);
      },
      { userId },
    );
    this.jobs.wake();
    return result;
  }

  private finalizeView(row: UploadRow) {
    return { uploadId: row.id, status: row.status, sourceId: row.source_id!, sourceVersionId: row.source_version_id!, importId: row.import_id! };
  }
}
