/**
 * Private, tenant-scoped seller brand logo upload & resolution service (Section 6).
 *
 * Security & durability guarantees:
 *  - Validates byte limit (<= 2 MB) and decoded pixel bounds (<= 2048x2048).
 *  - Rejects SVG, HTML, remote URLs, and non-raster/active formats strictly via
 *    magic-byte inspection + Sharp decode.
 *  - Re-encodes every uploaded logo via Sharp (auto-orient, strip EXIF/ICC/metadata,
 *    constrain to max 600x240 preserving aspect ratio & transparency).
 *  - Stores immutable content-addressed bytes in private StorageService and records
 *    immutable sha256/dimensions in `workspace_brand_assets` under tenant RLS.
 *  - Replacing a logo never mutates an older draft PDF's stored asset hash or bytes.
 *  - Distinguishes transient storage read failures from confirmed logo absence.
 */
import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import { audit, one } from '../../knowledge/knowledge.db.js';
import type { QuoteSellerLogo } from '../templates/quote-document.model.js';

const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_DECODED_DIMENSION = 2048;
const NORMALIZED_MAX_WIDTH = 600;
const NORMALIZED_MAX_HEIGHT = 240;
const SIGNATURE_MAX_WIDTH = 420;
const SIGNATURE_MAX_HEIGHT = 140;
const SIGNATURE_AUDIT_ACTION = 'workspace.brand_signature.updated';
const SIGNATURE_TARGET_TYPE = 'workspace_brand_signature';

export interface BrandLogoMetadata {
  id: string;
  sha256: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  sizeBytes: number;
  widthPx: number;
  heightPx: number;
  createdAt: string;
  dataUri?: string;
}

export type ActiveLogoResolution =
  | { status: 'present'; metadata: BrandLogoMetadata; logo: QuoteSellerLogo }
  | { status: 'absent' }
  | { status: 'transient_error'; message: string; metadata: BrandLogoMetadata };

function detectSafeRasterMagic(buf: Buffer): 'png' | 'jpeg' | 'webp' | null {
  if (buf.length < 12) return null;
  // Reject SVG / XML / HTML explicitly
  const headText = buf.subarray(0, 128).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.startsWith('<!doctype') || headText.startsWith('<html')) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

@Injectable()
export class BrandAssetsService {
  private readonly logger = new Logger(BrandAssetsService.name);
  private readonly logoCache = new Map<string, { expiresAt: number; value: ActiveLogoResolution }>();
  private readonly signatureCache = new Map<string, { expiresAt: number; value: ActiveLogoResolution }>();
  private static readonly CACHE_TTL_MS = 60_000;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  private invalidateWorkspaceCache(ws: string): void {
    const prefix = `${ws}:`;
    for (const key of this.logoCache.keys()) {
      if (key.startsWith(prefix)) this.logoCache.delete(key);
    }
    this.signatureCache.delete(ws);
  }

  async uploadSellerLogo(
    ws: string,
    userId: string,
    rawBuffer: Buffer,
    requestId?: string,
  ): Promise<BrandLogoMetadata> {
    if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, 'empty_logo_upload', 'Logo image file is empty.');
    }
    if (rawBuffer.length > MAX_LOGO_BYTES) {
      throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'logo_too_large', 'Logo file must be 2 MB or smaller.');
    }

    const magic = detectSafeRasterMagic(rawBuffer);
    if (!magic) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'unsupported_logo_format',
        'Only PNG, JPEG, or WebP raster images are permitted for company logos (SVG, HTML, and remote URLs are rejected).',
      );
    }

    let decodedInfo: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
    try {
      decodedInfo = await sharp(rawBuffer, { limitInputPixels: MAX_DECODED_DIMENSION * MAX_DECODED_DIMENSION }).metadata();
    } catch {
      throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'corrupt_logo_image', 'Could not decode uploaded logo image.');
    }

    if (
      !decodedInfo.width ||
      !decodedInfo.height ||
      decodedInfo.width > MAX_DECODED_DIMENSION ||
      decodedInfo.height > MAX_DECODED_DIMENSION
    ) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'logo_dimensions_exceeded',
        `Logo dimensions must be at most ${MAX_DECODED_DIMENSION}×${MAX_DECODED_DIMENSION} pixels.`,
      );
    }

    // Re-encode safely: auto-orient EXIF, strip ALL metadata, preserve aspect ratio & alpha transparency
    const pipeline = sharp(rawBuffer)
      .rotate()
      .resize({
        width: NORMALIZED_MAX_WIDTH,
        height: NORMALIZED_MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      });

    let sanitizedBuf: Buffer;
    let contentType: 'image/png' | 'image/jpeg' | 'image/webp';
    let ext: string;

    if (magic === 'jpeg' && !decodedInfo.hasAlpha) {
      sanitizedBuf = await pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      contentType = 'image/jpeg';
      ext = 'jpg';
    } else if (magic === 'webp') {
      sanitizedBuf = await pipeline.webp({ quality: 90 }).toBuffer();
      contentType = 'image/webp';
      ext = 'webp';
    } else {
      sanitizedBuf = await pipeline.png({ compressionLevel: 9 }).toBuffer();
      contentType = 'image/png';
      ext = 'png';
    }

    const finalMeta = await sharp(sanitizedBuf).metadata();
    const widthPx = finalMeta.width ?? decodedInfo.width;
    const heightPx = finalMeta.height ?? decodedInfo.height;
    const sha256 = createHash('sha256').update(sanitizedBuf).digest('hex');
    const objectKey = `workspaces/${ws}/brand/logos/${sha256}.${ext}`;

    await this.storage.putObject(objectKey, sanitizedBuf, contentType);

    return this.database.withTenant(
      ws,
      async (tx) => {
        // Deactivate previous active seller logo (immutable bytes & row remain for older draft snapshots!)
        await tx.execute(sql`
          UPDATE workspace_brand_assets
          SET is_active = false
          WHERE workspace_id = ${ws} AND asset_kind = 'seller_logo' AND is_active = true`);

        const inserted = await one<{
          id: string;
          sha256: string;
          content_type: 'image/png' | 'image/jpeg' | 'image/webp';
          size_bytes: number;
          width_px: number;
          height_px: number;
          created_at: string;
        }>(
          tx,
          sql`INSERT INTO workspace_brand_assets (
                workspace_id, asset_kind, object_key, sha256, content_type,
                size_bytes, width_px, height_px, is_active, uploaded_by
              ) VALUES (
                ${ws}, 'seller_logo', ${objectKey}, ${sha256}, ${contentType},
                ${sanitizedBuf.length}, ${widthPx}, ${heightPx}, true, ${userId}
              )
              RETURNING id, sha256, content_type, size_bytes, width_px, height_px, created_at`,
        );

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'workspace.brand_logo.uploaded',
          targetType: 'workspace_brand_asset',
          targetId: inserted!.id,
          metadata: { sha256, contentType, sizeBytes: sanitizedBuf.length, widthPx, heightPx },
          requestId,
        });

        const meta: BrandLogoMetadata = {
          id: inserted!.id,
          sha256: inserted!.sha256,
          contentType: inserted!.content_type,
          sizeBytes: inserted!.size_bytes,
          widthPx: inserted!.width_px,
          heightPx: inserted!.height_px,
          createdAt: inserted!.created_at,
          dataUri: `data:${contentType};base64,${sanitizedBuf.toString('base64')}`,
        };
        this.invalidateWorkspaceCache(ws);
        return meta;
      },
      { userId },
    );
  }

  async removeActiveSellerLogo(ws: string, userId: string, requestId?: string): Promise<{ removed: boolean }> {
    return this.database.withTenant(
      ws,
      async (tx) => {
        const current = await one<{ id: string }>(
          tx,
          sql`UPDATE workspace_brand_assets
              SET is_active = false, deleted_at = now()
              WHERE workspace_id = ${ws} AND asset_kind = 'seller_logo' AND is_active = true
              RETURNING id`,
        );
        if (current) {
          await audit(tx, {
            workspaceId: ws,
            userId,
            action: 'workspace.brand_logo.removed',
            targetType: 'workspace_brand_asset',
            targetId: current.id,
            metadata: {},
            requestId,
          });
        }
        this.invalidateWorkspaceCache(ws);
        return { removed: Boolean(current) };
      },
      { userId },
    );
  }

  async resolveSellerLogo(ws: string, assetId?: string | null): Promise<ActiveLogoResolution> {
    const useCache = !process.env.VITEST && process.env.NODE_ENV !== 'test';
    const cacheKey = `${ws}:${assetId ?? 'active'}`;
    if (useCache) {
      const hit = this.logoCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }

    const row = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        object_key: string;
        sha256: string;
        content_type: 'image/png' | 'image/jpeg' | 'image/webp';
        size_bytes: number;
        width_px: number;
        height_px: number;
        created_at: string;
      }>(
        tx,
        assetId
          ? sql`SELECT id, object_key, sha256, content_type, size_bytes, width_px, height_px, created_at
                FROM workspace_brand_assets
                WHERE workspace_id = ${ws} AND id = ${assetId} AND asset_kind = 'seller_logo'`
          : sql`SELECT id, object_key, sha256, content_type, size_bytes, width_px, height_px, created_at
                FROM workspace_brand_assets
                WHERE workspace_id = ${ws} AND asset_kind = 'seller_logo' AND is_active = true AND deleted_at IS NULL
                ORDER BY created_at DESC
                LIMIT 1`,
      ),
    );

    if (!row) {
      const absent: ActiveLogoResolution = { status: 'absent' };
      if (useCache) {
        if (this.logoCache.size > 250) this.logoCache.clear();
        this.logoCache.set(cacheKey, { expiresAt: Date.now() + BrandAssetsService.CACHE_TTL_MS, value: absent });
      }
      return absent;
    }

    const metadata: BrandLogoMetadata = {
      id: row.id,
      sha256: row.sha256,
      contentType: row.content_type,
      sizeBytes: row.size_bytes,
      widthPx: row.width_px,
      heightPx: row.height_px,
      createdAt: row.created_at,
    };

    try {
      const bytes = await this.storage.getObjectBuffer(row.object_key);
      const dataUri = `data:${row.content_type};base64,${bytes.toString('base64')}`;
      const present: ActiveLogoResolution = {
        status: 'present',
        metadata,
        logo: {
          assetId: row.id,
          sha256: row.sha256,
          contentType: row.content_type,
          dataUri,
          widthPx: row.width_px,
          heightPx: row.height_px,
        },
      };
      if (useCache) {
        if (this.logoCache.size > 250) this.logoCache.clear();
        this.logoCache.set(cacheKey, { expiresAt: Date.now() + BrandAssetsService.CACHE_TTL_MS, value: present });
      }
      return present;
    } catch (err) {
      this.logger.warn(
        { assetId: row.id, err: err instanceof Error ? err.message : 'unknown' },
        'Transient failure reading active seller logo bytes',
      );
      return {
        status: 'transient_error',
        message: 'Company logo could not be loaded right now. You can retry or continue with a clean typographic header.',
        metadata,
      };
    }
  }

  /* ------------------ Authorized Signature / E-Sign Asset ---------------- */

  async uploadSellerSignature(
    ws: string,
    userId: string,
    rawBuffer: Buffer,
    requestId?: string,
  ): Promise<BrandLogoMetadata> {
    if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, 'empty_signature_upload', 'Signature image file is empty.');
    }
    if (rawBuffer.length > MAX_LOGO_BYTES) {
      throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'signature_too_large', 'Signature image must be 2 MB or smaller.');
    }

    const magic = detectSafeRasterMagic(rawBuffer);
    if (!magic) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'unsupported_signature_format',
        'Only PNG, JPEG, or WebP raster images are permitted for authorized signatures.',
      );
    }

    let decodedInfo: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
    try {
      decodedInfo = await sharp(rawBuffer, {
        limitInputPixels: MAX_DECODED_DIMENSION * MAX_DECODED_DIMENSION,
      }).metadata();
    } catch {
      throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'corrupt_signature_image', 'Could not decode uploaded signature image.');
    }

    if (
      !decodedInfo.width ||
      !decodedInfo.height ||
      decodedInfo.width > MAX_DECODED_DIMENSION ||
      decodedInfo.height > MAX_DECODED_DIMENSION
    ) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'signature_dimensions_exceeded',
        `Signature dimensions must be at most ${MAX_DECODED_DIMENSION}×${MAX_DECODED_DIMENSION} pixels.`,
      );
    }

    const pipeline = sharp(rawBuffer)
      .rotate()
      .resize({
        width: SIGNATURE_MAX_WIDTH,
        height: SIGNATURE_MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      });

    let sanitizedBuf: Buffer;
    let contentType: 'image/png' | 'image/jpeg' | 'image/webp';
    let ext: string;

    if (magic === 'jpeg' && !decodedInfo.hasAlpha) {
      sanitizedBuf = await pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      contentType = 'image/jpeg';
      ext = 'jpg';
    } else if (magic === 'webp') {
      sanitizedBuf = await pipeline.webp({ quality: 90 }).toBuffer();
      contentType = 'image/webp';
      ext = 'webp';
    } else {
      sanitizedBuf = await pipeline.png({ compressionLevel: 9 }).toBuffer();
      contentType = 'image/png';
      ext = 'png';
    }

    const finalMeta = await sharp(sanitizedBuf).metadata();
    const widthPx = finalMeta.width ?? decodedInfo.width;
    const heightPx = finalMeta.height ?? decodedInfo.height;
    const sha256 = createHash('sha256').update(sanitizedBuf).digest('hex');
    const objectKey = `workspaces/${ws}/brand/signatures/${sha256}.${ext}`;
    const createdAt = new Date().toISOString();
    const dataUri = `data:${contentType};base64,${sanitizedBuf.toString('base64')}`;

    await this.storage.putObject(objectKey, sanitizedBuf, contentType);

    const meta: BrandLogoMetadata = {
      id: sha256.slice(0, 32),
      sha256,
      contentType,
      sizeBytes: sanitizedBuf.length,
      widthPx,
      heightPx,
      createdAt,
      dataUri,
    };

    await this.database.withTenant(
      ws,
      async (tx) => {
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: SIGNATURE_AUDIT_ACTION,
          targetType: SIGNATURE_TARGET_TYPE,
          targetId: ws,
          metadata: {
            active: true,
            objectKey,
            id: meta.id,
            sha256: meta.sha256,
            contentType: meta.contentType,
            sizeBytes: meta.sizeBytes,
            widthPx: meta.widthPx,
            heightPx: meta.heightPx,
            createdAt: meta.createdAt,
            // Persist compact inline dataUri fallback for zero-latency reads across restarts
            ...(dataUri.length <= 120_000 ? { inlineDataUri: dataUri } : {}),
          },
          requestId,
        });
      },
      { userId },
    );

    this.signatureCache.delete(ws);
    return meta;
  }

  async removeActiveSellerSignature(ws: string, userId: string, requestId?: string): Promise<{ removed: boolean }> {
    await this.database.withTenant(
      ws,
      async (tx) => {
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: SIGNATURE_AUDIT_ACTION,
          targetType: SIGNATURE_TARGET_TYPE,
          targetId: ws,
          metadata: { active: false },
          requestId,
        });
      },
      { userId },
    );
    this.signatureCache.delete(ws);
    return { removed: true };
  }

  async resolveSellerSignature(ws: string): Promise<ActiveLogoResolution> {
    const useCache = !process.env.VITEST && process.env.NODE_ENV !== 'test';
    if (useCache) {
      const hit = this.signatureCache.get(ws);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
    }

    const row = await this.database.withTenant(ws, (tx) =>
      one<{ metadata: Record<string, unknown> | null; created_at: string }>(
        tx,
        sql`SELECT metadata, created_at
            FROM audit_events
            WHERE workspace_id = ${ws}
              AND action = ${SIGNATURE_AUDIT_ACTION}
              AND target_type = ${SIGNATURE_TARGET_TYPE}
            ORDER BY created_at DESC
            LIMIT 1`,
      ),
    );

    const rawMeta = row?.metadata;
    let metaObj: Record<string, unknown> | null = null;
    if (typeof rawMeta === 'string') {
      try {
        metaObj = JSON.parse(rawMeta) as Record<string, unknown>;
      } catch {
        metaObj = null;
      }
    } else if (rawMeta && typeof rawMeta === 'object') {
      metaObj = rawMeta;
    }

    if (!metaObj || metaObj.active !== true || (typeof metaObj.objectKey !== 'string' && typeof metaObj.inlineDataUri !== 'string')) {
      const absent: ActiveLogoResolution = { status: 'absent' };
      if (useCache) {
        if (this.signatureCache.size > 250) this.signatureCache.clear();
        this.signatureCache.set(ws, { expiresAt: Date.now() + BrandAssetsService.CACHE_TTL_MS, value: absent });
      }
      return absent;
    }

    const contentType =
      metaObj.contentType === 'image/jpeg' || metaObj.contentType === 'image/webp'
        ? metaObj.contentType
        : 'image/png';
    const metadata: BrandLogoMetadata = {
      id: typeof metaObj.id === 'string' ? metaObj.id : 'sig',
      sha256: typeof metaObj.sha256 === 'string' ? metaObj.sha256 : '',
      contentType,
      sizeBytes: Number(metaObj.sizeBytes) || 0,
      widthPx: Number(metaObj.widthPx) || 200,
      heightPx: Number(metaObj.heightPx) || 60,
      createdAt: typeof metaObj.createdAt === 'string' ? metaObj.createdAt : row!.created_at,
    };

    try {
      let dataUri: string | null =
        typeof metaObj.inlineDataUri === 'string' && metaObj.inlineDataUri.startsWith('data:image/')
          ? metaObj.inlineDataUri
          : null;
      if (!dataUri && typeof metaObj.objectKey === 'string') {
        const bytes = await this.storage.getObjectBuffer(metaObj.objectKey);
        dataUri = `data:${contentType};base64,${bytes.toString('base64')}`;
      }
      if (!dataUri) {
        return { status: 'absent' };
      }
      const present: ActiveLogoResolution = {
        status: 'present',
        metadata,
        logo: {
          assetId: metadata.id,
          sha256: metadata.sha256,
          contentType,
          dataUri,
          widthPx: metadata.widthPx,
          heightPx: metadata.heightPx,
        },
      };
      if (useCache) {
        if (this.signatureCache.size > 250) this.signatureCache.clear();
        this.signatureCache.set(ws, { expiresAt: Date.now() + BrandAssetsService.CACHE_TTL_MS, value: present });
      }
      return present;
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : 'unknown' },
        'Transient failure reading active seller signature bytes',
      );
      return {
        status: 'transient_error',
        message: 'Authorized signature could not be loaded right now.',
        metadata,
      };
    }
  }
}
