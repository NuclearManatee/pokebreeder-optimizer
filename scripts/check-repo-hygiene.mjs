import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_TRACKED_FILE_BYTES = 512 * 1024;

const BANNED_BINARY_RE = /\.(gguf|safetensors|imatrix|pt|pth|bin|dat)$/i;
const BANNED_MEDIA_RE = /\.(png|jpg|jpeg|gif|webp|svg|ico|mp3|wav|ogg|flac|m4a|woff|woff2|ttf|otf|eot)$/i;
const BANNED_LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
]);
const BANNED_SECRET_PATTERNS = [
  // `[ \t]*` (not `\s*`) so an empty key followed by the next line's key name
  // cannot be misread as a value across a line break (e.g. empty .env.example
  // templates like "OLLAMA_API_KEY=\nRUNPOD_API_KEY=").
  /(?:OLLAMA_API_KEY|RUNPOD_API_KEY|HF_TOKEN|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID)[ \t]*=[ \t]*['"]?[A-Za-z0-9_\-/+=]{12,}/,
];
const PROHIBITED_IP_KEYS_RE = /\b(flavor_text|flavorText|sprite_url|spriteUrl|artwork_url|artworkUrl|cry_url|cryUrl)\b/;
const BANNED_COPYLEFT_HEADER_RE = /GNU (?:GENERAL|LESSER|AFFERO) PUBLIC LICENSE/i;

// Content markers of vendored `unsloth*` source code. Plain `import unsloth` /
// `from unsloth import ...` usage backed by `ml/requirements-training.txt` is
// allowed (dynamic ephemeral RunPod installs); only copied *source* is
// prohibited. Markers target unsloth/unsloth-zoo provenance headers and
// upstream source URLs, which never appear in legitimate usage code.
const VENDORED_UNSLOTH_CONTENT_RE = [
  /(?:^|\n)\s*#\s*Copyright\s*\(c\)\s*\d{4}[^\n]*(?:Daniel Han|Unsloth Foundation|unsloth\.ai)/i,
  /(?:^|\n)\s*#\s*[^\n]*(?:Unsloth Foundation|unslothai)/i,
  /https?:\/\/github\.com\/unslothai\/(?:unsloth|unsloth-zoo)\/(?:blob|tree)\//i,
];

// Required .gitattributes rules (sole tracked binary + text normalization).
const REQUIRED_GITATTRIBUTES_RULES = [
  { test: /^\*\s+text=auto/m, message: '.gitattributes must normalize text files (missing "* text=auto" rule).' },
  { test: /^data\/pokedex\.rl\s+binary\b/m, message: '.gitattributes must mark the sole tracked binary "data/pokedex.rl" with the binary attribute.' },
];

// Mandatory README.md headings per docs/domains/licensing-and-ip.md §3.3.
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

function runGit(rootDir, args) {
  return execFileSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function listRepoFiles(rootDir) {
  const tracked = runGit(rootDir, ['ls-files', '--cached', '--others', '--exclude-standard'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const staged = runGit(rootDir, ['diff', '--cached', '--name-only'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([...tracked, ...staged]));
}

/**
 * Scans `git rev-list --objects --all` output lines for prohibited binaries,
 * weights, and media in tracked history. Secrets are intentionally NOT scanned
 * here: history lines carry only object paths, never content.
 * @param {string[]} histObjects
 * @param {string[]} [errors]
 * @returns {string[]}
 */
export function scanGitHistoryLines(histObjects, errors = []) {
  for (const line of histObjects) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) continue;
    const histPath = line.slice(spaceIdx + 1).trim();
    if (!histPath) continue;
    if (BANNED_BINARY_RE.test(histPath)) {
      if (histPath !== 'data/pokedex.rl') {
        errors.push(`Prohibited binary/weight file in Git history: ${histPath}`);
      }
    } else if (BANNED_MEDIA_RE.test(histPath) && !histPath.startsWith('docs/')) {
      errors.push(`Prohibited media asset in Git history: ${histPath}`);
    }
  }
  return errors;
}

/**
 * Runs deterministic repository hygiene, licensing, and IP exclusion checks.
 * @param {string} rootDir
 * @param {{ trackedFiles?: string[], skipGitCommands?: boolean }} [options]
 */
export function runHygieneChecks(rootDir = process.cwd(), options = {}) {
  const errors = [];
  const skipGit = Boolean(options.skipGitCommands);

  // 1. Required root legal & compliance files
  for (const rel of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'legal/LICENSE-APACHE-2.0.txt', 'legal/MODIFICATIONS.md']) {
    const abs = join(rootDir, rel);
    if (!existsSync(abs) || statSync(abs).size === 0) {
      errors.push(`Missing or empty required legal file: ${rel}`);
    }
  }

  const readmePath = join(rootDir, 'README.md');
  if (!existsSync(readmePath)) {
    errors.push('Missing README.md at repository root.');
  } else {
    const readme = readFileSync(readmePath, 'utf8');
    for (const heading of REQUIRED_README_HEADINGS) {
      if (!readme.includes(heading)) {
        errors.push(`README.md is missing required compliance section: "${heading}"`);
      }
    }
  }

  // 1b. Required .gitattributes rules (binary attribute for the sole tracked binary)
  const gitattributesPath = join(rootDir, '.gitattributes');
  if (!existsSync(gitattributesPath)) {
    errors.push('Missing .gitattributes file.');
  } else {
    const gitattributes = readFileSync(gitattributesPath, 'utf8');
    for (const rule of REQUIRED_GITATTRIBUTES_RULES) {
      if (!rule.test.test(gitattributes)) {
        errors.push(rule.message);
      }
    }
  }

  // 2. .gitmodules submodule update = none
  const gitmodulesPath = join(rootDir, '.gitmodules');
  if (!existsSync(gitmodulesPath)) {
    errors.push('Missing .gitmodules file.');
  } else {
    const gitmodules = readFileSync(gitmodulesPath, 'utf8');
    if (!gitmodules.includes('vendor/pokeapi-api-data') || !/update\s*=\s*none/.test(gitmodules)) {
      errors.push('.gitmodules must pin vendor/pokeapi-api-data with update = none.');
    }
  }

  // 3. Gitignore verification & history scan
  if (!skipGit) {
    for (const probe of ['artifacts/models/test.gguf', '.env.local']) {
      try {
        runGit(rootDir, ['check-ignore', probe]);
      } catch {
        errors.push(`git check-ignore failed for "${probe}" — check .gitignore rules.`);
      }
    }

    try {
      runGit(rootDir, ['rev-parse', '--verify', 'HEAD']);
      const histObjects = runGit(rootDir, ['rev-list', '--objects', '--all']).split(/\r?\n/);
      scanGitHistoryLines(histObjects, errors);
    } catch {
      // Unborn repository (no commits yet) — skip history scan.
    }
  }

  // 4. File-level scans
  const files = options.trackedFiles ?? listRepoFiles(rootDir);
  for (const relRaw of files) {
    const rel = relRaw.replaceAll('\\', '/');

    if (BANNED_LOCKFILES.has(rel.split('/').pop() ?? '')) {
      errors.push(`Prohibited package manager file present: ${rel}`);
    }

    if (rel === 'imatrix.dat' || rel.endsWith('/imatrix.dat') || BANNED_BINARY_RE.test(rel)) {
      if (rel !== 'data/pokedex.rl') {
        errors.push(`Prohibited binary/weight file in repo: ${rel}`);
      }
    }

    if (rel.startsWith('vendor/pokeapi-api-data/') && rel.endsWith('.json')) {
      errors.push(`Raw PokéAPI JSON must not be tracked: ${rel}`);
    }

    if (/^\.env(\.|$)/.test(rel.split('/').pop() ?? '') && rel !== '.env.example') {
      errors.push(`Secret env file must not be tracked: ${rel}`);
    }

    if (rel.startsWith('ml/') && /unsloth/i.test(rel)) {
      errors.push(`Vendored unsloth* code is prohibited in ml/: ${rel}`);
    }

    // Content-aware vendored-unsloth detection: a renamed path in ml/ whose
    // content carries unsloth/unsloth-zoo source provenance markers.
    if (rel.startsWith('ml/') && rel !== 'ml/requirements-training.txt' && rel.endsWith('.py')) {
      const absUnsloth = join(rootDir, rel);
      if (existsSync(absUnsloth) && statSync(absUnsloth).isFile()) {
        const content = readFileSync(absUnsloth, 'utf8');
        if (VENDORED_UNSLOTH_CONTENT_RE.some((re) => re.test(content))) {
          errors.push(`Vendored unsloth* code is prohibited in ml/ (content markers in ${rel})`);
        }
      }
    }

    if (BANNED_MEDIA_RE.test(rel) && !rel.startsWith('docs/')) {
      errors.push(`Prohibited media asset in repo: ${rel}`);
    }

    const abs = join(rootDir, rel);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (!st.isFile()) continue;

    if (st.size > MAX_TRACKED_FILE_BYTES && rel !== 'data/pokedex.rl') {
      errors.push(`Tracked file exceeds 512 KB limit (${st.size} bytes): ${rel}`);
    }

    if (rel.endsWith('package.json')) {
      const content = readFileSync(abs, 'utf8');
      if (content.includes('workspace:*')) {
        errors.push(`Prohibited "workspace:*" protocol in ${rel}`);
      }
    }

    if (
      rel === 'packages/core/src/generated/catalog.ts' ||
      rel.startsWith('packages/core/src/mock/') ||
      rel === 'contracts/golden-eval.jsonl' ||
      rel.includes('/fixtures/')
    ) {
      const content = readFileSync(abs, 'utf8');
      if (PROHIBITED_IP_KEYS_RE.test(content)) {
        errors.push(`Prohibited flavor_text/media property found in ${rel}`);
      }
    }

    if (
      !rel.startsWith('docs/') &&
      !rel.endsWith('.test.mjs') &&
      (rel.startsWith('apps/') ||
        rel.startsWith('packages/') ||
        rel.startsWith('tools/') ||
        rel.startsWith('scripts/') ||
        rel.startsWith('ml/'))
    ) {
      const content = readFileSync(abs, 'utf8');
      if (BANNED_COPYLEFT_HEADER_RE.test(content)) {
        errors.push(`Prohibited copyleft license header found in ${rel}`);
      }
    }

    // The tracked .env.example template IS scanned for credential patterns;
    // actual .env files are never read here (they can never be tracked — see
    // the .env* presence rule above). docs/ and *.test.mjs exclusions are part
    // of the documented exclusion matrix in check-repo-hygiene.test.mjs.
    if (!rel.startsWith('docs/') && !rel.endsWith('.test.mjs')) {
      const content = readFileSync(abs, 'utf8');
      for (const re of BANNED_SECRET_PATTERNS) {
        if (re.test(content)) {
          errors.push(`Potential hardcoded credential detected in ${rel}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, scannedFiles: files.length };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = runHygieneChecks(process.cwd());
  if (!result.ok) {
    console.error('[check:hygiene] FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`[check:hygiene] OK (${result.scannedFiles} file(s) checked).`);
}
