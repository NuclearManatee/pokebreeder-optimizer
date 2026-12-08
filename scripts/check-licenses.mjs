import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Copyleft / non-commercial license families prohibited in production
 * dependencies (docs/domains/licensing-and-ip.md §1 invariant 3, §2.1 Tier 4).
 *
 * Detection is deliberately conservative: any occurrence of a prohibited family
 * inside a declared license marks the package as prohibited. This catches
 * versioned SPDX IDs (GPL-3.0, AGPL-3.0-only, LGPL-2.1-or-later, CC-BY-NC-4.0),
 * legacy spellings ("GPLv2", "Affero General Public License"), and SPDX
 * expressions ("MIT OR GPL-3.0") — an OR branch is never trusted to dilute a
 * copyleft alternative.
 */
const PROHIBITED_LICENSE_RES = [
  /gpl/i,
  /cc[-\s_]?by[-\s_]?nc/i,
  /(?:affero[-\s]+|lesser[-\s]+)?general[-\s]+public[-\s]+license/i,
];

export function isProhibitedLicense(licenseExpression) {
  const license = typeof licenseExpression === 'string' ? licenseExpression : '';
  return license.length > 0 && PROHIBITED_LICENSE_RES.some((re) => re.test(license));
}

function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Normalizes `license`, `license.type`, and legacy `licenses[]` fields into one expression. */
function getLicenseExpression(manifest) {
  const license = manifest?.license;
  if (typeof license === 'string') return license;
  if (license && typeof license.type === 'string') return license.type;
  if (Array.isArray(manifest?.licenses)) {
    return manifest.licenses
      .map((entry) =>
        typeof entry === 'string' ? entry : typeof entry?.type === 'string' ? entry.type : ''
      )
      .filter(Boolean)
      .join(' OR ');
  }
  return '';
}

/** Production dependency entries (npm `--production` semantics: dependencies + optionalDependencies). */
function declaredDependencies(manifest) {
  const entries = [];
  for (const [name] of Object.entries(manifest?.dependencies ?? {})) {
    entries.push({ name, optional: false });
  }
  for (const [name] of Object.entries(manifest?.optionalDependencies ?? {})) {
    entries.push({ name, optional: true });
  }
  return entries;
}

/** Root workspace ('.') plus every directory matched by the root `workspaces` globs. */
function listWorkspaceDirs(rootDir) {
  const rootManifest = readJson(join(rootDir, 'package.json'));
  const workspacesField = rootManifest?.workspaces;
  const patterns = Array.isArray(workspacesField)
    ? workspacesField
    : Array.isArray(workspacesField?.packages)
      ? workspacesField.packages
      : [];

  const dirs = ['.'];
  for (const pattern of patterns) {
    if (!pattern.endsWith('/*')) {
      if (existsSync(join(rootDir, pattern, 'package.json'))) dirs.push(pattern.replaceAll('\\', '/'));
      continue;
    }
    const base = pattern.slice(0, -2);
    const baseDir = join(rootDir, base);
    if (!existsSync(baseDir)) continue;
    for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue;
      const rel = `${base}/${entry.name}`;
      if (existsSync(join(rootDir, rel, 'package.json'))) dirs.push(rel);
    }
  }
  return dirs;
}

/** Node-style upward `node_modules` resolution, capped at the repository root. */
function resolveModuleDir(rootDir, fromDir, dependencyName) {
  let current = fromDir;
  for (;;) {
    const candidate = join(current, 'node_modules', dependencyName);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (resolve(current) === resolve(rootDir)) return null;
    current = dirname(current);
  }
}

function moduleKey(moduleDir) {
  try {
    return realpathSync(moduleDir);
  } catch {
    return moduleDir;
  }
}

/**
 * Runs the production license compliance gate across every npm workspace.
 * @param {string} rootDir
 */
export function runLicenseChecks(rootDir = process.cwd()) {
  const errors = [];
  const checked = new Set();

  for (const workspace of listWorkspaceDirs(rootDir)) {
    const manifest = readJson(join(rootDir, workspace, 'package.json'));
    if (!manifest) {
      errors.push(`Workspace manifest is missing or unparseable: ${join(workspace, 'package.json')}`);
      continue;
    }

    const queue = declaredDependencies(manifest).map((entry) => ({
      ...entry,
      fromDir: join(rootDir, workspace),
    }));

    while (queue.length > 0) {
      const { name, optional, fromDir } = queue.shift();
      const moduleDir = resolveModuleDir(rootDir, fromDir, name);
      if (!moduleDir) {
        if (!optional) {
          errors.push(
            `Production dependency "${name}" declared by "${workspace}" is not installed — run "npm install" first (license gate must not fail open).`
          );
        }
        continue;
      }

      const key = moduleKey(moduleDir);
      if (checked.has(key)) continue;
      checked.add(key);

      const depManifest = readJson(join(moduleDir, 'package.json'));
      if (!depManifest) continue;

      const license = getLicenseExpression(depManifest);
      if (isProhibitedLicense(license)) {
        errors.push(
          `Package "${name}" (dependency of workspace "${workspace}") is licensed "${license}" — GPL/AGPL/LGPL/CC-BY-NC is prohibited in production dependencies.`
        );
      }

      for (const entry of declaredDependencies(depManifest)) {
        queue.push({ ...entry, fromDir: moduleDir });
      }
    }
  }

  return { ok: errors.length === 0, errors, scannedPackages: checked.size };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = runLicenseChecks(process.cwd());
  if (!result.ok) {
    console.error('[check:licenses] FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`[check:licenses] OK (${result.scannedPackages} production package(s) checked).`);
}
