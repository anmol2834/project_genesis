// Runs before each authz spec file is imported: points the app at the
// isolated test database and the in-process OIDC issuer.
import { installDnsFallback } from '../../src/infrastructure/network/dns-fallback.js';
import { startOidcTestIssuer } from './oidc-test-issuer.mjs';

installDnsFallback();

const appUrl = process.env.AUTHZ_DATABASE_URL;
const migrationUrl = process.env.AUTHZ_MIGRATION_DATABASE_URL;
if (!appUrl || !migrationUrl) {
  throw new Error('Set AUTHZ_DATABASE_URL and AUTHZ_MIGRATION_DATABASE_URL to an isolated *_test database');
}
for (const url of [appUrl, migrationUrl]) {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run authz tests against non-test database "${name}"`);
  }
}

const issuer = await startOidcTestIssuer();
(globalThis as Record<string, unknown>).__oidcIssuer = issuer;

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: appUrl,
  MIGRATION_DATABASE_URL: migrationUrl,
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
  SESSION_SECRET: 'authz-test-session-secret-0123456789abcdef',
  TRUST_PROXY: 'loopback',
  THROTTLE_LIMIT: '10000',
  AUTH_THROTTLE_LIMIT: '10000',
  INVITATION_THROTTLE_LIMIT: '10000',
  MAIL_PROVIDER: 'console',
  OBSERVE_ENABLED: 'false',
  OTEL_SDK_DISABLED: 'true',
  SWAGGER_ENABLED: 'false',
});
