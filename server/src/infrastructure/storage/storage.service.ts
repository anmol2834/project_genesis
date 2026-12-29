import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { KeyedMutex, retryWithJitter } from '../../common/utils/resilience.js';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly fsWriteMutex = new KeyedMutex();
  private internalClient: S3Client | null = null;
  private signingClient: S3Client | null = null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  get bucket(): string {
    return this.configService.get<string>(
      'storage.bucket',
      'proxipilot-dev-private',
    );
  }

  get isConfigured(): boolean {
    return this.driver === 'filesystem' || this.bucket.trim().length > 0;
  }

  /** 's3' in every deployed environment; 'filesystem' for local development and tests. */
  get driver(): 's3' | 'filesystem' {
    return this.configService.get<'s3' | 'filesystem'>('storage.driver', 's3');
  }

  /** Private directory outside any web root; object keys are confined beneath it. */
  private filesystemPath(objectKey: string): string {
    const root = resolve(
      this.configService.get<string>('storage.filesystemRoot') ??
        resolve(process.cwd(), '.storage', 'private'),
    );
    if (!/^[A-Za-z0-9._/-]+$/.test(objectKey) || objectKey.includes('..')) {
      throw new Error('Invalid object key');
    }
    const full = resolve(root, objectKey);
    if (!full.startsWith(root + sep)) throw new Error('Invalid object key');
    return full;
  }

  private buildClient(endpoint?: string): S3Client {
    const region = this.configService.get<string>('storage.region', 'us-east-1');
    const forcePathStyle = this.configService.get<boolean>(
      'storage.forcePathStyle',
      true,
    );
    const accessKeyId = this.configService.get<string>(
      'storage.localAccessKeyId',
    );
    const secretAccessKey = this.configService.get<string>(
      'storage.localSecretAccessKey',
    );

    const config: S3ClientConfig = {
      region,
      forcePathStyle,
      maxAttempts: 3,
      ...(endpoint ? { endpoint } : {}),
    };

    // Only set explicit static credentials when configured locally.
    // On AWS ECS/Fargate, omitting credentials delegates to the default IAM task role chain.
    if (accessKeyId && secretAccessKey) {
      config.credentials = { accessKeyId, secretAccessKey };
    }

    return new S3Client(config);
  }

  getInternalClient(): S3Client {
    if (!this.internalClient) {
      const endpoint = this.configService.get<string>('storage.endpoint');
      this.internalClient = this.buildClient(endpoint);
    }
    return this.internalClient;
  }

  getSigningClient(): S3Client {
    if (!this.signingClient) {
      const signingEndpoint =
        this.configService.get<string>('storage.publicSigningEndpoint') ??
        this.configService.get<string>('storage.endpoint');
      this.signingClient = this.buildClient(signingEndpoint);
    }
    return this.signingClient;
  }

  buildWorkspaceObjectKey(workspaceId: string, fileName: string): string {
    const sanitized = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    return `workspaces/${workspaceId}/uploads/${sanitized}`;
  }

  async createPresignedUploadUrl(
    objectKey: string,
    contentType: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ContentType: contentType,
    });
    return getSignedUrl(this.getSigningClient(), command, {
      expiresIn: expiresInSeconds,
    });
  }

  async createPresignedDownloadUrl(
    objectKey: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
    });
    return getSignedUrl(this.getSigningClient(), command, {
      expiresIn: expiresInSeconds,
    });
  }

  async putObject(
    objectKey: string,
    body: Buffer | Uint8Array | string,
    contentType: string,
  ): Promise<void> {
    if (this.driver === 'filesystem') {
      const path = this.filesystemPath(objectKey);
      await this.fsWriteMutex.runExclusive(path, async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        // Atomic write-then-rename eliminates partial/corrupted reads under concurrent readers/writers.
        // Serializing per path + retrying transient EPERM/EBUSY/EACCES makes atomic replace rock-solid on both Linux and Windows/NFS.
        const tmpPath = `${path}.tmp.${process.pid}.${randomUUID()}`;
        try {
          await writeFile(tmpPath, body, { mode: 0o600 });
          await retryWithJitter(() => rename(tmpPath, path), {
            maxAttempts: 6,
            baseDelayMs: 8,
            maxDelayMs: 80,
            shouldRetry: (err) => {
              const code = (err as { code?: string })?.code;
              return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
            },
          });
        } catch (err) {
          await rm(tmpPath, { force: true }).catch(() => undefined);
          throw err;
        }
      });
      return;
    }
    await this.getInternalClient().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async getObjectBuffer(objectKey: string): Promise<Buffer> {
    if (this.driver === 'filesystem') {
      return readFile(this.filesystemPath(objectKey));
    }
    const response = await this.getInternalClient().send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
    if (!response.Body) {
      throw new Error(`Empty response body for key ${objectKey}`);
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async objectExists(objectKey: string): Promise<boolean> {
    if (this.driver === 'filesystem') {
      return stat(this.filesystemPath(objectKey)).then(
        (info) => info.isFile(),
        () => false,
      );
    }
    try {
      await this.getInternalClient().send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  async deleteObject(objectKey: string): Promise<void> {
    if (this.driver === 'filesystem') {
      await rm(this.filesystemPath(objectKey), { force: true });
      return;
    }
    await this.getInternalClient().send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  private async countFilesRecursive(dir: string): Promise<number> {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      let total = 0;
      for (const entry of entries) {
        const next = resolve(dir, entry.name);
        if (entry.isDirectory()) total += await this.countFilesRecursive(next);
        else if (entry.isFile()) total += 1;
      }
      return total;
    } catch {
      return 0;
    }
  }

  /**
   * Deletes all objects belonging to a workspace from object storage (S3 or private
   * local filesystem), covering both the workspace prefix (`workspaces/<id>/`) and
   * any explicit keys collected from database records before the workspace row vanished.
   */
  async deleteWorkspaceData(
    workspaceId: string,
    explicitKeys: readonly string[] = [],
  ): Promise<{ deletedCount: number; failedKeys: string[] }> {
    const cleanExplicit = Array.from(
      new Set(
        explicitKeys
          .map((k) => k.trim())
          .filter((k) => k.length > 0 && !k.includes('..')),
      ),
    );
    const workspacePrefix = `workspaces/${workspaceId}/`;

    if (this.driver === 'filesystem') {
      const root = resolve(
        this.configService.get<string>('storage.filesystemRoot') ??
          resolve(process.cwd(), '.storage', 'private'),
      );
      const wsDir = resolve(root, 'workspaces', workspaceId);
      let deletedCount = 0;
      const failedKeys: string[] = [];

      if (wsDir.startsWith(root + sep)) {
        deletedCount += await this.countFilesRecursive(wsDir);
        try {
          await rm(wsDir, { recursive: true, force: true });
        } catch (error) {
          this.logger.warn(
            { err: error instanceof Error ? error.message : 'unknown', workspaceId },
            'Failed removing filesystem workspace directory',
          );
          failedKeys.push(workspacePrefix);
        }
      }

      for (const key of cleanExplicit) {
        if (key.startsWith(workspacePrefix)) continue;
        try {
          const path = this.filesystemPath(key);
          const existed = await stat(path).then(
            (s) => s.isFile(),
            () => false,
          );
          await rm(path, { force: true });
          if (existed) deletedCount += 1;
        } catch (error) {
          this.logger.warn(
            { err: error instanceof Error ? error.message : 'unknown', key },
            'Failed deleting explicit filesystem object',
          );
          failedKeys.push(key);
        }
      }

      return { deletedCount, failedKeys };
    }

    const client = this.getInternalClient();
    const keysToDelete = new Set<string>(cleanExplicit);
    let continuationToken: string | undefined;

    try {
      do {
        const listed = await client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: workspacePrefix,
            ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
          }),
        );
        for (const item of listed.Contents ?? []) {
          if (item.Key) keysToDelete.add(item.Key);
        }
        continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
      } while (continuationToken);
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : 'unknown', workspaceId },
        'Failed listing workspace S3 prefix for deletion; deleting explicit keys only',
      );
    }

    const allKeys = Array.from(keysToDelete);
    if (allKeys.length === 0) {
      return { deletedCount: 0, failedKeys: [] };
    }

    let deletedCount = 0;
    const failedKeys: string[] = [];
    for (let i = 0; i < allKeys.length; i += 1000) {
      const batch = allKeys.slice(i, i + 1000);
      try {
        const res = await client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: {
              Objects: batch.map((Key) => ({ Key })),
              Quiet: false,
            },
          }),
        );
        deletedCount += res.Deleted?.length ?? 0;
        for (const err of res.Errors ?? []) {
          if (err.Key) failedKeys.push(err.Key);
        }
      } catch (error) {
        this.logger.warn(
          { err: error instanceof Error ? error.message : 'unknown', workspaceId },
          'Failed batch deleting workspace S3 objects',
        );
        failedKeys.push(...batch);
      }
    }

    return { deletedCount, failedKeys };
  }

  async pingBucket(timeoutMs = 2000): Promise<void> {
    if (this.driver === 'filesystem') {
      const root = this.filesystemPath('readiness/.probe');
      await mkdir(dirname(root), { recursive: true, mode: 0o700 });
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.getInternalClient().send(
          new HeadBucketCommand({ Bucket: this.bucket }),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`S3 HeadBucket timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      this.logger.warn({ err: error }, 'Storage bucket readiness check failed');
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
