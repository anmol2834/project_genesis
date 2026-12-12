import { registerAs } from '@nestjs/config';

export const storageConfig = registerAs('storage', () => ({
  region: process.env.S3_REGION ?? 'us-east-1',
  endpoint: process.env.S3_ENDPOINT,
  publicSigningEndpoint:
    process.env.S3_PUBLIC_SIGNING_ENDPOINT ?? process.env.S3_ENDPOINT,
  bucket: process.env.S3_BUCKET ?? 'proxipilot-dev-private',
  forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') === 'true',
  localAccessKeyId: process.env.S3_LOCAL_ACCESS_KEY_ID,
  localSecretAccessKey: process.env.S3_LOCAL_SECRET_ACCESS_KEY,
  uploadMaxBytes: Number(process.env.UPLOAD_MAX_BYTES ?? 10_485_760),
  driver: (process.env.STORAGE_DRIVER ?? 's3') as 's3' | 'filesystem',
  filesystemRoot: process.env.STORAGE_FILESYSTEM_ROOT,
}));
