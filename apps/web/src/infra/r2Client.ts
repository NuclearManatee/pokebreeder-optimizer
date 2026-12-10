import { InfraError } from './errors';

/** 5 s reachability budget from domain-infra-wasm-r2 §3.1. */
export const R2_HEAD_TIMEOUT_MS = 5_000;

export interface AssetHead {
  url: string;
  etag: string | null;
  sizeBytes: number | null;
  acceptRangesBytes: boolean;
}

export interface R2ClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Upper bound for Retry-After so a hostile/misconfigured header cannot park a download for hours. */
export const MAX_RETRY_DELAY_MS = 30_000;

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function resolveFetch(options: R2ClientOptions): typeof fetch {
  return options.fetchImpl ?? fetch;
}

/**
 * B02 P2: only HTTP(S) requests are ever issued from the browser. A non-HTTP(S)
 * URL (file:, data:, ftp:, extension schemes) is a manifest/injection bug —
 * reject it before touching the network instead of letting fetch fail opaquely.
 */
export function assertHttpUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InfraError('INVALID_URL', `URL is not parseable: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new InfraError('INVALID_URL', `Non-HTTP(S) URL rejected (${parsed.protocol}): ${url}`);
  }
}

/**
 * HEAD probe used before any download. Corporate proxies that silently drop
 * `.gguf`/seed requests surface here as R2_UNREACHABLE instead of an endless
 * spinner (domain-infra-wasm-r2 §4).
 */
export async function headAsset(url: string, options: R2ClientOptions = {}): Promise<AssetHead> {
  assertHttpUrl(url);
  const fetchImpl = resolveFetch(options);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? R2_HEAD_TIMEOUT_MS);

  try {
    const response = await fetchImpl(url, { method: 'HEAD', signal: controller.signal });
    if (!response.ok) {
      throw new InfraError('R2_UNREACHABLE', `HEAD ${url} failed: HTTP ${response.status}`);
    }
    const length = response.headers.get('content-length');
    const rawEtag = response.headers.get('etag');
    return {
      url,
      // Weak validators are ignored by If-Range, so treat them as absent and
      // fail fast instead of silently restarting from zero on every resume.
      etag: rawEtag && !rawEtag.startsWith('W/') ? rawEtag : null,
      sizeBytes: length === null ? null : Number(length),
      acceptRangesBytes: (response.headers.get('accept-ranges') ?? '').toLowerCase() === 'bytes',
    };
  } catch (err) {
    if (err instanceof InfraError) throw err;
    throw new InfraError('R2_UNREACHABLE', `HEAD ${url} failed: ${String(err)}`, { cause: err });
  } finally {
    clearTimeout(timeout);
  }
}

export interface RangeRequestOptions extends R2ClientOptions {
  offset: number;
  etag: string;
  signal?: AbortSignal;
  maxRetries?: number;
}

export interface RangeResult {
  response: Response;
  /** True when the server ignored `If-Range` (HTTP 200): the caller must restart at offset 0. */
  restarted: boolean;
}

/**
 * Resumable range request: `Range: bytes=<offset>-` + `If-Range: <ETag>`.
 * A changed ETag yields HTTP 200 (restart); 429/5xx are retried with backoff.
 */
export async function fetchRange(url: string, options: RangeRequestOptions): Promise<RangeResult> {
  assertHttpUrl(url);
  const fetchImpl = resolveFetch(options);
  const sleep = options.sleep ?? defaultSleep;
  const maxRetries = options.maxRetries ?? 3;

  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl(url, {
      headers: { Range: `bytes=${options.offset}-`, 'If-Range': options.etag },
      signal: options.signal,
    });

    if (response.status === 206) return { response, restarted: false };
    if (response.status === 200) return { response, restarted: true };
    if (response.status === 416) {
      throw new InfraError('RANGE_UNSUPPORTED', `Range ${options.offset}- rejected by ${url}`);
    }

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= maxRetries) {
      throw new InfraError('R2_UNREACHABLE', `Range ${options.offset}- on ${url} failed: HTTP ${response.status}`);
    }
    const retryAfter = Number(response.headers.get('retry-after'));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 250 * 2 ** attempt;
    await sleep(Math.min(delay, MAX_RETRY_DELAY_MS), options.signal);
  }
}
