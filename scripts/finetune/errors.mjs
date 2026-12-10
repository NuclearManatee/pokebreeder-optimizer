/**
 * Operator-facing exit codes for the B04b finetune CLI.
 * Names are stable; humans and scripts should match on `code`, not on prose.
 */

export const EXIT = {
  OK: 0,
  USER: 1,
  ENV: 2,
  EXTERNAL: 3,
  INTERNAL: 4,
  POD_ACTIVE: 10,
  NOT_VERIFIED: 11,
  STATE: 12,
  INTERRUPTED: 130,
};

const EXIT_BY_CODE = {
  USER: EXIT.USER,
  ENV: EXIT.ENV,
  EXTERNAL: EXIT.EXTERNAL,
  INTERNAL: EXIT.INTERNAL,
  POD_ACTIVE: EXIT.POD_ACTIVE,
  NOT_VERIFIED: EXIT.NOT_VERIFIED,
  STATE: EXIT.STATE,
  INTERRUPTED: EXIT.INTERRUPTED,
};

const CATEGORY_BY_CODE = {
  USER: 'user',
  ENV: 'environment',
  EXTERNAL: 'external',
  INTERNAL: 'internal',
  POD_ACTIVE: 'policy',
  NOT_VERIFIED: 'policy',
  STATE: 'state',
  INTERRUPTED: 'interrupted',
};

export class CliError extends Error {
  constructor(code, message, extras = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = extras.exitCode ?? EXIT_BY_CODE[code] ?? EXIT.INTERNAL;
    this.step = extras.step ?? 'cli';
    this.category = extras.category ?? CATEGORY_BY_CODE[code] ?? 'internal';
  }
}

export function isAlreadyGone(err) {
  const text = String(err?.message ?? err ?? '');
  return /not found|does not exist|already (?:terminated|deleted|gone)|unknown pod/i.test(text);
}
