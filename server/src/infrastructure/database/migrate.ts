import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { installDnsFallback } from '../network/dns-fallback.js';

const envPath = resolve(import.meta.dirname, '..', '..', '..', '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

installDnsFallback();

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;

if (!migrationUrl) {
  throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL must be set');
}

const distMigrationsFolder = resolve(import.meta.dirname, 'migrations');
const srcMigrationsFolder = resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'src',
  'infrastructure',
  'database',
  'migrations',
);
const migrationsFolder = existsSync(
  resolve(distMigrationsFolder, 'meta', '_journal.json'),
)
  ? distMigrationsFolder
  : srcMigrationsFolder;

async function runMigrations(): Promise<void> {
  // Legacy subject-only memberships are only mapped to (issuer, subject)
  // identities when the operator states which issuer produced them.
  const legacyIssuer = process.env.LEGACY_OIDC_ISSUER?.trim();
  if (legacyIssuer && /[\s'"\\]/.test(legacyIssuer)) {
    throw new Error('LEGACY_OIDC_ISSUER must be a plain issuer URL');
  }
  const pool = new Pool({
    connectionString: migrationUrl,
    max: 2,
    connectionTimeoutMillis: 15_000,
    ...(legacyIssuer
      ? { options: `-c proxipilot.legacy_oidc_issuer=${legacyIssuer}` }
      : {}),
  });
  try {
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder });
    console.log('Database migrations applied cleanly.');
  } finally {
    await pool.end();
  }
}

await runMigrations();
