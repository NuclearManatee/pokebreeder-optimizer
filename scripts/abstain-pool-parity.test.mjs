import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// B02-M09: the ~12-string abstain pool is duplicated between
// packages/core/src/dsl/merge-settings.ts and contracts/prompts.json. This
// parity gate lives in scripts/ (not packages/core/src) because the QG1
// isomorphic-boundary scan bans Node imports inside packages/core/src, even in
// test files.
import { DEFAULT_ABSTAIN_POOL } from '../packages/core/src/dsl/merge-settings.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROMPTS_PATH = join(REPO_ROOT, 'contracts', 'prompts.json');

describe('B02-M09 · static abstain pool / contracts-prompts.json parity', () => {
  it('DEFAULT_ABSTAIN_POOL equals the contracts/prompts.json abstain_pool buckets', () => {
    const prompts = JSON.parse(readFileSync(PROMPTS_PATH, 'utf8'));
    const contractBuckets = prompts.abstain_pool?.buckets ?? {};

    const staticReasons = Object.keys(DEFAULT_ABSTAIN_POOL).sort();
    const contractReasons = Object.keys(contractBuckets).sort();

    // Same bucket set, no drift in either direction.
    expect(staticReasons).toEqual(contractReasons);

    for (const reason of staticReasons) {
      expect([...DEFAULT_ABSTAIN_POOL[reason]]).toEqual(contractBuckets[reason]);
    }
  });
});
