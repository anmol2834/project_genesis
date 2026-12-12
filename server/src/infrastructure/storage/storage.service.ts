import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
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
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, body, { mode: 0o600 });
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
