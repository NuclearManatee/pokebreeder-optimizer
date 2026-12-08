import pLimit from 'p-limit';
import type { AllowedModel } from '../types.ts';
import {
  assertModelAllowed,
  evaluateOffPeakGuard,
  OffPeakBlockedError,
} from './offpeak-guard.ts';

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaChatRequest {
  model: AllowedModel;
  messages: OllamaChatMessage[];
  temperature?: number;
  topP?: number;
  format?: Record<string, unknown>;
  maxTokens?: number;
  think?: boolean;
}

export interface OllamaClientOptions {
  apiKey?: string;
  baseUrl?: string;
  concurrency?: number;
  maxRetries?: number;
  allowPeak?: boolean;
  waitOffPeak?: boolean;
  timeoutMs?: number;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  onLog?: (message: string) => void;
}

export class OllamaAuthOrQuotaError extends Error {
  readonly status: number;

  constructor(status: number, body: string) {
    super(`Ollama Cloud API fatal HTTP ${status}: ${body.slice(0, 240)}`);
    this.name = 'OllamaAuthOrQuotaError';
    this.status = status;
  }
}

export const DEFAULT_OLLAMA_CONCURRENCY = 3;
export const MAX_OLLAMA_CONCURRENCY = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OllamaCloudClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly limit: ReturnType<typeof pLimit>;
  private readonly maxRetries: number;
  private readonly allowPeak: boolean;
  private readonly waitOffPeak: boolean;
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly onLog?: (message: string) => void;
  private peakDrainTriggered = false;

  constructor(options: OllamaClientOptions = {}) {
    const key = options.apiKey ?? process.env.OLLAMA_API_KEY ?? '';
    if (!key) {
      throw new Error('Missing OLLAMA_API_KEY in environment or .env.local.');
    }
    this.apiKey = key;
    this.baseUrl = (options.baseUrl ?? 'https://ollama.com/api/chat').replace(/\/+$/, '');
    const cappedConcurrency = Math.min(
      Math.max(1, Math.floor(options.concurrency ?? DEFAULT_OLLAMA_CONCURRENCY)),
      MAX_OLLAMA_CONCURRENCY
    );
    this.limit = pLimit(cappedConcurrency);
    this.maxRetries = options.maxRetries ?? 5;
    this.allowPeak = Boolean(options.allowPeak);
    this.waitOffPeak = Boolean(options.waitOffPeak);
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onLog = options.onLog;
  }

  isPeakDrainActive(): boolean {
    return this.peakDrainTriggered;
  }

  /**
   * Pre-flight guard before starting a batch containing `deepseek-v4.1-flash`.
   */
  async assertOrWaitPreFlight(model: AllowedModel): Promise<void> {
    assertModelAllowed(model);
    const decision = evaluateOffPeakGuard(model, {
      allowPeak: this.allowPeak,
      now: this.now(),
    });
    if (decision.allowed) return;
    if (!this.waitOffPeak) {
      throw new OffPeakBlockedError(model, this.now());
    }
    this.onLog?.(`[offpeak-guard] Pre-flight waiting ${Math.ceil(decision.waitMs / 1000)}s until 18:05 UTC...`);
    await sleep(decision.waitMs + 1000);
  }

  /**
   * Executes a single chat completion bounded by `p-limit(<=3)` and per-task UTC off-peak guard.
   */
  async chat(request: OllamaChatRequest): Promise<string> {
    assertModelAllowed(request.model);

    return this.limit(async () => {
      // Per-task dequeue off-peak check
      while (true) {
        const currentNow = this.now();
        const decision = evaluateOffPeakGuard(request.model, {
          allowPeak: this.allowPeak,
          now: currentNow,
        });
        if (decision.allowed) break;
        if (!this.waitOffPeak) {
          this.peakDrainTriggered = true;
          throw new OffPeakBlockedError(request.model, currentNow);
        }
        this.onLog?.(
          `[offpeak-guard] Dequeue paused at ${currentNow.toISOString()}; waiting ${Math.ceil(decision.waitMs / 1000)}s until 18:05 UTC...`
        );
        await sleep(Math.min(decision.waitMs + 1000, 60_000));
      }

      const payload: Record<string, unknown> = {
        model: request.model,
        messages: request.messages,
        stream: false,
        think: request.think ?? false,
        options: {
          temperature: request.temperature ?? 0,
          ...(request.topP !== undefined ? { top_p: request.topP } : {}),
          ...(request.maxTokens !== undefined ? { num_predict: request.maxTokens } : {}),
        },
        ...(request.format ? { format: request.format } : {}),
      };

      let lastErr: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), this.timeoutMs);
          try {
            const res = await this.fetchImpl(this.baseUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.apiKey}`,
              },
              body: JSON.stringify(payload),
              signal: controller.signal,
            });

            if (res.status === 401 || res.status === 403 || res.status === 402) {
              const errBody = await res.text();
              throw new OllamaAuthOrQuotaError(res.status, errBody);
            }

            if (res.status === 429 || res.status >= 500) {
              const errBody = await res.text();
              const retryAfterRaw = res.headers?.get?.('retry-after');
              const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
              const retryErr = new Error(
                `Retryable HTTP ${res.status}: ${errBody.slice(0, 200)}`
              ) as Error & { retryDelayMs?: number };
              if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
                retryErr.retryDelayMs = Math.min(retryAfterSec * 1000, 30_000);
              }
              throw retryErr;
            }

            if (!res.ok) {
              const errBody = await res.text();
              throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`);
            }

            const data = (await res.json()) as {
              message?: { content?: string };
              response?: string;
            };
            const content = data.message?.content ?? data.response;
            if (typeof content !== 'string' || content.trim().length === 0) {
              throw new Error('Ollama response returned empty message content.');
            }
            return content.trim();
          } finally {
            clearTimeout(timer);
          }
        } catch (err) {
          lastErr = err;
          if (err instanceof OllamaAuthOrQuotaError || err instanceof OffPeakBlockedError) {
            throw err;
          }
          if (attempt >= this.maxRetries) {
            break;
          }
          const hintedMs = (err as { retryDelayMs?: number }).retryDelayMs;
          const baseDelay = hintedMs ?? Math.min(1000 * 2 ** attempt, 16_000);
          const jitter = Math.floor(Math.random() * 400);
          await sleep(baseDelay + jitter);
        }
      }

      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    });
  }
}
