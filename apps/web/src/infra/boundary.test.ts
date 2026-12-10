import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * QG1 static import audit for apps/web/src/infra (domain-infra-wasm-r2 §1.4):
 * zero Pokémon domain logic, zero Node RelateDB, zero wllama, zero CDN URLs.
 * Type-only imports from the isomorphic core contracts are allowed.
 */

const INFRA_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(INFRA_DIR, '../../../..');

const BANNED_SPECIFIERS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /^@pokebreeder\/relate-node$/, reason: 'Node RelateDB is forbidden in the browser platform' },
  { pattern: /^@relate\/relate$/, reason: 'Node RelateDB is forbidden in the browser platform' },
  { pattern: /^@wllama\/wllama$/, reason: 'wllama belongs to B09a (allowed only in wllama.worker.ts)' },
  { pattern: /generated\/catalog/, reason: 'Pokémon domain catalog is not platform code' },
  { pattern: /(^|\/)(solver|dsl|compiler)\//, reason: 'Pokémon domain logic is not platform code' },
  { pattern: /(^|\/)(vendor|artifacts|ml)\//, reason: 'vendor/artifacts/ml must never enter the web bundle' },
];

const ALLOWED_URL_HOSTS = ['r2.test', 'app.test', 'embedder.test', 'localhost', '127.0.0.1', 'toxiproxy'];

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function importSpecifiers(source: string): Array<{ specifier: string; typeOnly: boolean }> {
  const found: Array<{ specifier: string; typeOnly: boolean }> = [];
  const staticImport = /^\s*import\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gm;
  for (const match of source.matchAll(staticImport)) {
    found.push({ specifier: match[2]!, typeOnly: Boolean(match[1]) });
  }
  const dynamicImport = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of source.matchAll(dynamicImport)) {
    found.push({ specifier: match[1]!, typeOnly: false });
  }
  return found;
}

function externalUrls(source: string): string[] {
  const urls = source.match(/https?:\/\/[^\s'"`)]+/g) ?? [];
  return urls.filter((url) => {
    const host = url.replace(/^https?:\/\//, '').split(/[/:]/)[0]!;
    return !ALLOWED_URL_HOSTS.includes(host);
  });
}

describe('apps/web/src/infra boundary', () => {
  const files = listSourceFiles(INFRA_DIR);

  it('has platform sources to audit', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('imports no Pokémon domain, Node RelateDB, wllama or excluded workspace', () => {
    const violations: string[] = [];
    for (const file of files) {
      const isWllamaWorker = file.endsWith('wllama.worker.ts');
      const source = readFileSync(file, 'utf8');
      for (const { specifier } of importSpecifiers(source)) {
        for (const banned of BANNED_SPECIFIERS) {
          if (isWllamaWorker && specifier === '@wllama/wllama') continue;
          if (banned.pattern.test(specifier)) {
            violations.push(`${relative(REPO_ROOT, file)} -> ${specifier} (${banned.reason})`);
          }
        }
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('references no external CDN URLs', () => {
    const violations: string[] = [];
    for (const file of files) {
      for (const url of externalUrls(readFileSync(file, 'utf8'))) {
        violations.push(`${relative(REPO_ROOT, file)} -> ${url}`);
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});
