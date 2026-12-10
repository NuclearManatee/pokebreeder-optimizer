/**
 * B05 D2 · Stateless llama-server HTTP client.
 *
 * Normative source: `docs/domains/eval-and-cli.md` §1 invariant 2, §3.1, §4
 * (prompt-cache corruption guardrail).
 *
 * Every completion is executed with `temperature = 0`, `cache_prompt = false`
 * (matching wllama `disablePromptCache: true`), `enable_thinking = false`, and
 * the raw `contracts/dsl.gbnf` grammar attached per-request strictly to Task A
 * (never on Task B). Prompts are built by pure functions so identical inputs
 * always produce byte-identical prompt bytes; no client-side prompt cache
 * state exists and no prompt mutation happens between calls.
 */

export const STATELESS_INFERENCE_PARAMS = {
  temperature: 0,
  cache_prompt: false,
  enable_thinking: false,
} as const;

export type KvCacheType = 'q8_0' | 'f16';

/** `chat_template` block of `contracts/prompts.json`. */
export interface PromptChatTemplate {
  enable_thinking: boolean;
  disable_prompt_cache: boolean;
  assistant_prefix: string;
  stop_sequences: readonly string[];
}

export interface TaskACompletionRequest {
  /** Exact `tasks.dsl.system_prompt` from `contracts/prompts.json`. */
  systemPrompt: string;
  /** Raw human-authored `user_query` from the golden case. */
  userQuery: string;
  /** Raw `contracts/dsl.gbnf` attached per-request (Task A only). */
  grammar: string;
  /** `tasks.dsl.max_tokens`. */
  maxTokens: number;
  /** `chat_template.stop_sequences`. */
  stop: readonly string[];
  /** `chat_template.assistant_prefix` (thinking-channel close for Qwen3.5). */
  assistantPrefix: string;
  topP?: number;
  repeatPenalty?: number;
}

export interface TaskBCompletionRequest {
  /** Exact `tasks.prose.system_prompt` from `contracts/prompts.json`. */
  systemPrompt: string;
  userQuery: string;
  /** Serialized `<SOLVER_RESULT nonce=...>` block for the predicted payload. */
  payloadBlock: string;
  maxTokens: number;
  stop: readonly string[];
  assistantPrefix: string;
  topP?: number;
  repeatPenalty?: number;
}

export interface LlamaCompletionResult {
  content: string;
  tokensPrompt: number;
  tokensPredicted: number;
  stoppedEos: boolean;
  stoppedWord: boolean;
  latencyMs: number;
}

export interface LlamaServerClientOptions {
  /** e.g. `http://127.0.0.1:8080` (`--llama-url`). */
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class LlamaServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlamaServerError';
  }
}

/**
 * Canonical Qwen3.5 chat rendering shared by `llama-server` and `wllama`
 * (`contracts/gate2-probes.json` `expected_rendered_prompt`). With
 * `enable_thinking=False` the assistant turn opens with the frozen
 * `assistant_prefix` (` thinking\n\n</think>\n\n`) so the model starts generating
 * immediately after the closed thinking channel.
 */
export function renderChatPrompt(
  systemPrompt: string,
  userMessage: string,
  assistantPrefix: string
): string {
  return (
    `<|im_start|>system\n${systemPrompt}<|im_end|>\n` +
    `<|im_start|>user\n${userMessage}<|im_end|>\n` +
    `<|im_start|>assistant\n${assistantPrefix}`
  );
}

/** Byte-identical Task A prompt: system + user query in the canonical template. */
export function buildTaskAPrompt(request: TaskACompletionRequest): string {
  return renderChatPrompt(request.systemPrompt, request.userQuery, request.assistantPrefix);
}

/** Byte-identical Task B prompt: `User query: ...` + serialized payload block. */
export function buildTaskBPrompt(request: TaskBCompletionRequest): string {
  return renderChatPrompt(
    request.systemPrompt,
    `User query: ${request.userQuery}\n\n${request.payloadBlock}`,
    request.assistantPrefix
  );
}

/**
 * Builds the `/completion` request body with the stateless invariants forced.
 * The grammar is attached only when provided (Task A); Task B never passes one.
 */
export function buildCompletionRequestBody(options: {
  prompt: string;
  maxTokens: number;
  stop: readonly string[];
  grammar?: string;
  topP?: number;
  repeatPenalty?: number;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    prompt: options.prompt,
    ...STATELESS_INFERENCE_PARAMS,
    top_p: options.topP ?? 1,
    repeat_penalty: options.repeatPenalty ?? 1,
    n_predict: options.maxTokens,
    stop: [...options.stop],
  };
  if (options.grammar !== undefined) {
    body.grammar = options.grammar;
  }
  return body;
}

interface LlamaServerResponse {
  content?: unknown;
  tokens_prompt?: unknown;
  tokens_predicted?: unknown;
  stopped_eos?: unknown;
  stopped_word?: unknown;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export class LlamaServerClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(options: LlamaServerClientOptions) {
    if (!options.baseUrl) throw new LlamaServerError('llama-server base URL is required');
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  /** Task A (`NL -> DSL`): raw `contracts/dsl.gbnf` grammar enforced per request. */
  async completeTaskA(request: TaskACompletionRequest): Promise<LlamaCompletionResult> {
    return this.complete({
      prompt: buildTaskAPrompt(request),
      maxTokens: request.maxTokens,
      stop: request.stop,
      grammar: request.grammar,
      topP: request.topP,
      repeatPenalty: request.repeatPenalty,
    });
  }

  /** Task B (`BrainTop1Payload -> Prose`): strictly NO GBNF grammar attached. */
  async completeTaskB(request: TaskBCompletionRequest): Promise<LlamaCompletionResult> {
    if ('grammar' in request) {
      throw new LlamaServerError('Task B must never carry a GBNF grammar (domain §1 invariant 2).');
    }
    return this.complete({
      prompt: buildTaskBPrompt(request),
      maxTokens: request.maxTokens,
      stop: request.stop,
      topP: request.topP,
      repeatPenalty: request.repeatPenalty,
    });
  }

  private async complete(options: {
    prompt: string;
    maxTokens: number;
    stop: readonly string[];
    grammar?: string;
    topP?: number;
    repeatPenalty?: number;
  }): Promise<LlamaCompletionResult> {
    const body = buildCompletionRequestBody(options);
    const started = this.now();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/completion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new LlamaServerError(
        `llama-server request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new LlamaServerError(`llama-server HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    const parsed = (await response.json()) as LlamaServerResponse;
    if (typeof parsed.content !== 'string') {
      throw new LlamaServerError('llama-server response is missing a string "content" field');
    }
    return {
      content: parsed.content,
      tokensPrompt: asNumber(parsed.tokens_prompt, 0),
      tokensPredicted: asNumber(parsed.tokens_predicted, 0),
      stoppedEos: parsed.stopped_eos === true,
      stoppedWord: parsed.stopped_word === true,
      latencyMs: this.now() - started,
    };
  }
}
