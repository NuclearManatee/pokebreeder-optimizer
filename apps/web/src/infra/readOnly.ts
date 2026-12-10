import { ReadOnlyCypherError, assertReadOnlyCypher as assertCoreReadOnlyCypher } from '@pokebreeder/core';

import { InfraError } from './errors';

/**
 * Fail-closed guard for user-supplied Cypher (Cypher Console, diag harness,
 * worker query boundary).
 *
 * SEC-F1 / R2-B07a1-2: this is a thin adapter over `@pokebreeder/core`'s
 * `assertReadOnlyCypher` — an allowlist of §3.3 read clauses with
 * literal/comment/backtick stripping and multi-statement rejection — not the
 * former regex blocklist. Hydration statements are executed internally on the
 * writable handle and never pass through here.
 */
export function assertReadOnlyCypher(cypher: string): void {
  try {
    assertCoreReadOnlyCypher(cypher);
  } catch (err) {
    if (err instanceof ReadOnlyCypherError) {
      throw new InfraError('READ_ONLY_VIOLATION', err.message, { cause: err });
    }
    throw err;
  }
}

/** Hard byte cap for one user Cypher request at the worker boundary. */
const MAX_CYPHER_LENGTH = 16 * 1024;
/** Hard cap on the number of user params (the engine receives a JSON wire payload). */
const MAX_PARAM_COUNT = 100;
/** Params may be scalars or lists (up to two levels); deeper nesting is rejected. */
const MAX_PARAM_DEPTH = 2;

/**
 * SEC-F6: the worker validates the full query request shape at its boundary —
 * a hostile main thread is not trusted to send well-typed input, and
 * `JSON.stringify` must never see functions/bigints/symbols (it silently
 * drops or throws on them, corrupting the wire payload).
 */
export type SafeQueryParams = Record<string, unknown>;

function isAllowedParamValue(value: unknown, depth: number): boolean {
  if (value === null) return true;
  switch (typeof value) {
    case 'string':
      return true;
    case 'number':
      return Number.isFinite(value);
    case 'boolean':
      return true;
    default:
      // undefined, bigint, symbol, function, object (other than arrays): never
      // a legal engine param.
      if (!Array.isArray(value)) return false;
      if (depth >= MAX_PARAM_DEPTH) return false;
      return value.every((element) => isAllowedParamValue(element, depth + 1));
  }
}

function assertValidParams(params: unknown): asserts params is SafeQueryParams | undefined {
  if (params === undefined) return;
  if (params === null || Array.isArray(params) || typeof params !== 'object') {
    throw new InfraError('READ_ONLY_VIOLATION', 'Query params must be an object of scalars/lists');
  }
  const entries = Object.entries(params as Record<string, unknown>);
  if (entries.length > MAX_PARAM_COUNT) {
    throw new InfraError('READ_ONLY_VIOLATION', `Too many query params (${entries.length} > ${MAX_PARAM_COUNT})`);
  }
  for (const [key, value] of entries) {
    if (!isAllowedParamValue(value, 0)) {
      throw new InfraError('READ_ONLY_VIOLATION', `Query param "${key}" is not a scalar or list of scalars`);
    }
  }
}

/**
 * Validates a complete worker query request: shape/type of the Cypher string
 * and params (SEC-F6), then the read-only Cypher allowlist (SEC-F1). This is
 * the single entry point `relate.worker.ts` runs before anything reaches the
 * RelateDb engine.
 */
export function assertSafeQueryRequest(cypher: unknown, params: unknown = undefined): void {
  if (typeof cypher !== 'string') {
    throw new InfraError('READ_ONLY_VIOLATION', 'Cypher query must be a string');
  }
  if (cypher.length > MAX_CYPHER_LENGTH) {
    throw new InfraError('READ_ONLY_VIOLATION', `Cypher query exceeds ${MAX_CYPHER_LENGTH} bytes`);
  }
  assertReadOnlyCypher(cypher);
  assertValidParams(params);
}
