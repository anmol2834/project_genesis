/**
 * Private attachment upload lifecycle for workspace chat and RFQ files.
 *
 * Security & isolation:
 *  - Grant -> raw binary PUT -> finalize (verifies exact byte size, SHA-256,
 *    and magic bytes).
 *  - Stored under private workspace object keys (`workspaces/{ws}/attachments/{id}`).
 *  - Customer attachments NEVER enter company knowledge tables (`knowledge_sources` /
 *    `knowledge_entities`); they remain strictly in `conversation_attachments`.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import {
  type UploadChunkMeta,
  receiveOrAssembleChunk,
} from '../../../infrastructure/storage/chunked-upload.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import { formatFromFileName, type SourceFormat } from '../../knowledge/domain/categories.js';
import { audit, jsonb, one } from '../../knowledge/knowledge.db.js';
import { signatureMatches } from '../../knowledge/services/knowledge-upload.service.js';
import { assertConversationThreadAccess } from '../thread-access.js';

const GRANT_TTL_MINUTES = 15;
export const ATTACHMENT_FORMATS = ['xlsx', 'csv', 'pdf', 'docx', 'txt', 'md', 'jpg', 'jpeg', 'png'] as const;
export type AttachmentFormat = (typeof ATTACHMENT_FORMATS)[number];
const ALLOWED_ATTACHMENT_FORMATS = new Set<AttachmentFormat>(ATTACHMENT_FORMATS);
const LEGACY_CONVERTIBLE_FORMATS = new Set(['xls', 'doc']);
const MAX_IMAGE_DIMENSION = 12_000;

export function attachmentFormatFromFileName(fileName: string): AttachmentFormat | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  const ext = match?.[1]?.toLowerCase();
  if (!ext) return null;
  return (ATTACHMENT_FORMATS as readonly string[]).includes(ext) ? (ext as AttachmentFormat) : null;
}

export function validateImageBuffer(
  format: 'jpg' | 'jpeg' | 'png',
  buffer: Buffer,
): { valid: boolean; width?: number; height?: number; reason?: string } {
  if (format === 'png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.byteLength < 24 || !buffer.subarray(0, 8).equals(pngSig)) {
      return { valid: false, reason: 'Invalid PNG file signature.' };
    }
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      return { valid: false, reason: `PNG dimensions (${width}x${height}) are outside safe bounds.` };
    }
    return { valid: true, width, height };
  }
  // JPEG SOI marker FF D8 FF
  if (buffer.byteLength < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    return { valid: false, reason: 'Invalid JPEG file signature.' };
  }
  // Walk JPEG SOF markers to extract dimensions safely without pixel decode
  let offset = 2;
  while (offset + 4 < buffer.byteLength) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    const segLen = buffer.readUInt16BE(offset + 2);
    if (segLen < 2 || offset + 2 + segLen > buffer.byteLength) break;
    if (marker >= 0xc0 && marker <= 0xc3 && segLen >= 7) {
      const height = buffer.readUInt16BE(offset + 5);
      const width = buffer.readUInt16BE(offset + 7);
      if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        return { valid: false, reason: `JPEG dimensions (${width}x${height}) are outside safe bounds.` };
      }
      return { valid: true, width, height };
    }
    offset += 2 + segLen;
  }
  return { valid: true };
}

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

export interface AttachmentRecord {
  id: string;
  workspaceId: string;
  threadId: string | null;
  fileName: string;
  format: AttachmentFormat;
  contentType: string;
  objectKey: string;
  declaredSize: number;
  receivedSize: number | null;
  receivedSha256: string | null;
  status: 'granted' | 'received' | 'ready' | 'failed' | 'expired';
  parsedManifest: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

@Injectable()
export class ConversationAttachmentService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  get maxBytes(): number {
    return this.config.get<number>('storage.uploadMaxBytes', 10 * 1024 * 1024);
  }

  async grant(
    workspaceId: string,
    userId: string,
    input: {
      fileName: string;
      sizeBytes: number;
      contentType?: string;
      sha256?: string;
      threadId?: string | null;
      idempotencyKey: string;
    },
    requestId?: string,
    canViewAll = false,
  ) {
    if (!this.storage.isConfigured) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'storage_unavailable', 'Attachment storage is not configured.');
    }
    if (input.threadId) {
      await assertConversationThreadAccess(
        this.database,
        workspaceId,
        input.threadId,
        { userId, canViewAll },
        'write',
      );
    }
    const rawExt = /\.([A-Za-z0-9]+)$/.exec(input.fileName.trim())?.[1]?.toLowerCase() ?? '';
    if (LEGACY_CONVERTIBLE_FORMATS.has(rawExt)) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'legacy_format_conversion_required',
        `Legacy .${rawExt} files are not processed directly for security. Please export or save as .${rawExt === 'xls' ? 'xlsx' : 'docx'} (or .pdf) and upload again.`,
      );
    }
    const format = attachmentFormatFromFileName(input.fileName) ?? (formatFromFileName(input.fileName) as AttachmentFormat | null);
    if (!format || !ALLOWED_ATTACHMENT_FORMATS.has(format)) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'unsupported_attachment_format',
        `Unsupported attachment format. Accepted: ${[...ALLOWED_ATTACHMENT_FORMATS].join(', ')}.`,
      );
    }
    if (input.sizeBytes <= 0) {
      throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'empty_file', 'Attachment file is empty.');
    }
    if (input.sizeBytes > this.maxBytes) {
      throw apiError(
        HttpStatus.PAYLOAD_TOO_LARGE,
        'file_too_large',
        `Attachments up to ${Math.floor(this.maxBytes / 1024 / 1024)} MB are accepted.`,
      );
    }
    const requestHash = sha256(
      JSON.stringify([input.fileName, input.sizeBytes, input.sha256 ?? null, input.threadId ?? null]),
    );

    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const existing = await one<{
          id: string;
          uploaded_by: string | null;
          request_hash: string;
          status: string;
          file_name: string;
          format: string;
          expires_at: string;
        }>(
          tx,
          sql`SELECT id, uploaded_by, request_hash, status, file_name, format, expires_at
              FROM conversation_attachments
              WHERE workspace_id = ${workspaceId} AND idempotency_key = ${input.idempotencyKey}`,
        );
        if (existing) {
          if (existing.uploaded_by && existing.uploaded_by !== userId) {
            throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'Attachment upload key was reused by another user.');
          }
          if (existing.request_hash !== requestHash) {
            throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'Attachment upload key was reused with a different file.');
          }
          return {
            attachmentId: existing.id,
            status: existing.status,
            fileName: existing.file_name,
            format: existing.format,
            uploadPath: `/api/v1/workspaces/${workspaceId}/conversations/attachments/${existing.id}/content`,
            expiresAt: existing.expires_at,
          };
        }

        const id = randomUUID();
        const objectKey = `workspaces/${workspaceId}/attachments/${id}.${format}`;
        const row = await one<{ id: string; expires_at: string }>(
          tx,
          sql`INSERT INTO conversation_attachments (
                id, workspace_id, thread_id, uploaded_by, file_name, format, content_type, object_key,
                declared_size, declared_sha256, status, idempotency_key, request_hash, expires_at
              ) VALUES (
                ${id}, ${workspaceId}, ${input.threadId ?? null}, ${userId}, ${input.fileName}, ${format},
                ${input.contentType ?? 'application/octet-stream'}, ${objectKey}, ${input.sizeBytes},
                ${input.sha256?.toLowerCase() ?? null}, 'granted', ${input.idempotencyKey}, ${requestHash},
                now() + make_interval(mins => ${GRANT_TTL_MINUTES})
              ) RETURNING id, expires_at`,
        );
        await audit(tx, {
          workspaceId,
          userId,
          action: 'conversation.attachment.granted',
          targetType: 'conversation_attachment',
          targetId: row!.id,
          metadata: { format, sizeBytes: input.sizeBytes },
          requestId,
        });
        return {
          attachmentId: row!.id,
          status: 'granted',
          fileName: input.fileName,
          format,
          uploadPath: `/api/v1/workspaces/${workspaceId}/conversations/attachments/${row!.id}/content`,
          expiresAt: row!.expires_at,
        };
      },
      { userId },
    );
  }

  async uploadBytes(
    workspaceId: string,
    userId: string,
    attachmentId: string,
    buffer: Buffer,
    chunkMeta: UploadChunkMeta | null = null,
  ) {
    const row = await this.database.withTenant(workspaceId, (tx) =>
      one<{
        id: string;
        uploaded_by: string | null;
        format: AttachmentFormat;
        content_type: string;
        object_key: string;
        declared_size: string;
        declared_sha256: string | null;
        status: string;
        expired: boolean;
      }>(
        tx,
        sql`SELECT id, uploaded_by, format, content_type, object_key, declared_size::text, declared_sha256, status, (expires_at < now()) AS expired
            FROM conversation_attachments
            WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}`,
      ),
    );
    if (!row || (row.uploaded_by && row.uploaded_by !== userId)) {
      throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'Attachment grant not found.');
    }
    if (row.expired) throw apiError(HttpStatus.GONE, 'attachment_grant_expired', 'Attachment upload grant expired.');
    if (row.status !== 'granted' && row.status !== 'received') {
      throw apiError(HttpStatus.CONFLICT, 'attachment_already_finalized', `Attachment is already ${row.status}.`);
    }
    const stage = await receiveOrAssembleChunk({
      storage: this.storage,
      objectKey: row.object_key,
      declaredSize: Number(row.declared_size),
      maxBytes: this.maxBytes,
      body: buffer,
      chunkMeta,
    });
    if (!stage.complete) {
      return {
        attachmentId,
        status: 'chunk_received' as const,
        chunkIndex: stage.chunkIndex,
        chunkTotal: stage.chunkTotal,
        receivedChunkBytes: stage.receivedChunkBytes,
      };
    }

    const fullBuffer = stage.buffer;
    try {
      if (fullBuffer.byteLength <= 0 || fullBuffer.byteLength > this.maxBytes) {
        throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'invalid_file_size', 'Attachment size is outside allowed bounds.');
      }
      if (Number(row.declared_size) !== fullBuffer.byteLength) {
        throw apiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'size_mismatch',
          `Received ${fullBuffer.byteLength} bytes, expected ${row.declared_size} bytes.`,
        );
      }
      if (row.format === 'jpg' || row.format === 'jpeg' || row.format === 'png') {
        const imgCheck = validateImageBuffer(row.format, fullBuffer);
        if (!imgCheck.valid) {
          throw apiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'signature_mismatch',
            imgCheck.reason ?? `File bytes do not match declared .${row.format} image format.`,
          );
        }
      } else if (!signatureMatches(row.format, fullBuffer)) {
        throw apiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'signature_mismatch',
          `File bytes do not match declared .${row.format} format.`,
        );
      }
      const digest = sha256(fullBuffer);
      if (row.declared_sha256 && row.declared_sha256 !== digest) {
        throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'checksum_mismatch', 'Attachment SHA-256 does not match declared checksum.');
      }

      await this.storage.putObject(row.object_key, fullBuffer, row.content_type);

      await this.database.withTenant(
        workspaceId,
        (tx) =>
          tx.execute(sql`
            UPDATE conversation_attachments
            SET status = 'received', received_size = ${fullBuffer.byteLength}, received_sha256 = ${digest}, updated_at = now()
            WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}`),
        { userId },
      );

      return { attachmentId, status: 'received' as const, receivedSize: fullBuffer.byteLength, sha256: digest };
    } finally {
      await stage.cleanupParts().catch(() => undefined);
    }
  }

  async finalize(workspaceId: string, userId: string, attachmentId: string, requestId?: string): Promise<AttachmentRecord> {
    return this.database.withTenant(
      workspaceId,
      async (tx) => {
        const row = await one<{
          id: string;
          workspace_id: string;
          thread_id: string | null;
          uploaded_by: string | null;
          file_name: string;
          format: AttachmentFormat;
          content_type: string;
          object_key: string;
          declared_size: string;
          received_size: string | null;
          received_sha256: string | null;
          status: AttachmentRecord['status'];
          parsed_manifest: Record<string, unknown> | null;
          error_code: string | null;
          error_message: string | null;
          created_at: string;
        }>(
          tx,
          sql`SELECT id, workspace_id, thread_id, uploaded_by, file_name, format, content_type, object_key,
                     declared_size::text, received_size::text, received_sha256, status, parsed_manifest,
                     error_code, error_message, created_at
              FROM conversation_attachments
              WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}
              FOR UPDATE`,
        );
        if (!row || (row.uploaded_by && row.uploaded_by !== userId)) {
          throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'Attachment not found.');
        }
        if (row.status === 'ready') return this.toRecord(row);
        if (row.status !== 'received') {
          throw apiError(HttpStatus.CONFLICT, 'attachment_not_uploaded', 'Upload the attachment bytes before finalizing.');
        }
        const exists = await this.storage.objectExists(row.object_key);
        if (!exists) {
          throw apiError(HttpStatus.CONFLICT, 'attachment_missing_in_storage', 'Uploaded attachment bytes were not found.');
        }
        const updated = await one<typeof row>(
          tx,
          sql`UPDATE conversation_attachments SET status = 'ready', updated_at = now()
              WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}
              RETURNING id, workspace_id, thread_id, file_name, format, content_type, object_key,
                        declared_size::text, received_size::text, received_sha256, status, parsed_manifest,
                        error_code, error_message, created_at`,
        );
        await audit(tx, {
          workspaceId,
          userId,
          action: 'conversation.attachment.finalized',
          targetType: 'conversation_attachment',
          targetId: attachmentId,
          metadata: { fileName: row.file_name, format: row.format, bytes: Number(row.received_size ?? row.declared_size) },
          requestId,
        });
        return this.toRecord(updated!);
      },
      { userId },
    );
  }

  async getAuthorizedAttachment(workspaceId: string, attachmentId: string): Promise<AttachmentRecord | null> {
    const row = await this.database.withTenant(workspaceId, (tx) =>
      one<{
        id: string;
        workspace_id: string;
        thread_id: string | null;
        file_name: string;
        format: AttachmentFormat;
        content_type: string;
        object_key: string;
        declared_size: string;
        received_size: string | null;
        received_sha256: string | null;
        status: AttachmentRecord['status'];
        parsed_manifest: Record<string, unknown> | null;
        error_code: string | null;
        error_message: string | null;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, workspace_id, thread_id, file_name, format, content_type, object_key,
                   declared_size::text, received_size::text, received_sha256, status, parsed_manifest,
                   error_code, error_message, created_at
            FROM conversation_attachments
            WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}`,
      ),
    );
    return row ? this.toRecord(row) : null;
  }

  async readAttachmentBytes(workspaceId: string, attachmentId: string): Promise<{ record: AttachmentRecord; buffer: Buffer }> {
    const record = await this.getAuthorizedAttachment(workspaceId, attachmentId);
    if (!record) throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'Attachment not found in this workspace.');
    if (record.status !== 'ready') {
      throw apiError(HttpStatus.CONFLICT, 'attachment_not_ready', `Attachment is ${record.status}, not ready.`);
    }
    const buffer = await this.storage.getObjectBuffer(record.objectKey);
    return { record, buffer };
  }

  async saveParsedManifest(workspaceId: string, attachmentId: string, manifest: Record<string, unknown>): Promise<void> {
    await this.database.withTenant(workspaceId, (tx) =>
      tx.execute(sql`
        UPDATE conversation_attachments SET parsed_manifest = ${jsonb(manifest)}, updated_at = now()
        WHERE workspace_id = ${workspaceId} AND id = ${attachmentId}`),
    );
  }

  private toRecord(row: {
    id: string;
    workspace_id: string;
    thread_id: string | null;
    file_name: string;
    format: AttachmentFormat;
    content_type: string;
    object_key: string;
    declared_size: string;
    received_size: string | null;
    received_sha256: string | null;
    status: AttachmentRecord['status'];
    parsed_manifest: Record<string, unknown> | null;
    error_code: string | null;
    error_message: string | null;
    created_at: string;
  }): AttachmentRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      threadId: row.thread_id,
      fileName: row.file_name,
      format: row.format,
      contentType: row.content_type,
      objectKey: row.object_key,
      declaredSize: Number(row.declared_size),
      receivedSize: row.received_size ? Number(row.received_size) : null,
      receivedSha256: row.received_sha256,
      status: row.status,
      parsedManifest: row.parsed_manifest,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      createdAt: row.created_at,
    };
  }
}
