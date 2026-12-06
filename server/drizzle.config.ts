import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'drizzle-kit';

const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://proxipilot_migrator:local_migration_password@localhost:5432/proxipilot';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/infrastructure/database/schema/core.schema.ts',
  out: './src/infrastructure/database/migrations',
  dbCredentials: {
    url: migrationUrl,
  },
  strict: true,
  verbose: true,
});
