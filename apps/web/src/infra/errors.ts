import type { EngineErrorCode } from '@pokebreeder/core';

/** Error codes raised by the browser platform layer (B07a1). */
export type InfraErrorCode =
  | EngineErrorCode
  | 'MANIFEST_INVALID'
  | 'SEED_INTEGRITY'
  | 'OPFS_UNAVAILABLE'
  | 'RANGE_UNSUPPORTED'
  | 'READ_ONLY_VIOLATION'
  | 'INVALID_URL'
  | 'PAUSED'
  | 'MEMORY_EJECTED';

/** Typed, serializable error shared by the main thread and the RelateDB worker. */
export class InfraError extends Error {
  readonly code: InfraErrorCode;

  constructor(code: InfraErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'InfraError';
    this.code = code;
  }
}

export function isInfraError(err: unknown): err is InfraError {
  return err instanceof InfraError;
}

/** Normalizes any thrown value into an InfraError without losing the original cause. */
export function toInfraError(err: unknown, fallback: InfraErrorCode = 'WASM_TRAP'): InfraError {
  if (isInfraError(err)) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new InfraError(fallback, message, { cause: err });
}
