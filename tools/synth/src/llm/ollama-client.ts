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
  /** Per-request timeout override (multi-hop prose can take far longer than a DSL call). */
  timeoutMs?: number;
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
  private cooldownUntilMs = 0;
  private lastGuardLogKey: string | null = null;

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
  /**
   * Waits for the off-peak window OUTSIDE the concurrency slot so sleeping
   * DeepSeek calls never starve legal `gpt-oss`/`gemma4` work. Logs once per
   * state change instead of once per slot per minute.
   */
  private async waitForOffPeakOutsideSlot(model: AllowedModel): Promise<void> {
    while (true) {
      const currentNow = this.now();
      const decision = evaluateOffPeakGuard(model, {
        allowPeak: this.allowPeak,
        now: currentNow,
      });
      if (decision.allowed) {
        if (this.lastGuardLogKey !== null) {
          this.onLog?.(`[offpeak-guard] Window open at ${currentNow.toISOString()}; resuming.`);
          this.lastGuardLogKey = null;
        }
        return;
      }
      if (!this.waitOffPeak) {
        this.peakDrainTriggered = true;
        throw new OffPeakBlockedError(model, currentNow);
      }
      const waitKey = `wait:${Math.ceil(decision.waitMs / 60_000)}`;
      if (this.lastGuardLogKey !== waitKey) {
        this.onLog?.(
          `[offpeak-guard] Waiting ${Math.ceil(decision.waitMs / 1000)}s until 18:05 UTC (${currentNow.toISOString()})...`
        );
        this.lastGuardLogKey = waitKey;
      }
      await sleep(Math.min(decision.waitMs + 1000, 60_000));
    }
  }

  private async waitForCooldownOutsideSlot(): Promise<void> {
    // Injected clock only: mixing in Date.now() would compute the wait against a
    // different time source than the one that set `cooldownUntilMs`.
    const waitMs = this.cooldownUntilMs - this.now().getTime();
    if (waitMs > 0) await sleep(waitMs);
  }

  /**
   * Executes a chat completion bounded by `p-limit(<=3)`. The per-task UTC guard
   * is re-evaluated at dequeue; if the peak window opened mid-batch it throws
   * `OffPeakBlockedError` so the slot is released, and `--wait-offpeak` retries
   * after waiting outside the slot.
   */
  async chat(request: OllamaChatRequest): Promise<string> {
    assertModelAllowed(request.model);

    while (true) {
      await this.waitForOffPeakOutsideSlot(request.model);
      await this.waitForCooldownOutsideSlot();
      try {
        return await this.limit(() => this.executeChat(request));
      } catch (err) {
        if (err instanceof OffPeakBlockedError && this.waitOffPeak) continue;
        throw err;
      }
    }
  }

  private async executeChat(request: OllamaChatRequest): Promise<string> {
    const currentNow = this.now();
    const decision = evaluateOffPeakGuard(request.model, {
      allowPeak: this.allowPeak,
      now: currentNow,
    });
    if (!decision.allowed) {
      this.peakDrainTriggered = true;
      throw new OffPeakBlockedError(request.model, currentNow);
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
        const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? this.timeoutMs);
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
            message?: { content?: string; thinking?: string };
            response?: string;
            done_reason?: string;
            eval_count?: number;
            prompt_eval_count?: number;
          };
          // `||` (not `??`): an empty message.content must still fall back to response.
          const content = data.message?.content || data.response;
          if (typeof content !== 'string' || content.trim().length === 0) {
            const diag = [
              `model=${request.model}`,
              `done_reason=${data.done_reason ?? 'unknown'}`,
              `eval_count=${data.eval_count ?? '?'}`,
              `prompt_eval_count=${data.prompt_eval_count ?? '?'}`,
              `thinking=${data.message?.thinking ? 'present' : 'absent'}`,
            ].join(' ');
            throw new Error(`Ollama response returned empty message content (${diag}).`);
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
        // Shared cooldown so the <=3 concurrent callers do not stampede a 429ing endpoint.
        // All arithmetic below uses the injected clock exclusively.
        const nowMs = this.now().getTime();
        this.cooldownUntilMs = Math.max(this.cooldownUntilMs, nowMs + baseDelay);
        const jitter = Math.floor(Math.random() * Math.max(400, baseDelay * 0.5));
        const cooldownWait = Math.max(0, this.cooldownUntilMs - nowMs);
        this.onLog?.(
          `[ollama] ${request.model} retry ${attempt + 1}/${this.maxRetries} in ${Math.round((baseDelay + jitter + cooldownWait) / 1000)}s: ${
            err instanceof Error ? err.message.slice(0, 160) : String(err)
          }`
        );
        await sleep(Math.max(baseDelay + jitter, cooldownWait));
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}
