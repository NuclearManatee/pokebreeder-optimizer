/**
 * B05 D2 · Managed llama-server process helpers (pure parts only).
 */
import { describe, expect, it } from 'vitest';
import {
  buildLlamaServerArgs,
  findFreePort,
  waitForHealth,
} from './llama-server-process.ts';

describe('B05 D2 · llama-server-process', () => {
  it('builds stateless server argv (one slot, q8_0 KV cache)', () => {
    const args = buildLlamaServerArgs({ modelPath: 'm.gguf', port: 18080 });
    expect(args.slice(0, 2)).toEqual(['-m', 'm.gguf']);
    expect(args).toContain('--port');
    expect(args[args.indexOf('--port') + 1]).toBe('18080');
    expect(args[args.indexOf('--parallel') + 1]).toBe('1');
    expect(args[args.indexOf('--cache-type-k') + 1]).toBe('q8_0');
    expect(args[args.indexOf('--cache-type-v') + 1]).toBe('q8_0');
  });

  it('allocates a free loopback port', async () => {
    const port = await findFreePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65536);
  });

  it('resolves as soon as /health returns 200', async () => {
    await expect(
      waitForHealth('http://127.0.0.1:1', {
        timeoutMs: 1_000,
        intervalMs: 5,
        fetchImpl: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      })
    ).resolves.toBeUndefined();
  });

  it('fails closed when the server never becomes healthy', async () => {
    await expect(
      waitForHealth('http://127.0.0.1:1', {
        timeoutMs: 60,
        intervalMs: 5,
        fetchImpl: (async () => {
          throw new Error('ECONNREFUSED');
        }) as typeof fetch,
      })
    ).rejects.toThrow(/did not become healthy/);
  });
});
