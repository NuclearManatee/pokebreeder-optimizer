/**
 * Exponential backoff with equal jitter.
 * Community-cloud refusals and operator policy errors are never retried.
 */

import { CliError } from './errors.mjs';

const NON_RETRY_CODES = new Set([
  'RUNPOD_COMMUNITY_FORBIDDEN',
  'POD_ACTIVE',
  'POD_NOT_FOUND',
  'NOT_VERIFIED',
  'STATE',
  'USER',
  'ENV',
  'INTERRUPTED',
]);

export function computeDelayMs(attempt, { baseMs = 500, maxMs = 16_000, factor = 2, jitter = 0 } = {}) {
  if (!Number.isFinite(attempt) || attempt < 0) {
    throw new CliError('INTERNAL', `Retry attempt must be >= 0 (got ${attempt}).`);
  }
  const exp = Math.min(maxMs, baseMs * factor ** attempt);
  const ratio = 0.5 + 0.5 * clamp01(jitter);
  return Math.round(exp * ratio);
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function shouldRetryError(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (NON_RETRY_CODES.has(err.code)) return false;
  if (err instanceof CliError && err.code !== 'EXTERNAL') return false;
  const status = err.status ?? err.statusCode;
  if (status === 400 || status === 401 || status === 403 || status === 404) return false;
  if (status === 429 || (typeof status === 'number' && status >= 500)) return true;
  if (typeof status === 'number' && status >= 400) return false;
  return true;
}

export async function withRetry(fn, options = {}) {
  const retries = options.retries ?? 4;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const jitterFn = options.jitter ?? Math.random;
  const shouldRetry = options.shouldRetry ?? shouldRetryError;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !shouldRetry(err)) throw err;
      const jitter = typeof jitterFn === 'function' ? jitterFn() : jitterFn;
      const delay = computeDelayMs(attempt, {
        baseMs: options.baseMs ?? 500,
        maxMs: options.maxMs ?? 16_000,
        factor: options.factor ?? 2,
        jitter,
      });
      if (options.onRetry) options.onRetry({ attempt, delay, err });
      await sleep(delay);
    }
  }
  throw lastErr;
}
