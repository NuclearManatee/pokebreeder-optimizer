import { describe, expect, it } from 'vitest';
import {
  assertModelAllowed,
  evaluateOffPeakGuard,
  isDeepSeekPeakUtc,
  msUntilNextOffPeakUtc,
  OFFPEAK_EXIT_CODE,
  OffPeakBlockedError,
  ProhibitedModelError,
} from './offpeak-guard.ts';
import { OllamaCloudClient } from './ollama-client.ts';
import { assignTeacherModel } from './teacher-router.ts';

describe('D2 · UTC Off-Peak Guard & Multi-Teacher Router', () => {
  it('allows/blocks DeepSeek accurately at exact Mon–Fri UTC boundaries and weekends', () => {
    // Tuesday 2026-12-08
    expect(isDeepSeekPeakUtc(new Date('2026-12-08T11:49:59Z'))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date('2026-12-08T11:50:00Z'))).toBe(true);
    expect(isDeepSeekPeakUtc(new Date('2026-12-08T18:04:59Z'))).toBe(true);
    expect(isDeepSeekPeakUtc(new Date('2026-12-08T18:05:00Z'))).toBe(false);

    // Saturday 2026-12-12 14:00 UTC -> weekend always off-peak
    expect(isDeepSeekPeakUtc(new Date('2026-12-12T14:00:00Z'))).toBe(false);
    // Sunday 2026-12-13 15:00 UTC -> weekend always off-peak
    expect(isDeepSeekPeakUtc(new Date('2026-12-13T15:00:00Z'))).toBe(false);
  });

  it('keeps gpt-oss:120b and gemma4 unblocked during weekday peak UTC hours', () => {
    const peak = new Date('2026-12-08T14:30:00Z');
    expect(evaluateOffPeakGuard('deepseek-v4.1-flash', { now: peak }).allowed).toBe(false);
    expect(evaluateOffPeakGuard('deepseek-v4.1-flash', { now: peak, allowPeak: true }).allowed).toBe(true);
    expect(evaluateOffPeakGuard('gpt-oss:120b', { now: peak }).allowed).toBe(true);
    expect(evaluateOffPeakGuard('gemma4', { now: peak }).allowed).toBe(true);
    expect(msUntilNextOffPeakUtc(new Date('2026-12-08T18:00:00Z'))).toBe(5 * 60 * 1000);
  });

  it('rejects prohibited models (glm-5.4, glm-5.3) and unknown models', () => {
    expect(() => assertModelAllowed('glm-5.4')).toThrow(ProhibitedModelError);
    expect(() => assertModelAllowed('glm-5.3')).toThrow(ProhibitedModelError);
    expect(() => assertModelAllowed('gpt-4o')).toThrow(ProhibitedModelError);
  });

  it('aborts DeepSeek chat on dequeue at 11:50 UTC with exit code 75 when waitOffPeak=false', async () => {
    const client = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      now: () => new Date('2026-12-08T11:50:00Z'),
      fetchImpl: async () => {
        throw new Error('fetch should not be called inside peak window');
      },
    });

    await expect(
      client.chat({
        model: 'deepseek-v4.1-flash',
        messages: [{ role: 'user', content: 'hi' }],
      })
    ).rejects.toThrow(OffPeakBlockedError);
    expect(OFFPEAK_EXIT_CODE).toBe(75);
    expect(client.isPeakDrainActive()).toBe(true);
  });

  it('assigns 100% deepseek in mini/pilot and ~85/15 weighted mix in full mode', () => {
    for (let i = 0; i < 40; i++) {
      expect(assignTeacherModel('colloquial_slang', i, 'pilot')).toBe('deepseek-v4.1-flash');
      expect(assignTeacherModel('colloquial_slang', i, 'mini')).toBe('deepseek-v4.1-flash');
    }

    let deepseekCount = 0;
    const total = 1000;
    for (let i = 0; i < total; i++) {
      if (assignTeacherModel('multi_constraint', i, 'full') === 'deepseek-v4.1-flash') {
        deepseekCount++;
      }
    }
    expect(deepseekCount).toBe(850);
  });

  it('enforces OllamaCloudClient hard cap concurrency <= 3 even when higher concurrency is requested', async () => {
    let active = 0;
    let maxActive = 0;
    const client = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      concurrency: 32, // hard-clamped to 3 per Ollama Cloud Pro invariant
      now: () => new Date('2026-12-08T19:30:00Z'),
      fetchImpl: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 25));
        active--;
        return new Response(JSON.stringify({ message: { content: 'OK' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    await Promise.all(
      Array.from({ length: 12 }, () =>
        client.chat({
          model: 'deepseek-v4.1-flash',
          messages: [{ role: 'user', content: 'hi' }],
        })
      )
    );
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBe(3);
  });
});
