import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Knowledge ingestion integration suite: real PostgreSQL + pgvector in an
 * ISOLATED database (name must end in `_test`), the API running as the
 * non-BYPASSRLS runtime role, the filesystem storage driver in a temp folder,
 * and deterministic mock embeddings for fault and synchronization tests.
 */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.knowledge-spec.ts'],
    setupFiles: ['./test/support/knowledge-env.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
