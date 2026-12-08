import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/vendor/**', '**/ml/**', '**/artifacts/**', 'tests/e2e/**'],
  },
});
