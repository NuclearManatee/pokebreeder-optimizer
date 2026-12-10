// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('..', import.meta.url));

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

const IMPORT_RE = /(?:from\s+|import\s*\()\s*['"]([^'"]+)['"]/g;

const BANNED_SPECIFIERS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /^@relate\//, reason: 'RelateDB runtime must stay behind BreederEnginePort' },
  { pattern: /(^|\/)relate-node(\/|$)/, reason: 'Node Relate runtime is not allowed in the web app' },
  { pattern: /^wllama$|wllama\//, reason: 'wllama is wired in B09a, not B08a' },
  { pattern: /(^|\/)parseDsl$/, reason: 'DSL parsing belongs to packages/core, never the UI' },
  { pattern: /(^|\/)formatDsl$/, reason: 'DSL formatting belongs to packages/core, never the UI' },
];

describe('QG1 web boundary audit', () => {
  const files = walk(srcDir).filter((file) => !/\.test\.(ts|tsx)$/.test(file));

  it('has source files to scan', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('never imports DSL, RelateDB, Node Relate, or wllama modules', () => {
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      // B07a1 D4: the dedicated RelateDB worker is the sanctioned home of the
      // WASM engine behind BreederEnginePort. Everything else (UI, state,
      // components) stays engine-free.
      const isRelateWorker = file.endsWith(join('workers', 'relate.worker.ts'));
      const isWllamaWorker = file.endsWith(join('workers', 'wllama.worker.ts'));
      for (const match of content.matchAll(IMPORT_RE)) {
        const specifier = match[1] ?? '';
        for (const banned of BANNED_SPECIFIERS) {
          if (isRelateWorker && specifier.startsWith('@relate/relate-wasm')) continue;
          if (isWllamaWorker && specifier.startsWith('@wllama/')) continue;
          if (banned.pattern.test(specifier)) {
            violations.push(`${file}: "${specifier}" (${banned.reason})`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('imports MockBreederEngine only inside src/infra', () => {
    const importClauseRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    const violations: string[] = [];
    for (const file of files) {
      if (file.includes(`${join('src', 'infra')}`)) continue;
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(importClauseRe)) {
        const clause = match[1] ?? '';
        const specifier = match[2] ?? '';
        if (clause.includes('MockBreederEngine') || specifier.includes('/mock/')) {
          violations.push(`${file}: ${clause.trim()} from "${specifier}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('never injects raw HTML from engine output', () => {
    const violations = files.filter((file) => /dangerouslySetInnerHTML/.test(readFileSync(file, 'utf8')));
    expect(violations).toEqual([]);
  });
});
