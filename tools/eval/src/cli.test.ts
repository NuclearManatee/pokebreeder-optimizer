import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseArgs } from './cli.ts';

describe('B05 D2 · parseArgs --models resolution', () => {
  let dir: string;
  let previousInitCwd: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eval-cli-'));
    previousInitCwd = process.env.INIT_CWD;
    writeFileSync(
      join(dir, 'models-config.json'),
      JSON.stringify({
        models: [
          {
            role: 'silly_brain',
            quant: 'Q4_K_M',
            path: 'artifacts/models/base.gguf',
            trainingRunId: null,
          },
        ],
      }),
      'utf8',
    );
  });

  afterEach(() => {
    if (previousInitCwd === undefined) delete process.env.INIT_CWD;
    else process.env.INIT_CWD = previousInitCwd;
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves a relative --models path against the npm invocation directory (INIT_CWD)', () => {
    process.env.INIT_CWD = dir;
    const args = parseArgs(['--models', 'models-config.json']);
    expect(args.models).toHaveLength(1);
    expect(args.models[0]?.role).toBe('silly_brain');
  });
});
