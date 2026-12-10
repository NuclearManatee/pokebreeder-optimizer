/**
 * GGUF naming and SHA-256 verification.
 * Publish must not run unless every mandatory file matches the training report.
 */

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';

import { CliError } from './errors.mjs';

export const SILLY_BRAIN_FILENAME = 'qwen3.5-0.8b-base.q4_k_m.gguf';
export const CONTRACT_VERSION_RE = /^dsl-v[0-9]+-[a-f0-9]{12}$/;
export const SHA256_RE = /^[a-f0-9]{64}$/;
export const PRODUCTION_MIN_GGUF_BYTES = 100_000_000;

const QUANT_SUFFIX = {
  Q4_K_M: 'q4_k_m',
  Q4_K_S: 'q4_k_s',
  Q3_K_M: 'q3_k_m',
};

export function brainPlusFilename(contractVersion, quant) {
  if (!CONTRACT_VERSION_RE.test(contractVersion ?? '')) {
    throw new CliError('STATE', `Invalid contract_version "${contractVersion}". Expected dsl-v<n>-<12 hex>.`, {
      step: 'fetch',
    });
  }
  const suffix = QUANT_SUFFIX[quant];
  if (!suffix) {
    throw new CliError('STATE', `Invalid quant "${quant}". Expected Q4_K_M, Q4_K_S, or Q3_K_M. IQ* is forbidden.`, {
      step: 'fetch',
    });
  }
  return `pokebreeder-qwen3.5-0.8b-${contractVersion}.${suffix}.gguf`;
}

export function isBrainPlusFilename(filename) {
  return /^pokebreeder-qwen3\.5-0\.8b-dsl-v[0-9]+-[a-f0-9]{12}\.(q4_k_m|q4_k_s|q3_k_m)\.gguf$/.test(filename ?? '');
}

export function assertArtifactName(filename) {
  if (filename === SILLY_BRAIN_FILENAME || isBrainPlusFilename(filename)) return filename;
  throw new CliError(
    'STATE',
    `Refusing unexpected artifact name "${filename}". Expected pokebreeder-qwen3.5-0.8b-<contract_version>.{q4_k_m,q4_k_s,q3_k_m}.gguf or ${SILLY_BRAIN_FILENAME}.`,
    { step: 'fetch' },
  );
}

export function expectedFetchNames(contractVersion, { exportQ4KS = true, exportQ3KM = false } = {}) {
  const names = [brainPlusFilename(contractVersion, 'Q4_K_M')];
  if (exportQ4KS) names.push(brainPlusFilename(contractVersion, 'Q4_K_S'));
  if (exportQ3KM) names.push(brainPlusFilename(contractVersion, 'Q3_K_M'));
  names.push(SILLY_BRAIN_FILENAME);
  return names;
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const input = createReadStream(filePath);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function verifyArtifactFile(filePath, expected, { minBytes = 0 } = {}) {
  const filename = expected?.filename ?? filePath;
  if (!existsSync(filePath)) {
    return { ok: false, filename, reason: 'missing', actualSize: 0, actualSha256: null };
  }
  const actualSize = statSync(filePath).size;
  const actualSha256 = await sha256File(filePath);
  if (actualSize < minBytes) {
    return { ok: false, filename, reason: 'too_small', actualSize, actualSha256, expectedSize: expected?.size_bytes };
  }
  if (expected?.size_bytes != null && actualSize !== expected.size_bytes) {
    return {
      ok: false,
      filename,
      reason: 'size_mismatch',
      actualSize,
      actualSha256,
      expectedSize: expected.size_bytes,
    };
  }
  if (expected?.sha256 && actualSha256 !== expected.sha256.toLowerCase()) {
    return { ok: false, filename, reason: 'sha256_mismatch', actualSize, actualSha256, expectedSha256: expected.sha256 };
  }
  if (expected?.sha256 && !SHA256_RE.test(expected.sha256)) {
    return { ok: false, filename, reason: 'bad_expected_sha256', actualSize, actualSha256 };
  }
  return { ok: true, filename, reason: 'match', actualSize, actualSha256 };
}

export function assertReportArtifacts(report, { contractVersion = null } = {}) {
  if (!report || typeof report !== 'object') {
    throw new CliError('NOT_VERIFIED', 'training-report.json is not an object.', { step: 'fetch' });
  }
  if (!/^train-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$/.test(report.run_id ?? '')) {
    throw new CliError('NOT_VERIFIED', `training-report.json run_id is missing or invalid: ${report.run_id ?? ''}`, {
      step: 'fetch',
    });
  }
  if (contractVersion && report.contract_version !== contractVersion) {
    throw new CliError(
      'NOT_VERIFIED',
      `training-report.json contract_version ${report.contract_version} does not match contracts/prompts.json ${contractVersion}.`,
      { step: 'publish' },
    );
  }
  const artifacts = report.artifacts;
  if (!Array.isArray(artifacts) || artifacts.length < 1) {
    throw new CliError('NOT_VERIFIED', 'training-report.json has no artifacts[].', { step: 'fetch' });
  }
  const quants = new Set();
  for (const art of artifacts) {
    assertArtifactName(art.filename);
    if (!SHA256_RE.test(art.sha256 ?? '')) {
      throw new CliError('NOT_VERIFIED', `Artifact ${art.filename} is missing a 64-hex sha256.`, { step: 'fetch' });
    }
    if (!Number.isInteger(art.size_bytes) || art.size_bytes < 1) {
      throw new CliError('NOT_VERIFIED', `Artifact ${art.filename} has an invalid size_bytes.`, { step: 'fetch' });
    }
    quants.add(art.quant);
  }
  if (!quants.has('Q4_K_M')) {
    throw new CliError('NOT_VERIFIED', 'training-report.json is missing mandatory Q4_K_M.', { step: 'fetch' });
  }
  return report;
}

export function planDownload(localOffset, remoteSize) {
  if (remoteSize == null) return { action: 'missing' };
  if (!Number.isInteger(localOffset) || localOffset < 0) {
    throw new CliError('STATE', `Download offset must be an integer >= 0 (got ${localOffset}).`, { step: 'fetch' });
  }
  if (localOffset > remoteSize) {
    return { action: 'corrupt', localOffset, remoteSize };
  }
  if (localOffset === remoteSize) return { action: 'complete', localOffset, remoteSize };
  return { action: 'resume', offset: localOffset, remaining: remoteSize - localOffset, remoteSize };
}

export function commitPart(partPath, finalPath) {
  rmSync(finalPath, { force: true });
  renameSync(partPath, finalPath);
}

export function localDownloadOffset(finalPath, partPath) {
  if (existsSync(partPath)) return statSync(partPath).size;
  if (existsSync(finalPath)) return statSync(finalPath).size;
  return 0;
}

export function preparePartial(finalPath, partPath, remoteSize) {
  const partExists = existsSync(partPath);
  const finalExists = existsSync(finalPath);
  const partOffset = partExists ? statSync(partPath).size : 0;
  const finalOffset = finalExists ? statSync(finalPath).size : 0;
  if (!partExists && finalExists && finalOffset === remoteSize) {
    return { action: 'complete', offset: finalOffset, target: finalPath };
  }
  if (!partExists && finalExists && finalOffset > remoteSize) {
    return { action: 'corrupt', offset: finalOffset, target: finalPath };
  }
  if (!partExists && finalExists && finalOffset < remoteSize) {
    renameSync(finalPath, partPath);
    return { action: 'resume', offset: finalOffset, target: partPath };
  }
  const offset = partExists ? partOffset : 0;
  return planDownload(offset, remoteSize).action === 'complete'
    ? { action: 'complete', offset, target: finalExists ? finalPath : partPath }
    : { action: planDownload(offset, remoteSize).action, offset, target: partPath };
}
