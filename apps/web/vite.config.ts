import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * COEP: require-corp is required for SharedArrayBuffer in B08b and for COEP-safe fonts
 * (domain-infra-wasm-r2 §1 / §2.1). Duplicated in netlify.toml and the LOCAL-TEST-LAB Caddyfile.
 *
 * SEC-F2: the same policy string must appear in netlify.toml (/*) and the lab
 * Caddyfile (app.test); scripts/verify-headers.mjs asserts the three stay
 * identical. Frame-ancestors is deliberately unset: the local lab embeds
 * app.test cross-origin (embedder.test) and COEP require-corp already gates
 * embedding.
 */
const crossOriginHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/**
 * SEC-F2 production CSP (must match netlify.toml `/*` and the lab Caddyfile
 * app.test header byte-for-byte; scripts/verify-headers.mjs asserts this).
 * - WASM compilation: 'wasm-unsafe-eval' for the relate/wllama engines.
 *   'unsafe-eval' is deliberately absent (C13d): the Ajv manifest validator is
 *   precompiled at build/test time (src/infra/manifestValidator.generated.js)
 *   and neither the wasm-bindgen nor the Emscripten glue uses eval at runtime.
 * - Workers: 'self' serves the dedicated relate/wllama workers; blob: covers
 *   the wllama glue worker.
 * - connect-src: R2/manifest hosts are https:.
 * - frame-ancestors is deliberately unset: the local lab embeds app.test
 *   cross-origin (embedder.test) and COEP require-corp already gates embedding.
 */
export const productionContentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/**
 * Dev-only additions on top of the production CSP:
 * - 'unsafe-inline' script: the @vitejs/plugin-react refresh preamble is an
 *   inline module script injected into index.html.
 * - ws: connect: the Vite HMR websocket.
 * - loopback http: the B09a pilot origin (infra/local-test-lab) is plain http
 *   on 127.0.0.1/localhost. Vite stamps these headers on worker scripts too,
 *   so this also unblocks the worker's seed/GGUF fetches. Production stays
 *   https-only, so the netlify/Caddy parity check is unaffected.
 */
export const devContentSecurityPolicy = productionContentSecurityPolicy
  .replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'")
  .replace(
    "connect-src 'self' https:",
    "connect-src 'self' https: ws: http://localhost:* http://127.0.0.1:*"
  );

const devHeaders = {
  ...crossOriginHeaders,
  'Content-Security-Policy': devContentSecurityPolicy,
};

const previewHeaders = {
  ...crossOriginHeaders,
  'Content-Security-Policy': productionContentSecurityPolicy,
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
    headers: devHeaders,
    // R2-B07a1-3: the seed/vendor trees are repo-private and must never be
    // served by the dev server. preview inherits server.fs unless overridden.
    fs: {
      deny: ['**/vendor/**', '**/artifacts/**', '**/ml/**'],
    },
  },
  preview: {
    port: 4173,
    headers: previewHeaders,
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
