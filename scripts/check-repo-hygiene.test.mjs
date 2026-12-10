import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHygieneChecks, scanGitHistoryLines } from './check-repo-hygiene.mjs';
import { runContractsCheck } from './check-contracts.mjs';

// Required README headings per docs/domains/licensing-and-ip.md §3.3
// ("Mandatory README.md Judge Structure"). Listed independently here so the
// gate cannot silently drift from the domain spec.
const REQUIRED_README_HEADINGS = [
  'Use case',
  'How it uses Relate',
  'Setup and run',
  'Where the data lives',
  'Where to find what',
  'License & Attribution',
  'AI & Third-Party Disclosure',
  'Unofficial Project & IP Disclaimer',
];

// Minimal tracked-file set shared by fixture runs.
const BASE_TRACKED_FILES = [
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'legal/LICENSE-APACHE-2.0.txt',
  'legal/MODIFICATIONS.md',
  'README.md',
  '.gitattributes',
  '.gitmodules',
  'package.json',
];

const COMPLIANT_GITATTRIBUTES = '* text=auto eol=lf\ndata/pokedex.rl binary\n';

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
      '## Use case',
      '## How it uses Relate',
      '## Setup and run (`< 5 min`)',
      '## Where the data lives',
      '## Where to find what',
      '## License & Attribution',
      '## AI & Third-Party Disclosure',
      '## Unofficial Project & IP Disclaimer',
    ].join('\n')
  );
  writeFileSync(join(dir, '.gitattributes'), COMPLIANT_GITATTRIBUTES);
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

  it('fails when the tracked .env.example template contains a fake credential pattern', () => {
    // Fixture is a fake placeholder credential (never a real secret).
    writeFileSync(
      join(tmpDir, '.env.example'),
      [
        'OLLAMA_API_KEY=',
        'RUNPOD_API_KEY=rsk-fake-placeholder-0000000000000000',
        'HF_TOKEN=',
      ].join('\n')
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, '.env.example'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.includes('.env.example') && e.includes('credential'))
    ).toBe(true);
  });

  it('passes when .env.example uses empty template values', () => {
    writeFileSync(
      join(tmpDir, '.env.example'),
      ['OLLAMA_API_KEY=', 'RUNPOD_API_KEY=', 'HF_TOKEN=                # optional'].join('\n')
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, '.env.example'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('does not secret-scan docs/ files (documented exclusion matrix)', () => {
    mkdirSync(join(tmpDir, 'docs'), { recursive: true });
    writeFileSync(
      join(tmpDir, 'docs', 'notes.md'),
      'RUNPOD_API_KEY=rsk-fake-placeholder-0000000000000000\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, 'docs/notes.md'],
      skipGitCommands: true,
    });
    expect(result.errors.some((e) => e.includes('credential'))).toBe(false);
  });

  it('does not secret-scan *.test.mjs files (documented exclusion matrix)', () => {
    mkdirSync(join(tmpDir, 'scripts'), { recursive: true });
    writeFileSync(
      join(tmpDir, 'scripts', 'example.test.mjs'),
      'const fixture = "HF_TOKEN=hf_1234567890abcdef";\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, 'scripts/example.test.mjs'],
      skipGitCommands: true,
    });
    expect(result.errors.some((e) => e.includes('credential'))).toBe(false);
  });

  it('fails when vendored unsloth source is detected by content under a renamed path in ml/', () => {
    // Fixture path contains no "unsloth" — only the content does. Marker is a
    // fake provenance header, never real vendored code.
    writeFileSync(
      join(tmpDir, 'ml', 'helpers.py'),
      '# Copyright (c) 2024-present Daniel Han\n# fake vendored-source fixture marker\ndef helper():\n    return 1\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, 'ml/helpers.py'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.toLowerCase().includes('unsloth'))).toBe(true);
  });

  it('allows plain unsloth imports backed by ml/requirements-training.txt', () => {
    writeFileSync(
      join(tmpDir, 'ml', 'train.py'),
      'import unsloth\nfrom unsloth import FastLanguageModel\n'
    );
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES, 'ml/train.py'],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('fails when font binaries (woff/woff2/ttf/otf/eot) are tracked outside docs/', () => {
    for (const name of ['font.woff', 'font.woff2', 'font.ttf', 'font.otf', 'font.eot']) {
      writeFileSync(join(tmpDir, name), 'FAKE FONT BYTES');
      const result = runHygieneChecks(tmpDir, {
        trackedFiles: [...BASE_TRACKED_FILES, name],
        skipGitCommands: true,
      });
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => e.includes(name))).toBe(true);
    }
  });

  it('fails when .gitattributes is missing entirely', () => {
    rmSync(join(tmpDir, '.gitattributes'));
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('.gitattributes'))).toBe(true);
  });

  it('fails when .gitattributes lacks the binary rule for data/pokedex.rl', () => {
    writeFileSync(join(tmpDir, '.gitattributes'), '* text=auto eol=lf\n');
    const result = runHygieneChecks(tmpDir, {
      trackedFiles: [...BASE_TRACKED_FILES],
      skipGitCommands: true,
    });
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.includes('.gitattributes') && e.includes('data/pokedex.rl'))
    ).toBe(true);
  });

  it('fails when a required README heading is missing', () => {
    for (const heading of REQUIRED_README_HEADINGS) {
      const headings = REQUIRED_README_HEADINGS.filter((h) => h !== heading);
      writeFileSync(
        join(tmpDir, 'README.md'),
        ['# PokéBreeder', ...headings.map((h) => `## ${h}`)].join('\n')
      );
      const result = runHygieneChecks(tmpDir, {
        trackedFiles: [...BASE_TRACKED_FILES],
        skipGitCommands: true,
      });
      expect(result.ok, `missing heading should fail: ${heading}`).toBe(false);
      expect(
        result.errors.some((e) => e.includes('README.md') && e.includes(heading)),
        `expected error naming "${heading}"`
      ).toBe(true);
    }
  });
});

describe('scanGitHistoryLines', () => {
  it('flags prohibited binaries/weights/media in history and keeps allowed exceptions', () => {
    const errors = scanGitHistoryLines([
      'abc123 artifacts/models/old.gguf',
      'abc123 merged_bf16/model.bin',
      'abc123 imatrix.dat',
      'abc123 assets/cries/pikachu.mp3',
      'abc123 fonts/inter.woff2',
      'abc123 data/pokedex.rl',
      'abc123 docs/archived-logo.png',
      'bogus-line-without-space',
      '',
    ]);
    expect(errors.some((e) => e.includes('artifacts/models/old.gguf'))).toBe(true);
    expect(errors.some((e) => e.includes('merged_bf16/model.bin'))).toBe(true);
    expect(errors.some((e) => e.includes('imatrix.dat'))).toBe(true);
    expect(errors.some((e) => e.includes('assets/cries/pikachu.mp3'))).toBe(true);
    expect(errors.some((e) => e.includes('fonts/inter.woff2'))).toBe(true);
    // Sole tracked binary stays allowed; media inside docs/ stays allowed.
    expect(errors.some((e) => e.includes('data/pokedex.rl'))).toBe(false);
    expect(errors.some((e) => e.includes('docs/archived-logo.png'))).toBe(false);
    expect(errors).toHaveLength(5);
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
