import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** Opt-in real-model check (KNOWLEDGE_SEMANTIC=1); no database. */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: { tsconfigPaths: true },
  test: { globals: true, root: './', include: ['test/**/*.semantic-spec.ts'], testTimeout: 60_000 },
});
