/**
 * B04b cloud policy: Secure Cloud / On-Demand only.
 * Community Cloud is never attempted and must not be retried.
 */

import { CliError, EXIT } from './errors.mjs';

export const SECURE_CLOUD = 'SECURE';

export function resolveCloudOrder(cloud = SECURE_CLOUD) {
  const tier = String(cloud ?? SECURE_CLOUD).toUpperCase();
  if (tier === 'COMMUNITY') {
    throw new CliError(
      'RUNPOD_COMMUNITY_FORBIDDEN',
      'Refusing RunPod Community Cloud (RUNPOD_COMMUNITY_FORBIDDEN). B04b goes directly to Secure Cloud / On-Demand. There is no Community attempt and no retry on it.',
      { step: 'launch', exitCode: EXIT.USER, category: 'user' },
    );
  }
  if (tier !== SECURE_CLOUD) {
    throw new CliError('USER', `Invalid --cloud "${cloud}". Expected SECURE.`, { step: 'launch' });
  }
  return [SECURE_CLOUD];
}

const POD_SECRET_KEYS = [
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_STAGING_PREFIX',
  'RUNPOD_API_KEY',
  'OLLAMA_API_KEY',
];

export function podForwardEnv(env = {}) {
  const copy = { ...env };
  for (const key of POD_SECRET_KEYS) delete copy[key];
  return copy;
}
