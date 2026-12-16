import { z } from 'zod';

const optionalString = z.string().optional();

const PLACEHOLDER_RE = /^(REPLACE_ME|GENERATE_A_RANDOM)/i;
const DEV_CREDENTIAL_MARKERS = [
  'local_app_password',
  'local_migration_password',
  'local_redis_password',
  'local_proxipilot_storage_password',
];

function tryUrl(value?: string): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isPlaceholder(val?: string): boolean {
  return !val || val.trim().length === 0 || PLACEHOLDER_RE.test(val.trim());
}

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    APP_NAME: z.string().trim().min(1).default('proxipilot-api'),
    HOST: z.string().trim().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    APP_ORIGIN: z.string().default('http://localhost:3000'),
    API_PUBLIC_ORIGIN: z.string().default('http://localhost:4000'),
    GLOBAL_PREFIX: z.string().trim().default('api'),
    API_DEFAULT_VERSION: z.string().trim().min(1).default('1'),
    CORS_ORIGINS: z.string().default('http://localhost:3000'),
    TRUST_PROXY: z
      .string()
      .trim()
      .regex(/^(true|false|\d{1,2}|[0-9a-fA-F:.,/\sa-z]+)$/)
      .default('loopback'),
    BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1_048_576),
    MULTIPART_MAX_FILE_SIZE_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(10_485_760),
    MULTIPART_MAX_FILES: z.coerce.number().int().positive().default(10),
    SWAGGER_ENABLED: z.stringbool().default(true),
    COOKIE_SECRET: optionalString,
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // PostgreSQL & Neon
    DATABASE_URL: optionalString,
    MIGRATION_DATABASE_URL: optionalString,
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DB_POOL_MIN: z.coerce.number().int().min(0).max(100).default(2),
    DB_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(300_000),
    NEON_REALTIME_URL: optionalString,
    NEON_REALTIME_SECRET: optionalString,

    // Redis & BullMQ Worker
    REDIS_URL: optionalString,
    QUEUE_PREFIX: z.string().trim().min(1).default('proxipilot-dev'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
    THROTTLE_TTL_MS: z.coerce.number().int().positive().default(60_000),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    AUTH_THROTTLE_LIMIT: z.coerce.number().int().positive().default(20),
    INVITATION_THROTTLE_LIMIT: z.coerce.number().int().positive().default(20),

    // Private S3 Storage
    S3_REGION: z.string().trim().min(1).default('us-east-1'),
    S3_ENDPOINT: optionalString,
    S3_PUBLIC_SIGNING_ENDPOINT: optionalString,
    S3_BUCKET: z.string().trim().default('proxipilot-dev-private'),
    S3_FORCE_PATH_STYLE: z.stringbool().default(true),
    S3_LOCAL_ACCESS_KEY_ID: optionalString,
    S3_LOCAL_SECRET_ACCESS_KEY: optionalString,
    UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(10_485_760),
    // 's3' (default, private bucket) or 'filesystem' (local development/tests only).
    STORAGE_DRIVER: z.enum(['s3', 'filesystem']).default('s3'),
    STORAGE_FILESYSTEM_ROOT: optionalString,

    // Knowledge ingestion & indexing
    KNOWLEDGE_WORKER_IN_API: z.stringbool().optional(),
    KNOWLEDGE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    KNOWLEDGE_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(512).default(256),
    KNOWLEDGE_EMBED_CONCURRENCY: z.coerce.number().int().min(1).max(6).default(4),
    KNOWLEDGE_EMBED_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(45_000),
    KNOWLEDGE_MAX_ROWS_PER_FILE: z.coerce.number().int().min(10).max(1_000_000).default(50_000),
    KNOWLEDGE_MAX_DOCUMENT_PAGES: z.coerce.number().int().min(1).max(5_000).default(400),
    KNOWLEDGE_AUTO_MAP: z.enum(['true', 'false']).default('true'),
    KNOWLEDGE_AUTO_PUBLISH: z.enum(['true', 'false']).default('true'),
    KNOWLEDGE_MAPPER: z.enum(['model', 'rules']).default('model'),
    KNOWLEDGE_MAPPER_MODEL: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/).default('Xenova/multilingual-e5-small'),
    KNOWLEDGE_MODEL_CACHE_DIR: optionalString,
    KNOWLEDGE_DEFAULT_CURRENCY: z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED']).default('INR'),

    // Identity & Sessions (Managed OIDC / Cognito PKCE)
    OIDC_ENABLED: z.stringbool().default(false),
    OIDC_ISSUER_URL: optionalString,
    OIDC_CLIENT_ID: optionalString,
    OIDC_CLIENT_SECRET: optionalString,
    OIDC_REDIRECT_URI: optionalString,
    SESSION_SECRET: optionalString,
    SESSION_COOKIE_NAME: z
      .string()
      .trim()
      .min(1)
      .default('proxipilot_session'),
    SESSION_IDLE_TTL_SECONDS: z.coerce.number().int().min(60).default(7_200),
    SESSION_ABSOLUTE_TTL_SECONDS: z.coerce.number().int().min(300).default(43_200),
    SESSION_REMEMBER_IDLE_TTL_SECONDS: z.coerce.number().int().min(60).default(604_800),
    SESSION_REMEMBER_ABSOLUTE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .default(2_592_000),
    SESSION_COOKIE_SECURE: z.stringbool().optional(),
    LOGIN_TRANSACTION_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
    INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),

    // Transactional Mail (SMTP for verification links & 6-digit invite OTPs)
    MAIL_PROVIDER: z.enum(['smtp', 'console']).optional(),
    MAIL_FROM: optionalString,
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    OIDC_SCOPES: optionalString,
    OIDC_SIGNUP_ENDPOINT: optionalString,
    OIDC_GOOGLE_IDENTITY_PROVIDER: optionalString,
    OIDC_PASSWORD_RESET_URL: optionalString,
    OIDC_LOGOUT_ENDPOINT: optionalString,
    LEGACY_OIDC_ISSUER: optionalString,
    COGNITO_PASSWORD_AUTH_ENABLED: z.stringbool().default(false),
    COGNITO_API_ENDPOINT: optionalString,
    PASSWORD_MIN_LENGTH: z.coerce.number().int().min(8).max(128).default(8),
    // 'email': the pool's username is the email (UsernameAttributes=email).
    // 'alias': email is an alias; sign-up uses a stable generated username.
    COGNITO_USERNAME_MODE: z.enum(['email', 'alias']).optional(),
    // srp = USER_SRP_AUTH (default; enabled on every Cognito app client, password never sent to Cognito).
    // password = USER_PASSWORD_AUTH (needs ALLOW_USER_PASSWORD_AUTH on the app client).
    COGNITO_PASSWORD_FLOW: z.enum(['srp', 'password']).default('srp'),

    // AI & OCR
    AI_PROVIDER: z.enum(['mock', 'openai']).default('mock'),
    OPENAI_API_KEY: optionalString,
    OPENAI_CHAT_MODEL: optionalString,
    OPENAI_EMBEDDING_MODEL: optionalString,
    EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),
    OCR_PROVIDER: z.enum(['mock', 'textract']).default('mock'),
    AWS_TEXTRACT_REGION: z.string().trim().min(1).default('us-east-1'),
    PDF_RENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),

    // Telemetry
    OTEL_SERVICE_NAME: z.string().trim().min(1).default('proxipilot-api'),
    WORKER_OTEL_SERVICE_NAME: z
      .string()
      .trim()
      .min(1)
      .default('proxipilot-worker'),
    OTEL_SDK_DISABLED: z.stringbool().default(true),
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalString,
    OBSERVE_ENABLED: z.stringbool().default(false),
    OBSERVE_APP_KEY: z.string().default(''),
    OBSERVE_APP_SECRET: z.string().default(''),
    OBSERVE_SERVICE_ID: z.string().trim().min(1).default('proxipilot-api'),
  })
  .superRefine((env, ctx) => {
    if (env.OIDC_ENABLED) {
      if (
        isPlaceholder(env.OIDC_ISSUER_URL) ||
        env.OIDC_ISSUER_URL?.includes('.invalid')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_ISSUER_URL'],
          message:
            'OIDC_ISSUER_URL must be a real issuer URL when OIDC_ENABLED=true',
        });
      }
      if (isPlaceholder(env.OIDC_CLIENT_ID)) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_CLIENT_ID'],
          message: 'OIDC_CLIENT_ID is required when OIDC_ENABLED=true',
        });
      }
      if (isPlaceholder(env.OIDC_REDIRECT_URI)) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_REDIRECT_URI'],
          message: 'OIDC_REDIRECT_URI is required when OIDC_ENABLED=true',
        });
      }
      if (isPlaceholder(env.SESSION_SECRET) || (env.SESSION_SECRET?.length ?? 0) < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message:
            'SESSION_SECRET (>= 32 chars) is required when OIDC_ENABLED=true',
        });
      }
      // The callback must land on the app origin so the session cookie is
      // host-only there (the Next.js proxy forwards /api/v1/* to this API).
      const redirect = tryUrl(env.OIDC_REDIRECT_URI);
      const appOrigin = tryUrl(env.APP_ORIGIN);
      if (!redirect || !appOrigin || redirect.origin !== appOrigin.origin) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_REDIRECT_URI'],
          message: 'OIDC_REDIRECT_URI must be an absolute URL on APP_ORIGIN',
        });
      } else if (!redirect.pathname.endsWith('/auth/callback')) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_REDIRECT_URI'],
          message: 'OIDC_REDIRECT_URI must point at /api/v1/auth/callback',
        });
      }
    }
    if (env.COGNITO_PASSWORD_AUTH_ENABLED) {
      if (!env.OIDC_ENABLED) {
        ctx.addIssue({
          code: 'custom',
          path: ['COGNITO_PASSWORD_AUTH_ENABLED'],
          message: 'COGNITO_PASSWORD_AUTH_ENABLED requires OIDC_ENABLED=true (same user pool and app client)',
        });
      }
      const issuer = tryUrl(env.OIDC_ISSUER_URL);
      const isCognitoIssuer = Boolean(issuer && /^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/.test(issuer.hostname));
      if (!env.COGNITO_API_ENDPOINT && env.OIDC_ENABLED && !isCognitoIssuer) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_ISSUER_URL'],
          message:
            'Password sign-in needs a Cognito issuer (https://cognito-idp.<region>.amazonaws.com/<user-pool-id>)',
        });
      }
      if (env.COGNITO_API_ENDPOINT && env.NODE_ENV === 'production') {
        ctx.addIssue({
          code: 'custom',
          path: ['COGNITO_API_ENDPOINT'],
          message: 'COGNITO_API_ENDPOINT is a test-only override and is rejected in production',
        });
      }
    }
    if (env.SESSION_IDLE_TTL_SECONDS > env.SESSION_ABSOLUTE_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_IDLE_TTL_SECONDS'],
        message: 'SESSION_IDLE_TTL_SECONDS must not exceed SESSION_ABSOLUTE_TTL_SECONDS',
      });
    }
    if (env.SESSION_REMEMBER_IDLE_TTL_SECONDS > env.SESSION_REMEMBER_ABSOLUTE_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_REMEMBER_IDLE_TTL_SECONDS'],
        message:
          'SESSION_REMEMBER_IDLE_TTL_SECONDS must not exceed SESSION_REMEMBER_ABSOLUTE_TTL_SECONDS',
      });
    }

    if (env.AI_PROVIDER === 'openai') {
      if (isPlaceholder(env.OPENAI_API_KEY)) {
        ctx.addIssue({
          code: 'custom',
          path: ['OPENAI_API_KEY'],
          message: 'OPENAI_API_KEY is required when AI_PROVIDER=openai',
        });
      }
      if (isPlaceholder(env.OPENAI_CHAT_MODEL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['OPENAI_CHAT_MODEL'],
          message: 'OPENAI_CHAT_MODEL is required when AI_PROVIDER=openai',
        });
      }
      if (isPlaceholder(env.OPENAI_EMBEDDING_MODEL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['OPENAI_EMBEDDING_MODEL'],
          message: 'OPENAI_EMBEDDING_MODEL is required when AI_PROVIDER=openai',
        });
      }
    }

    if (env.MAIL_PROVIDER === 'smtp' && isPlaceholder(env.SMTP_HOST)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required when MAIL_PROVIDER=smtp',
      });
    }

    if (env.NODE_ENV === 'production') {
      if (env.MAIL_PROVIDER === 'console' || (isPlaceholder(env.SMTP_HOST) && env.MAIL_PROVIDER !== 'smtp')) {
        ctx.addIssue({
          code: 'custom',
          path: ['SMTP_HOST'],
          message: 'Production requires MAIL_PROVIDER=smtp with a configured SMTP_HOST',
        });
      }
      if (!env.OIDC_ENABLED) {
        ctx.addIssue({
          code: 'custom',
          path: ['OIDC_ENABLED'],
          message: 'Production requires OIDC_ENABLED=true (authentication fails closed)',
        });
      }
      if (env.TRUST_PROXY === 'true') {
        ctx.addIssue({
          code: 'custom',
          path: ['TRUST_PROXY'],
          message:
            'Production rejects TRUST_PROXY=true; set a hop count or the proxy address/CIDR list',
        });
      }
      for (const key of ['APP_ORIGIN', 'OIDC_REDIRECT_URI', 'OIDC_ISSUER_URL'] as const) {
        const parsed = tryUrl(env[key]);
        if (parsed && parsed.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `Production requires https for ${key}`,
          });
        }
      }
      if (env.AI_PROVIDER === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_PROVIDER'],
          message: 'Production rejects AI_PROVIDER=mock',
        });
      }
      if (env.OCR_PROVIDER === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['OCR_PROVIDER'],
          message: 'Production rejects OCR_PROVIDER=mock',
        });
      }
      if (!env.DATABASE_URL || !env.REDIS_URL || !env.S3_BUCKET) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message:
            'Production requires DATABASE_URL, REDIS_URL, and S3_BUCKET',
        });
      }
      if (isPlaceholder(env.SESSION_SECRET) || (env.SESSION_SECRET?.length ?? 0) < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message: 'Production requires non-placeholder SESSION_SECRET (>= 32 chars)',
        });
      }
      if (isPlaceholder(env.COOKIE_SECRET) || (env.COOKIE_SECRET?.length ?? 0) < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['COOKIE_SECRET'],
          message: 'Production requires non-placeholder COOKIE_SECRET (>= 32 chars)',
        });
      }
      const urlsAndSecrets = [
        ['DATABASE_URL', env.DATABASE_URL],
        ['MIGRATION_DATABASE_URL', env.MIGRATION_DATABASE_URL],
        ['REDIS_URL', env.REDIS_URL],
        ['S3_LOCAL_SECRET_ACCESS_KEY', env.S3_LOCAL_SECRET_ACCESS_KEY],
      ] as const;
      for (const [key, value] of urlsAndSecrets) {
        if (value && DEV_CREDENTIAL_MARKERS.some((marker) => value.includes(marker))) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `Production rejects local development credential in ${key}`,
          });
        }
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;
