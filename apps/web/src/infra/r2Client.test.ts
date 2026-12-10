import { describe, expect, it, vi } from 'vitest';

import { fetchRange, headAsset } from './r2Client';

const URL = 'https://r2.test/poke-breeder-test/db/pokedex-seed-0123456789ab.json.gz';

function headResponse(headers: Record<string, string>, status = 200): Response {
  return new Response(null, { status, headers });
}

describe('headAsset', () => {
  it('returns ETag, size and Accept-Ranges', async () => {
    const fetchImpl = vi.fn(async () =>
      headResponse({ etag: '"abc"', 'content-length': '375268', 'accept-ranges': 'bytes' }),
    );
    await expect(headAsset(URL, { fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toEqual({
      url: URL,
      etag: '"abc"',
      sizeBytes: 375268,
      acceptRangesBytes: true,
    });
  });

  it('maps HTTP failures to R2_UNREACHABLE', async () => {
    const fetchImpl = vi.fn(async () => headResponse({}, 404));
    await expect(headAsset(URL, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'R2_UNREACHABLE',
    });
  });

  it('maps network failures to R2_UNREACHABLE', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(headAsset(URL, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'R2_UNREACHABLE',
    });
  });

  it('aborts after the 5 s budget', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    await expect(
      headAsset(URL, { fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 10 }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
  });
});

describe('fetchRange', () => {
  it('sends Range and If-Range and accepts 206', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2]), { status: 206 }));
    const result = await fetchRange(URL, {
      offset: 1024,
      etag: '"abc"',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.restarted).toBe(false);
    expect(fetchImpl).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({ headers: { Range: 'bytes=1024-', 'If-Range': '"abc"' } }),
    );
  });

  it('signals restart when the ETag changed (HTTP 200)', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    await expect(
      fetchRange(URL, { offset: 10, etag: '"old"', fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).resolves.toMatchObject({ restarted: true });
  });

  it('retries 429 honoring Retry-After, then succeeds', async () => {
    const responses = [
      new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }),
      new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }),
      new Response(new Uint8Array([1]), { status: 206 }),
    ];
    const fetchImpl = vi.fn(async () => responses.shift()!);
    const sleep = vi.fn(async () => {});
    const result = await fetchRange(URL, {
      offset: 0,
      etag: '"abc"',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });
    expect(result.response.status).toBe(206);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(1000, undefined);
  });

  it('caps an unbounded Retry-After and passes the abort signal to the backoff', async () => {
    const fetchImpl = vi.fn(async () => new Response('slow down', { status: 429, headers: { 'retry-after': '3600' } }));
    const sleep = vi.fn(async () => {});
    const controller = new AbortController();
    await expect(
      fetchRange(URL, {
        offset: 0,
        etag: '"abc"',
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
        signal: controller.signal,
        maxRetries: 1,
      }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
    expect(sleep).toHaveBeenCalledWith(30_000, controller.signal);
  });

  it('treats a weak ETag as unusable for If-Range', async () => {
    const fetchImpl = vi.fn(async () => headResponse({ etag: 'W/"weak"', 'accept-ranges': 'bytes' }));
    await expect(headAsset(URL, { fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toMatchObject({
      etag: null,
    });
  });

  it('fails with R2_UNREACHABLE after retries are exhausted', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 503 }));
    await expect(
      fetchRange(URL, {
        offset: 0,
        etag: '"abc"',
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        maxRetries: 1,
      }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('maps 416 to RANGE_UNSUPPORTED', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 416 }));
    await expect(
      fetchRange(URL, { offset: 999_999, etag: '"abc"', fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'RANGE_UNSUPPORTED' });
  });
});

describe('URL scheme guard (B02 P2)', () => {
  it.each(['file:///etc/passwd', 'data:text/plain,hi', 'ftp://r2.test/seed.gz', 'chrome-extension://abc/x.gz'])(
    'headAsset rejects non-HTTP(S) %s without fetching',
    async (bad) => {
      const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
      await expect(headAsset(bad, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toMatchObject({
        code: 'INVALID_URL',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('headAsset rejects a malformed URL without fetching', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    await expect(headAsset('not a url', { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fetchRange rejects non-HTTP(S) URLs without fetching', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 206 }));
    await expect(
      fetchRange('file:///pokedex-seed-0123456789ab.json.gz', {
        offset: 0,
        etag: '"abc"',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
