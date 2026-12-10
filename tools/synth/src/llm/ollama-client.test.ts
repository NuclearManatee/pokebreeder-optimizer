import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaCloudClient } from './ollama-client.ts';

const OK_BODY = JSON.stringify({ message: { content: 'OK' } });

function jsonResponse(content: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(content, { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('B03-M4 · Ollama cooldown/retry timing uses the injected clock consistently', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for the shared 429 cooldown on the injected clock (not Date.now())', async () => {
    vi.useFakeTimers();
    const OFFSET_MS = 60 * 60 * 1000; // injected clock runs 1h ahead of the host clock
    let fetchCalls = 0;
    const client = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      maxRetries: 5,
      // The injected clock is intentionally skewed: any Date.now() mix-up makes the
      // cooldown appear already expired and fires the throttled call immediately.
      now: () => new Date(Date.now() + OFFSET_MS),
      fetchImpl: async () => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return jsonResponse('rate limited', 429, { 'retry-after': '5' });
        }
        return jsonResponse(OK_BODY);
      },
    });

    const throttled = client.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'a' }], maxTokens: 8 });

    // Let the first (429) request land and set the shared cooldown.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchCalls).toBe(1);

    // A follower starting after the cooldown is set must be parked until the
    // retry-after window elapses — measured on the INJECTED clock. If the wait
    // were computed against Date.now() (host clock), the 1h skew would make the
    // cooldown look expired and the second fetch would fire immediately.
    const follower = client.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'b' }], maxTokens: 8 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchCalls).toBe(1);

    // After the cooldown window (measured on the injected clock) both complete.
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(throttled).resolves.toBe('OK');
    await expect(follower).resolves.toBe('OK');
    // throttled: 429 + successful retry; follower: its own request after the cooldown.
    expect(fetchCalls).toBe(3);
  });

  it('retry backoff arithmetic (cooldown bookkeeping) stays on one clock: no premature unblock', async () => {
    vi.useFakeTimers();
    const OFFSET_MS = 5 * 60 * 1000;
    let fetchCalls = 0;
    const client = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      maxRetries: 1,
      now: () => new Date(Date.now() + OFFSET_MS),
      fetchImpl: async () => {
        fetchCalls++;
        return jsonResponse('rate limited', 429, { 'retry-after': '2' });
      },
    });

    const attempt = client.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'a' }], maxTokens: 8 });
    // Attach a rejection handler early so the later fatal 429 is not reported as unhandled.
    attempt.catch(() => {});
    // The retry-after window (2s) must fully elapse before the retry fires even
    // though the host clock disagrees with the injected clock by 5 minutes.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchCalls).toBe(2);
    await expect(attempt).rejects.toThrow(/429/);
  });
});
