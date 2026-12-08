import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHygieneChecks } from './check-repo-hygiene.mjs';
import { runContractsCheck } from './check-contracts.mjs';

function createCleanFixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'pokebreeder-hygiene-'));
  mkdirSync(join(dir, 'legal'), { recursive: true });
  mkdirSync(join(dir, 'ml'), { recursive: true });
  mkdirSync(join(dir, 'packages', 'core', 'src'), { recursive: true });

  writeFileSync(join(dir, 'LICENSE'), 'MIT License\n');
  writeFileSync(join(dir, 'THIRD_PARTY_NOTICES.md'), '# Notices\n');
  writeFileSync(join(dir, 'legal', 'LICENSE-APACHE-2.0.txt'), 'Apache-2.0\n');
  writeFileSync(join(dir, 'legal', 'MODIFICATIONS.md'), '# Modifications\n');
  writeFileSync(
    join(dir, 'README.md'),
    [
      '# PokéBreeder',
      '## License & Attribution',
      '## AI & Third-Party Disclosure',
      '## Unofficial Project & IP Disclaimer',
    ].join('\n')
  );
  writeFileSync(
    join(dir, '.gitmodules'),
    '[submodule "vendor/pokeapi-api-data"]\n\tpath = vendor/pokeapi-api-data\n\turl = https://github.com/PokeAPI/api-data.git\n\tupdate = none\n'
  );
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', dependencies: {} })
  );
  return dir;
}

describe('check-repo-hygiene', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = createCleanFixtureRepo();
  });

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes on a clean fixture repository', () => {
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
        'legal/LICENSE-APACHE-2.0.txt',
        'legal/MODIFICATIONS.md',
        'README.md',
        '.gitmodules',
        'package.json',
      ],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('fails when a .gguf binary is tracked', () => {
    writeFileSync(join(tmpDir, 'model.gguf'), 'fake');
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', 'model.gguf'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('model.gguf'))).toBe(true);
  });

  it('fails when .env.local is tracked', () => {
    writeFileSync(join(tmpDir, '.env.local'), 'OLLAMA_API_KEY=secret\n');
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', '.env.local'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('.env.local'))).toBe(true);
  });

  it('fails when unsloth code is vendored in ml/', () => {
    mkdirSync(join(tmpDir, 'ml', 'unsloth_zoo'), { recursive: true });
    writeFileSync(join(tmpDir, 'ml', 'unsloth_zoo', 'helper.py'), '# vendored\n');
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
        'README.md',
        '.gitmodules',
        'ml/unsloth_zoo/helper.py',
      ],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.toLowerCase().includes('unsloth'))).toBe(true);
  });

  it('fails when .gitmodules is missing update = none', () => {
    writeFileSync(
      join(tmpDir, '.gitmodules'),
      '[submodule "vendor/pokeapi-api-data"]\n\tpath = vendor/pokeapi-api-data\n\turl = https://github.com/PokeAPI/api-data.git\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('update = none'))).toBe(true);
  });

  it('fails when a tracked file exceeds 512 KB (excluding data/pokedex.rl)', () => {
    writeFileSync(join(tmpDir, 'large.txt'), 'a'.repeat(513 * 1024));
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', 'large.txt'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('512 KB'))).toBe(true);
  });

  it('fails when flavor_text appears in generated catalog', () => {
    mkdirSync(join(tmpDir, 'packages', 'core', 'src', 'generated'), { recursive: true });
    writeFileSync(
      join(tmpDir, 'packages', 'core', 'src', 'generated', 'catalog.ts'),
      'export const data = { flavor_text: "not allowed" };\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
        'README.md',
        '.gitmodules',
        'packages/core/src/generated/catalog.ts',
      ],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('flavor_text'))).toBe(true);
  });

  it('fails when workspace:* protocol is used in package.json', () => {
    writeFileSync(
      join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'fixture', dependencies: { '@pokebreeder/core': 'workspace:*' } })
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', 'package.json'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('workspace:*'))).toBe(true);
  });

  it('fails when a copyleft license header is present in MIT source', () => {
    writeFileSync(
      join(tmpDir, 'ml', 'copied.py'),
      '# GNU GENERAL PUBLIC LICENSE\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', 'ml/copied.py'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('copyleft'))).toBe(true);
  });

  it('fails when HF_TOKEN credential is hardcoded in a tracked file', () => {
    mkdirSync(join(tmpDir, 'scripts'), { recursive: true });
    writeFileSync(
      join(tmpDir, 'scripts', 'leak.mjs'),
      'const env = "HF_TOKEN=hf_1234567890abcdef";\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.gitmodules', 'scripts/leak.mjs'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('credential'))).toBe(true);
  });
});

describe('check-contracts', () => {
  it('passes cleanly on empty contracts/schemas scaffold', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pokebreeder-contracts-'));
    try {
      mkdirSync(join(dir, 'contracts', 'schemas'), { recursive: true });
      const result = runContractsCheck(dir);
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
