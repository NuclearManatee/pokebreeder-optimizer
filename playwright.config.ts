import { defineConfig } from '@playwright/test';

declare const process: { env: Record<string, string | undefined> };

const LAB_APP_URL = process.env.LAB_APP_URL;
const LOCAL_APP_URL = 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: LAB_APP_URL || LOCAL_APP_URL,
    ignoreHTTPSErrors: false,
  },
  // The Docker lab supplies LAB_APP_URL; local web E2E boots Vite itself.
  ...(LAB_APP_URL
    ? {}
    : {
        webServer: {
          command: 'npm run dev -w apps/web -- --port 4173 --strictPort --host 127.0.0.1',
          url: LOCAL_APP_URL,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      }),
});
