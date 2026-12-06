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
    return this.bucket.trim().length > 0;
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
    await this.getInternalClient().send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  async pingBucket(timeoutMs = 2000): Promise<void> {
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
