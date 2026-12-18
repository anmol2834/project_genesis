// Runs before each knowledge spec file: isolated test database, runtime role,
// temp object storage, mock (deterministic) embeddings, in-process OIDC issuer.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installDnsFallback } from '../../src/infrastructure/network/dns-fallback.js';
import { startOidcTestIssuer } from './oidc-test-issuer.mjs';

installDnsFallback();

const appUrl = process.env.KNOWLEDGE_DATABASE_URL;
const migrationUrl = process.env.KNOWLEDGE_MIGRATION_DATABASE_URL;
if (!appUrl || !migrationUrl) {
  throw new Error('Set KNOWLEDGE_DATABASE_URL and KNOWLEDGE_MIGRATION_DATABASE_URL to an isolated *_test database');
}
for (const url of [appUrl, migrationUrl]) {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run knowledge tests against non-test database "${name}"`);
  }
}

const issuer = await startOidcTestIssuer();
(globalThis as Record<string, unknown>).__oidcIssuer = issuer;
const storageRoot = mkdtempSync(join(tmpdir(), 'proxipilot-knowledge-'));
(globalThis as Record<string, unknown>).__storageRoot = storageRoot;

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: appUrl,
  MIGRATION_DATABASE_URL: migrationUrl,
  DB_POOL_MAX: '6',
  APP_ORIGIN: 'http://localhost:3000',
  API_PUBLIC_ORIGIN: 'http://localhost:4000',
  CORS_ORIGINS: 'http://localhost:3000',
  OIDC_ENABLED: 'true',
  OIDC_ISSUER_URL: issuer.issuer,
  OIDC_CLIENT_ID: issuer.clientId,
  OIDC_CLIENT_SECRET: issuer.clientSecret,
  OIDC_REDIRECT_URI: 'http://localhost:3000/api/v1/auth/callback',
  OIDC_GOOGLE_IDENTITY_PROVIDER: 'Google',
  COGNITO_PASSWORD_AUTH_ENABLED: 'true',
  COGNITO_API_ENDPOINT: issuer.cognitoEndpoint,
  SESSION_SECRET: 'knowledge-test-session-secret-0123456789abcdef',
  TRUST_PROXY: 'loopback',
  THROTTLE_LIMIT: '100000',
  AUTH_THROTTLE_LIMIT: '100000',
  INVITATION_THROTTLE_LIMIT: '100000',
  MAIL_PROVIDER: 'console',
  OBSERVE_ENABLED: 'false',
  OTEL_SDK_DISABLED: 'true',
  SWAGGER_ENABLED: 'false',
  STORAGE_DRIVER: 'filesystem',
  STORAGE_FILESYSTEM_ROOT: storageRoot,
  UPLOAD_MAX_BYTES: String(2 * 1024 * 1024),
  AI_PROVIDER: 'mock',
  EMBEDDING_DIMENSIONS: '1536',
  KNOWLEDGE_WORKER_IN_API: 'false',
  KNOWLEDGE_WORKER_CONCURRENCY: '2',
  KNOWLEDGE_EMBED_BATCH_SIZE: '64',
});
