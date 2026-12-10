/**
 * B05 D2 · Cross-family `gemma4` hostile judge adapter (Metric #11).
 *
 * Transport, retry policy and `{ verdict, reason_code, notes }` schema follow
 * `docs/domains/synthetic-apigen.md` §3.3 ("shared with B05 tools/eval").
 * Verdict parsing is strict: `verdict === "PASS"` iff `reason_code === "OK"`;
 * malformed judge responses are retried at most twice and then fail closed
 * (the runner records `null`, which aggregates to a failing faithfulness
 * metric rather than a silent pass). Operational transport errors (auth,
 * quota, 429/5xx exhaustion) propagate instead of being converted into FAIL
 * verdicts.
 */

export type JudgeReasonCode =
  | 'OK'
  | 'SLOT_MISMATCH'
  | 'NEGATION_FLIP'
  | 'SPURIOUS_CONSTRAINT'
  | 'ROLE_INVERSION'
  | 'EMPTY_HALLUCINATION'
  | 'NOTE_OMISSION'
  | 'FORMAT_OR_LENGTH';

export interface JudgeVerdict {
  verdict: 'PASS' | 'FAIL';
  reason_code: JudgeReasonCode;
  notes: string;
}

export interface JudgeChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Structured-output schema shared with `tools/synth` Stage 3 (apigen §3.3). */
export const JUDGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'reason_code', 'notes'],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    reason_code: {
      type: 'string',
      enum: [
        'OK',
        'SLOT_MISMATCH',
        'NEGATION_FLIP',
        'SPURIOUS_CONSTRAINT',
        'ROLE_INVERSION',
        'EMPTY_HALLUCINATION',
        'NOTE_OMISSION',
        'FORMAT_OR_LENGTH',
      ],
    },
    notes: { type: 'string', maxLength: 160 },
  },
};

const VALID_REASON_CODES: ReadonlySet<JudgeReasonCode> = new Set<JudgeReasonCode>([
  'OK',
  'SLOT_MISMATCH',
  'NEGATION_FLIP',
  'SPURIOUS_CONSTRAINT',
  'ROLE_INVERSION',
  'EMPTY_HALLUCINATION',
  'NOTE_OMISSION',
  'FORMAT_OR_LENGTH',
]);

/** Strict verdict parsing: PASS iff OK; strips optional code fences. */
export function parseJudgeResponse(raw: string): JudgeVerdict {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  let obj: Partial<JudgeVerdict>;
  try {
    obj = JSON.parse(cleaned) as Partial<JudgeVerdict>;
  } catch (err) {
    throw new Error(`Judge response is not valid JSON: ${String(err)}`);
  }
  if (obj.verdict !== 'PASS' && obj.verdict !== 'FAIL') {
    throw new Error(`Invalid judge verdict: "${String(obj.verdict)}"`);
  }
  if (!obj.reason_code || !VALID_REASON_CODES.has(obj.reason_code)) {
    throw new Error(`Invalid judge reason_code: "${String(obj.reason_code)}"`);
  }
  if (obj.verdict === 'PASS' && obj.reason_code !== 'OK') {
    throw new Error(
      `Inconsistent judge output: verdict=PASS with reason_code=${obj.reason_code}`
    );
  }
  if (obj.verdict === 'FAIL' && obj.reason_code === 'OK') {
    throw new Error('Inconsistent judge output: verdict=FAIL with reason_code=OK');
  }
  return {
    verdict: obj.verdict,
    reason_code: obj.reason_code,
    notes: typeof obj.notes === 'string' ? obj.notes.slice(0, 160) : '',
  };
}

export interface JudgeTransportRequest {
  model: string;
  messages: JudgeChatMessage[];
  format: Record<string, unknown>;
  temperature: number;
}

export interface JudgeTransport {
  chat(request: JudgeTransportRequest): Promise<string>;
}

/** Hostile judge audit points from `domain-eval-and-cli.md` §3.1 step 6. */
export const PROSE_JUDGE_SYSTEM_PROMPT = [
  'You are a hostile cross-family judge auditing a Pokemon Scarlet & Violet breeding assistant response.',
  'You are NOT the assistant and you must never fix the prose; you only audit it.',
  'Audit criteria (fail on any violation):',
  '1. Chain direction: donor -> bridge -> target must not be inverted or reordered.',
  '2. Active constraints and NOTES accuracy (Hidden Ability 60% rule, Everstone vs. Mints, regional Everstone, Light Ball, hatch steps).',
  '3. Honest empty-result reporting: when STATUS is empty, the prose must report zero valid routes and never invent donors or workarounds.',
  '4. Concise length: approximately 45-85 tokens.',
  '5. Eyes cue: when TOTAL_SOLUTIONS is greater than 1, the prose must direct the user to the Eyes panel for the remaining options.',
  'Respond ONLY with JSON: {"verdict":"PASS|FAIL","reason_code":"OK|SLOT_MISMATCH|NEGATION_FLIP|SPURIOUS_CONSTRAINT|ROLE_INVERSION|EMPTY_HALLUCINATION|NOTE_OMISSION|FORMAT_OR_LENGTH","notes":"<160 chars"}',
].join('\n');

export interface ProseJudgeInput {
  userQuery: string;
  payloadBlock: string;
  prose: string;
}

/**
 * Builds the hostile prose-faithfulness judge prompt. Untrusted strings
 * (user query, serialized payload, model prose) are JSON-fenced so prompt
 * injection cannot change the judge instructions.
 */
export function buildProseJudgePrompt(input: ProseJudgeInput): {
  system: string;
  user: string;
} {
  const user = [
    'Audit the assistant prose against the verified solver payload and the user request.',
    '',
    `USER_REQUEST (verbatim JSON string): ${JSON.stringify(input.userQuery)}`,
    `SOLVER_PAYLOAD (verbatim JSON string): ${JSON.stringify(input.payloadBlock)}`,
    `ASSISTANT_PROSE (verbatim JSON string): ${JSON.stringify(input.prose)}`,
    '',
    'Return the JSON verdict only.',
  ].join('\n');
  return { system: PROSE_JUDGE_SYSTEM_PROMPT, user };
}

export interface Gemma4JudgeOptions {
  transport?: JudgeTransport;
  model?: string;
  /** Malformed-response retries per judge call (apigen §3.3: 2). */
  malformedRetries?: number;
}

const DEFAULT_JUDGE_MODEL = 'gemma4';
const DEFAULT_MALFORMED_RETRIES = 2;

export class Gemma4Judge {
  private readonly transport: JudgeTransport;
  private readonly model: string;
  private readonly malformedRetries: number;

  constructor(options: Gemma4JudgeOptions = {}) {
    this.transport = options.transport ?? new OllamaCloudJudgeTransport();
    this.model = options.model ?? DEFAULT_JUDGE_MODEL;
    this.malformedRetries = options.malformedRetries ?? DEFAULT_MALFORMED_RETRIES;
  }

  /**
   * Hostile semantic faithfulness audit (Metric #11). Throws after the
   * malformed-retry budget is exhausted; transport errors propagate so the
   * runner records a missing verdict (fail-closed aggregation).
   */
  async judgeProseFaithfulness(input: ProseJudgeInput): Promise<JudgeVerdict> {
    const { system, user } = buildProseJudgePrompt(input);
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.malformedRetries; attempt++) {
      const raw = await this.transport.chat({
        model: this.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        format: JUDGE_OUTPUT_SCHEMA,
        temperature: 0,
      });
      try {
        return parseJudgeResponse(raw);
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(
      `gemma4 judge returned malformed output after ${this.malformedRetries + 1} attempts: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
  }
}

export interface OllamaJudgeTransportOptions {
  apiKey?: string;
  baseUrl?: string;
  maxRetries?: number;
  /** Base backoff in ms (exponential with jitter). */
  backoffMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const DEFAULT_OLLAMA_CHAT_URL = 'https://ollama.com/api/chat';
const MAX_RETRIES = 5;

/** Retryable HTTP status: 429 (rate limit) and 5xx (server errors). */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Ollama Cloud transport for the gemma4 judge:
 * `POST https://ollama.com/api/chat`, `Authorization: Bearer ${OLLAMA_API_KEY}`,
 * `stream: false`, `options.temperature = 0`, structured `format` output,
 * exponential backoff with jitter on 429/5xx (max 5 retries), fatal on 401/403.
 */
export class OllamaCloudJudgeTransport implements JudgeTransport {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly backoffMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(options: OllamaJudgeTransportOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.OLLAMA_API_KEY ?? '';
    if (!this.apiKey) {
      throw new Error('Missing OLLAMA_API_KEY in environment or .env.local.');
    }
    this.baseUrl = (options.baseUrl ?? DEFAULT_OLLAMA_CHAT_URL).replace(/\/+$/, '');
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.backoffMs = options.backoffMs ?? 1_000;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  async chat(request: JudgeTransportRequest): Promise<string> {
    const body = JSON.stringify({
      model: request.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      stream: false,
      format: request.format,
      options: { temperature: request.temperature },
    });

    let lastFatal: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const jitter = Math.floor(Math.random() * Math.min(this.backoffMs, 250));
        // Best-effort backoff; AbortSignal drives the per-request timeout.
        await new Promise<void>((resolve) => setTimeout(resolve, this.backoffMs * attempt + jitter));
      }
      let response: Response;
      try {
        response = await this.fetchImpl(this.baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        lastFatal = err instanceof Error ? err : new Error(String(err));
        continue;
      }
      if (response.ok) {
        const parsed = (await response.json().catch(() => null)) as
          | { message?: { content?: unknown } }
          | null;
        const content = parsed?.message?.content;
        if (typeof content !== 'string') {
          throw new Error('Ollama chat response is missing message.content string');
        }
        return content;
      }
      const text = await response.text().catch(() => '');
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `Ollama Cloud fatal HTTP ${response.status} (auth/quota): ${text.slice(0, 240)}`
        );
      }
      if (!isRetryableStatus(response.status)) {
        throw new Error(`Ollama Cloud fatal HTTP ${response.status}: ${text.slice(0, 240)}`);
      }
      lastFatal = new Error(`Ollama Cloud retryable HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    throw lastFatal ?? new Error('Ollama Cloud judge transport failed');
  }
}
