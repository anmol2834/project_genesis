import { registerAs } from '@nestjs/config';

/**
 * TRUST_PROXY: `false`, a hop count (`1`), or an address/CIDR list
 * (`loopback`, `10.0.0.0/8,127.0.0.1`). `true` (trust every hop) is accepted
 * only outside production.
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = (raw ?? 'loopback').trim();
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

export const appConfig = registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  name: process.env.APP_NAME ?? 'proxipilot-api',
  host: process.env.HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 4000),
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:3000',
  apiPublicOrigin: process.env.API_PUBLIC_ORIGIN ?? 'http://localhost:4000',
  globalPrefix: process.env.GLOBAL_PREFIX ?? 'api',
  apiDefaultVersion: process.env.API_DEFAULT_VERSION ?? '1',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  bodyLimitBytes: Number(process.env.BODY_LIMIT_BYTES ?? 1_048_576),
  multipartMaxFileSizeBytes: Number(
    process.env.MULTIPART_MAX_FILE_SIZE_BYTES ?? 10_485_760,
  ),
  multipartMaxFiles: Number(process.env.MULTIPART_MAX_FILES ?? 10),
  swaggerEnabled: (process.env.SWAGGER_ENABLED ?? 'true') === 'true',
  cookieSecret: process.env.COOKIE_SECRET,
  throttleTtlMs: Number(process.env.THROTTLE_TTL_MS ?? 60_000),
  throttleLimit: Number(process.env.THROTTLE_LIMIT ?? 100),
}));
