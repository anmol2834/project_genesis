import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Authentication + organization authorization integration suite.
 * Runs against an ISOLATED test database (AUTHZ_DATABASE_URL /
 * AUTHZ_MIGRATION_DATABASE_URL, database name must end in `_test`) and an
 * in-process controlled OIDC issuer.
 */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.authz-spec.ts'],
    setupFiles: ['./test/support/authz-env.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
