// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Importing vite.config.ts requires a Node environment: its plugin imports
// load esbuild, whose runtime check breaks under the jsdom TextEncoder shim.
import { devContentSecurityPolicy, productionContentSecurityPolicy } from '../../vite.config';

/**
 * SEC-F2: one Content-Security-Policy shared by every deploy surface
 * (netlify.toml, Vite dev/preview, local-test-lab Caddyfile). The policy must
 * still permit same-origin WASM compilation ('wasm-unsafe-eval') and the
 * dedicated workers ('self' + blob: for the wllama glue worker).
 */

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

const netlifyToml = readFileSync(`${repoRoot}netlify.toml`, 'utf8');
const caddyfile = readFileSync(`${repoRoot}infra/local-test-lab/Caddyfile`, 'utf8');

function netlifyRootHeaderBlock(source: string): string {
  const blocks = source.split(/(?=\[\[headers\]\])/).filter((block) => block.includes('for = "/*"'));
  const block = blocks[0];
  if (!block) throw new Error('No /* headers block found in netlify.toml');
  return block;
}

function extractTomlCsp(source: string, what: string): string {
  const match = source.match(/Content-Security-Policy = "([^"]+)"/);
  if (!match) throw new Error(`No Content-Security-Policy found in ${what}`);
  return match[1]!;
}

function extractCaddyCsp(source: string, what: string): string {
  const match = source.match(/Content-Security-Policy "([^"]+)"/);
  if (!match) throw new Error(`No Content-Security-Policy found in ${what}`);
  return match[1]!;
}

const netlifyAll = netlifyRootHeaderBlock(netlifyToml);
const netlifyCsp = extractTomlCsp(netlifyAll, 'netlify.toml /*');
const caddyAppSite = caddyfile.slice(0, caddyfile.indexOf('https://r2.test'));
const caddyCsp = extractCaddyCsp(caddyAppSite, 'Caddyfile app.test');

describe('SEC-F2: Content-Security-Policy is consistent across deploy surfaces', () => {
  it('is present in netlify.toml on the /* block', () => {
    expect(netlifyAll).toContain('Content-Security-Policy');
  });

  it('is present in Vite dev and preview server headers', () => {
    expect(devContentSecurityPolicy).toMatch(/default-src/);
    expect(productionContentSecurityPolicy).toMatch(/default-src/);
  });

  it('is present in the local-test-lab Caddyfile app.test site', () => {
    expect(caddyAppSite).toContain('Content-Security-Policy');
  });

  it('uses the identical policy value on netlify.toml, Vite preview and the Caddyfile', () => {
    expect(netlifyCsp).toBe(productionContentSecurityPolicy);
    expect(caddyCsp).toBe(productionContentSecurityPolicy);
  });

  it('permits same-origin WASM compilation and dedicated workers', () => {
    expect(netlifyCsp).toContain("default-src 'self'");
    expect(netlifyCsp).toContain("'wasm-unsafe-eval'");
    expect(netlifyCsp).toContain("worker-src 'self' blob:");
    expect(netlifyCsp).toContain("object-src 'none'");
    expect(netlifyCsp).toContain("base-uri 'self'");
    expect(netlifyCsp).toContain("connect-src 'self' https:");
  });

  it("production CSP must not require 'unsafe-eval' (C13d: Ajv validator is precompiled)", () => {
    // Ajv's runtime schema compile (new Function) was the last 'unsafe-eval'
    // consumer; the manifest validator is now precompiled at build/test time
    // (manifestValidator.generated.js) and the WASM engines only need
    // 'wasm-unsafe-eval'. Production must stay eval-free.
    for (const [surface, csp] of [
      ['netlify.toml /*', netlifyCsp],
      ['Caddyfile app.test', caddyCsp],
      ['vite preview', productionContentSecurityPolicy],
    ] as const) {
      expect(csp, surface).not.toContain("'unsafe-eval'");
    }
  });

  it("dev CSP does not reintroduce 'unsafe-eval' (C13d: nothing needs it at runtime)", () => {
    expect(devContentSecurityPolicy).not.toContain("'unsafe-eval'");
  });

  it('keeps COOP/COEP on every deploy surface', () => {
    expect(netlifyAll).toContain('Cross-Origin-Opener-Policy = "same-origin"');
    expect(netlifyAll).toContain('Cross-Origin-Embedder-Policy = "require-corp"');
    expect(caddyAppSite).toContain('Cross-Origin-Opener-Policy "same-origin"');
    expect(caddyAppSite).toContain('Cross-Origin-Embedder-Policy "require-corp"');
  });

  it('Vite dev adds only the documented relaxations (inline preamble, ws:, loopback pilot origin)', () => {
    for (const directive of productionContentSecurityPolicy.split('; ')) {
      const name = directive.split(' ')[0]!;
      if (name === 'script-src' || name === 'connect-src') continue; // dev relaxations below
      expect(devContentSecurityPolicy).toContain(directive);
    }
    expect(devContentSecurityPolicy).toContain("'unsafe-inline'"); // @vitejs/plugin-react refresh preamble
    expect(devContentSecurityPolicy).toContain('ws:'); // Vite HMR websocket
    expect(devContentSecurityPolicy).toContain('http://127.0.0.1:*'); // B09a pilot origin
    expect(devContentSecurityPolicy).toContain('http://localhost:*');
    // The loopback allowance must never leak into the production policy.
    expect(productionContentSecurityPolicy).not.toContain('http://127.0.0.1');
    expect(productionContentSecurityPolicy).not.toContain('http://localhost');
  });

  it('Vite dev serves repo-private trees only through server.fs.deny (R2-B07a1-3)', () => {
    // server.fs.deny lives in vite.config.ts; assert its literal here so the
    // vendor/artifacts/ml exclusions cannot silently regress.
    const viteConfig = readFileSync(`${repoRoot}apps/web/vite.config.ts`, 'utf8');
    expect(viteConfig).toContain('**/vendor/**');
    expect(viteConfig).toContain('**/artifacts/**');
    expect(viteConfig).toContain('**/ml/**');
    expect(viteConfig).toContain('deny:');
  });
});
