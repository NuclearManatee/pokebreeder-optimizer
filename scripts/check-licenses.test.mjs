import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isProhibitedLicense, runLicenseChecks } from './check-licenses.mjs';

function writeManifest(dir, manifest) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
}

function createFixtureMonorepo() {
  const root = mkdtempSync(join(tmpdir(), 'pokebreeder-licenses-'));
  mkdirSync(join(root, 'packages', 'relate-node'), { recursive: true });
  mkdirSync(join(root, 'apps', 'web'), { recursive: true });

  writeManifest(root, {
    name: 'fixture-root',
    private: true,
    workspaces: ['packages/*', 'apps/*'],
  });
  writeManifest(join(root, 'packages', 'relate-node'), {
    name: '@pokebreeder/relate-node',
    dependencies: { '@relate/relate': '^1.0.0' },
  });
  writeManifest(join(root, 'apps', 'web'), {
    name: '@pokebreeder/web',
    dependencies: {},
  });

  mkdirSync(join(root, 'node_modules', '@relate', 'relate'), { recursive: true });
  writeManifest(join(root, 'node_modules', '@relate', 'relate'), {
    name: '@relate/relate',
    version: '1.0.0',
    license: 'Apache-2.0',
  });
  return root;
}

describe('isProhibitedLicense', () => {
  // These SPDX forms all passed the old exact-string `--failOn "GPL;AGPL;LGPL;CC-BY-NC"` gate.
  it('flags real copyleft SPDX IDs (B00-H01 regression)', () => {
    for (const license of [
      'GPL',
      'GPL-3.0',
      'GPL-2.0-only',
      'GPL-3.0-or-later',
      'GPLv2',
      'AGPL-3.0',
      'AGPL-3.0-only',
      'LGPL-2.1',
      'LGPL-2.1-or-later',
      'GNU General Public License v3 (GPL-3.0)',
      'GNU Lesser General Public License',
      'CC-BY-NC-4.0',
      'CC-BY-NC-SA-4.0',
    ]) {
      expect(isProhibitedLicense(license), `expected "${license}" to be prohibited`).toBe(true);
    }
  });

  it('allows permissive SPDX IDs', () => {
    for (const license of [
      'MIT',
      'Apache-2.0',
      'BSD-2-Clause',
      'BSD-3-Clause',
      'ISC',
      '0BSD',
      'SIL-OFL-1.1',
      'Unlicense',
      'CC0-1.0',
      '(MIT OR Apache-2.0)',
      'Apache-2.0 WITH LLVM-exception',
    ]) {
      expect(isProhibitedLicense(license), `expected "${license}" to be allowed`).toBe(false);
    }
  });

  it('conservatively rejects copyleft tokens inside SPDX AND/OR expressions', () => {
    expect(isProhibitedLicense('MIT OR GPL-3.0')).toBe(true);
    expect(isProhibitedLicense('BSD-3-Clause OR LGPL-2.1')).toBe(true);
    expect(isProhibitedLicense('MIT AND GPL-3.0')).toBe(true);
    expect(isProhibitedLicense('MIT AND Apache-2.0')).toBe(false);
  });
});

describe('runLicenseChecks', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = createFixtureMonorepo();
  });

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes on a clean fixture monorepo and scans workspace production deps', () => {
    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.scannedPackages).toBe(1);
  });

  it('fails when a workspace declares a GPL-3.0 dependency (B00-H01/B00-H02 regression)', () => {
    writeManifest(join(tmpDir, 'packages', 'relate-node'), {
      name: '@pokebreeder/relate-node',
      dependencies: { '@relate/relate': '^1.0.0', 'gpl-lib': '^1.0.0' },
    });
    mkdirSync(join(tmpDir, 'node_modules', 'gpl-lib'), { recursive: true });
    writeManifest(join(tmpDir, 'node_modules', 'gpl-lib'), {
      name: 'gpl-lib',
      version: '1.0.0',
      license: 'GPL-3.0',
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('gpl-lib') && e.includes('GPL-3.0'))).toBe(true);
  });

  it('fails when a CC-BY-NC dependency is declared by any workspace', () => {
    writeManifest(join(tmpDir, 'apps', 'web'), {
      name: '@pokebreeder/web',
      dependencies: { 'nc-lib': '^1.0.0' },
    });
    mkdirSync(join(tmpDir, 'node_modules', 'nc-lib'), { recursive: true });
    writeManifest(join(tmpDir, 'node_modules', 'nc-lib'), {
      name: 'nc-lib',
      version: '1.0.0',
      license: 'CC-BY-NC-4.0',
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('nc-lib') && e.includes('CC-BY-NC-4.0'))).toBe(true);
  });

  it('detects copyleft resolved from a workspace-local node_modules directory', () => {
    writeManifest(join(tmpDir, 'packages', 'relate-node'), {
      name: '@pokebreeder/relate-node',
      dependencies: { 'nested-lib': '^1.0.0' },
    });
    mkdirSync(join(tmpDir, 'packages', 'relate-node', 'node_modules', 'nested-lib'), { recursive: true });
    writeManifest(join(tmpDir, 'packages', 'relate-node', 'node_modules', 'nested-lib'), {
      name: 'nested-lib',
      version: '1.0.0',
      license: 'LGPL-2.1-or-later',
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('nested-lib') && e.includes('LGPL-2.1-or-later'))).toBe(true);
  });

  it('detects a transitive copyleft dependency of a workspace dependency', () => {
    writeManifest(join(tmpDir, 'node_modules', '@relate', 'relate'), {
      name: '@relate/relate',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { 'transitive-lib': '^1.0.0' },
    });
    mkdirSync(join(tmpDir, 'node_modules', 'transitive-lib'), { recursive: true });
    writeManifest(join(tmpDir, 'node_modules', 'transitive-lib'), {
      name: 'transitive-lib',
      version: '1.0.0',
      license: 'AGPL-3.0-only',
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('transitive-lib') && e.includes('AGPL-3.0-only'))).toBe(true);
  });

  it('fails closed when a required production dependency is not installed', () => {
    writeManifest(join(tmpDir, 'packages', 'relate-node'), {
      name: '@pokebreeder/relate-node',
      dependencies: { '@relate/relate': '^1.0.0', 'missing-lib': '^1.0.0' },
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('missing-lib') && e.includes('not installed'))).toBe(true);
  });

  it('tolerates optional dependencies that are not installed', () => {
    writeManifest(join(tmpDir, 'packages', 'relate-node'), {
      name: '@pokebreeder/relate-node',
      dependencies: { '@relate/relate': '^1.0.0' },
      optionalDependencies: { 'platform-only-lib': '^1.0.0' },
    });

    const result = runLicenseChecks(tmpDir);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
