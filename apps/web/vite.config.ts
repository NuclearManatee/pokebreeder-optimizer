import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * COEP: require-corp is required for SharedArrayBuffer in B08b and for COEP-safe fonts
 * (domain-infra-wasm-r2 §1 / §2.1). Duplicated in netlify.toml and the LOCAL-TEST-LAB Caddyfile.
 */
const crossOriginHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const contractsDir = fileURLToPath(new URL('../../contracts/', import.meta.url));
const prompts = JSON.parse(readFileSync(`${contractsDir}prompts.json`, 'utf8')) as {
  contract_version: string;
  dsl_gbnf_sha256: string;
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The workspace .env.local lives at the repo root, not in apps/web.
  envDir: '../..',
  define: {
    __BUILD_CONTRACT_VERSION__: JSON.stringify(prompts.contract_version),
    __BUILD_DSL_GBNF_SHA256__: JSON.stringify(prompts.dsl_gbnf_sha256),
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 5173,
    headers: crossOriginHeaders,
  },
  preview: {
    port: 4173,
    headers: crossOriginHeaders,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // The WASM engine ships its own .wasm asset loaded through ?url; pre-bundling
    // would rewrite that URL and break same-origin loading under COEP.
    exclude: ['@relate/relate-wasm', '@wllama/wllama'],
  },
  build: {
    target: 'es2022',
  },
});
