import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // apps/web tests are collected by the root run too; TSX needs the automatic JSX runtime there.
  esbuild: { jsx: 'automatic' },
  test: {
    // Absolute so workspace-scoped runs (e.g. `npm run etl:validate -w tools/etl`)
    // resolve the setup file regardless of the process cwd.
    setupFiles: [fileURLToPath(new URL('./apps/web/src/test/setup.ts', import.meta.url))],
    exclude: ['**/node_modules/**', '**/dist/**', '**/vendor/**', '**/ml/**', '**/artifacts/**', 'tests/e2e/**'],
  },
});
