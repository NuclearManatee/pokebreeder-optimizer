import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Hermeticity guard: prevent the developer's root `.env.local` from leaking into the
// test run. Vite snapshots ambient `process.env` VITE_* values into `config.env` at
// server start and bakes them into transformed modules (via `import.meta.env` injection),
// so any leak must be cut upstream of the transform. The var must be *absent* (not `''`):
// brainStore's fallback treats an empty string as set, breaking `toBeUndefined()`.
delete process.env.VITE_R2_PUBLIC_URL;

export default defineConfig({
  // envDir: false disables Vite env-file loading for tests so `.env.local` is never read.
  envDir: false,
  // apps/web tests are collected by the root run too; TSX needs the automatic JSX runtime there.
  esbuild: { jsx: 'automatic' },
  test: {
    // The tools/etl validate beforeAll hydrates a WASM RelateDB (~6s in isolation); at
    // the default root-run worker count, CPU contention can push it well past the 10s
    // default and even a 30s budget flaked (check:all exit 1 on Dec 11). 90s only
    // widens the budget — no assertion is affected.
    hookTimeout: 90_000,
    // Absolute so workspace-scoped runs (e.g. `npm run etl:validate -w tools/etl`)
    // resolve the setup file regardless of the process cwd.
    setupFiles: [fileURLToPath(new URL('./apps/web/src/test/setup.ts', import.meta.url))],
    // `*.spec.ts` is reserved for Playwright e2e specs (tests/e2e/**, tools/eval) which
    // Vitest cannot collect ("No test suite found"); unit tests are `*.test.ts` only.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/vendor/**',
      '**/ml/**',
      '**/artifacts/**',
      'tests/e2e/**',
      '**/*.spec.?(c|m)[jt]s?(x)',
    ],
  },
});
