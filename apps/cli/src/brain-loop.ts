/**
 * B05 D4 · Headless Brain loop (`domain-eval-and-cli.md` §2.5, mode 2).
 *
 * Executes `NL -> DSL (Task A, per-request GBNF) -> RelateDB solver ->
 * BrainTop1Payload -> Prose (Task B, no GBNF)` against a local/Docker
 * `llama-server` with the stateless inference contract (`temperature = 0`,
 * `cache_prompt: false`, `enable_thinking: false`, KV cache `q8_0`) and the
 * frozen `contracts/prompts.json` prompts. When `--llama-url` is omitted, a
 * local `llama-server` is spawned on PATH for the session and stopped after.
 *
 * The deterministic half (`parseDsl -> compile -> CORE.3-R solve`) is delegated
 * to `runSolveCommand`, so the CLI reuses the exact same core pipeline as the
 * web app and the eval harness (zero logic drift).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  CompilerError,
  DEFAULT_SETTINGS,
  DslParseError,
  generateHexNonce,
  serializeBrainPayload,
  type EngineTurnResult,
  type GraphRunner,
  type SessionSettings,
} from '@pokebreeder/core';
import { runSolveCommand } from './direct-query.js';

export class BrainLoopError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrainLoopError';
  }
}

export interface BrainPrompts {
  dslSystemPrompt: string;
  proseSystemPrompt: string;
  assistantPrefix: string;
  stopSequences: readonly string[];
  dsl: { maxTokens: number; topP: number; repeatPenalty: number };
  prose: { maxTokens: number; topP: number; repeatPenalty: number };
}

export interface BrainCompletionResult {
  content: string;
  tokensPredicted: number;
  latencyMs: number;
}

/** Minimal transport seam: the real llama-server client or a test double. */
export interface BrainTransport {
  complete(body: Record<string, unknown>): Promise<BrainCompletionResult>;
}

const STATELESS_PARAMS = {
  temperature: 0,
  cache_prompt: false,
  enable_thinking: false,
} as const;

/**
 * Canonical Qwen3.5 chat rendering (byte-identical to
 * `contracts/gate2-probes.json` `expected_rendered_prompt` and to
 * `tools/eval`'s client).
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

/** Task A body: stateless + raw `contracts/dsl.gbnf` (never on Task B). */
export function buildTaskABody(
  userQuery: string,
  prompts: BrainPrompts,
  grammar: string
): Record<string, unknown> {
  return {
    prompt: renderChatPrompt(prompts.dslSystemPrompt, userQuery, prompts.assistantPrefix),
    ...STATELESS_PARAMS,
    top_p: prompts.dsl.topP,
    repeat_penalty: prompts.dsl.repeatPenalty,
    n_predict: prompts.dsl.maxTokens,
    stop: [...prompts.stopSequences],
    grammar,
  };
}

/** Task B body: stateless prose with NO grammar field. */
export function buildTaskBBody(
  userQuery: string,
  payloadBlock: string,
  prompts: BrainPrompts
): Record<string, unknown> {
  return {
    prompt: renderChatPrompt(
      prompts.proseSystemPrompt,
      `User query: ${userQuery}\n\n${payloadBlock}`,
      prompts.assistantPrefix
    ),
    ...STATELESS_PARAMS,
    top_p: prompts.prose.topP,
    repeat_penalty: prompts.prose.repeatPenalty,
    n_predict: prompts.prose.maxTokens,
    stop: [...prompts.stopSequences],
  };
}

/** Loads the frozen prompts/params from `contracts/prompts.json`. */
export function loadBrainPrompts(repoRoot: string): BrainPrompts {
  const path = join(repoRoot, 'contracts', 'prompts.json');
  const raw = JSON.parse(readFileSync(path, 'utf8')) as {
    chat_template?: { assistant_prefix?: string; stop_sequences?: string[] };
    tasks?: {
      dsl?: { system_prompt?: string; max_tokens?: number; top_p?: number; repeat_penalty?: number };
      prose?: { system_prompt?: string; max_tokens?: number; top_p?: number; repeat_penalty?: number };
    };
  };
  const dsl = raw.tasks?.dsl;
  const prose = raw.tasks?.prose;
  const template = raw.chat_template;
  if (!dsl?.system_prompt || !prose?.system_prompt || !template?.assistant_prefix) {
    throw new BrainLoopError('contracts/prompts.json is missing task prompts or the assistant prefix');
  }
  return {
    dslSystemPrompt: dsl.system_prompt,
    proseSystemPrompt: prose.system_prompt,
    assistantPrefix: template.assistant_prefix,
    stopSequences: template.stop_sequences ?? [],
    dsl: {
      maxTokens: dsl.max_tokens ?? 96,
      topP: dsl.top_p ?? 1,
      repeatPenalty: dsl.repeat_penalty ?? 1,
    },
    prose: {
      maxTokens: prose.max_tokens ?? 160,
      topP: prose.top_p ?? 1,
      repeatPenalty: prose.repeat_penalty ?? 1.05,
    },
  };
}

/** HTTP `/completion` transport matching tools/eval's stateless client. */
export function createLlamaTransport(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 60_000
): BrainTransport {
  const url = `${baseUrl.replace(/\/+$/, '')}/completion`;
  return {
    async complete(body): Promise<BrainCompletionResult> {
      const started = Date.now();
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new BrainLoopError(
          `llama-server request failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new BrainLoopError(`llama-server HTTP ${response.status}: ${text.slice(0, 240)}`);
      }
      const parsed = (await response.json()) as {
        content?: unknown;
        tokens_predicted?: unknown;
      };
      if (typeof parsed.content !== 'string') {
        throw new BrainLoopError('llama-server response is missing a string "content" field');
      }
      return {
        content: parsed.content,
        tokensPredicted:
          typeof parsed.tokens_predicted === 'number' ? parsed.tokens_predicted : 0,
        latencyMs: Date.now() - started,
      };
    },
  };
}

export interface BrainLoopDeps {
  runner: GraphRunner;
  transport: BrainTransport;
  prompts: BrainPrompts;
  /** Raw `contracts/dsl.gbnf`. */
  dslGbnf: string;
  sessionSettings?: SessionSettings;
}

/**
 * One brain turn. Abstain short-circuits after Task A only (1 LLM call, 0
 * RelateDB, 0 Task B). Solver `ok`/`empty` turns always get Task B prose so the
 * `[]` honesty metric can audit it.
 */
export async function runBrainLoop(
  userQuery: string,
  deps: BrainLoopDeps
): Promise<EngineTurnResult> {
  const settings = deps.sessionSettings ?? DEFAULT_SETTINGS;
  const taskA = await deps.transport.complete(
    buildTaskABody(userQuery, deps.prompts, deps.dslGbnf)
  );
  const rawDsl = taskA.content.trim();

  let turn: EngineTurnResult;
  try {
    turn = await runSolveCommand(deps.runner, rawDsl, settings);
  } catch (err) {
    if (err instanceof DslParseError || err instanceof CompilerError) {
      return {
        kind: 'error',
        errorCode: 'DSL_COMPILE_ERROR',
        message: `${err.name}: ${err.message}`,
        trace: {
          origin: 'brain',
          dslText: rawDsl,
          cypherQuery: null,
          activeOverrides: [],
          timingsMs: { llmTaskA: taskA.latencyMs, compile: 0, db: 0, solve: 0 },
        },
      };
    }
    throw err;
  }

  if (turn.kind === 'abstained') {
    turn.trace.origin = 'brain';
    turn.trace.timingsMs.llmTaskA = taskA.latencyMs;
    return turn;
  }
  if (turn.kind === 'error') return turn;

  turn.trace.origin = 'brain';
  turn.trace.timingsMs.llmTaskA = taskA.latencyMs;

  const payloadBlock = serializeBrainPayload(turn.solve.brainPayload, generateHexNonce());
  const taskB = await deps.transport.complete(buildTaskBBody(userQuery, payloadBlock, deps.prompts));
  turn.trace.timingsMs.llmTaskB = taskB.latencyMs;
  turn.prose = taskB.content.trim();
  return turn;
}

// ---------------------------------------------------------------------------
// Local llama-server lifecycle (auto-spawn when --llama-url is omitted)
// ---------------------------------------------------------------------------

export interface ManagedLlamaServer {
  baseUrl: string;
  stop(): Promise<void>;
}

export interface StartLlamaServerOptions {
  modelPath: string;
  binary?: string;
  port?: number;
  ctxSize?: number;
  kvCacheType?: 'q8_0' | 'f16';
  healthTimeoutMs?: number;
}

/** Resolves the fine-tuned Q4_K_M GGUF (or `$POKEBREEDER_GGUF`) for auto-spawn. */
export function resolveDefaultGguf(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.POKEBREEDER_GGUF;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new BrainLoopError(`POKEBREEDER_GGUF does not exist: ${fromEnv}`);
    return fromEnv;
  }
  const modelsDir = join(repoRoot, 'artifacts', 'models');
  if (existsSync(modelsDir)) {
    const candidates = readdirSync(modelsDir)
      .filter((name) => /^pokebreeder-.*\.q4_k_m\.gguf$/i.test(name))
      .sort();
    const preferred = candidates.find((name) => name.includes('dsl-v1-')) ?? candidates[0];
    if (preferred) return join(modelsDir, preferred);
  }
  throw new BrainLoopError(
    `No local GGUF found under ${modelsDir}. Download the models with \`npm run download-models\`, ` +
      'pass --llama-url to reuse a running llama-server, or set POKEBREEDER_GGUF.'
  );
}

export function buildLlamaServerArgs(options: {
  modelPath: string;
  port: number;
  ctxSize?: number;
  kvCacheType?: 'q8_0' | 'f16';
}): string[] {
  const kv = options.kvCacheType ?? 'q8_0';
  return [
    '-m',
    options.modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(options.port),
    '--ctx-size',
    String(options.ctxSize ?? 2048),
    '--parallel',
    '1',
    '--cache-type-k',
    kv,
    '--cache-type-v',
    kv,
  ];
}

async function findFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? resolvePort(port) : rejectPort(new Error('No free port'))));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
  }
  throw new BrainLoopError(
    `llama-server did not become healthy at ${baseUrl} within ${timeoutMs}ms (${lastError})`
  );
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (pid === undefined) return;
  await new Promise<void>((resolveStop) => {
    const done = (): void => {
      child.removeListener('exit', done);
      resolveStop();
    };
    child.once('exit', done);
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 5_000).unref();
    }
    setTimeout(done, 10_000).unref();
  });
}

/** Boots one `llama-server` and waits for `/health`; `stop()` always kills the tree. */
export async function startLlamaServer(
  options: StartLlamaServerOptions
): Promise<ManagedLlamaServer> {
  const port = options.port ?? (await findFreePort());
  const binary = options.binary ?? process.env.LLAMA_SERVER_BIN ?? 'llama-server';
  const child = spawn(binary, buildLlamaServerArgs({ ...options, port }), {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let spawnError: Error | null = null;
  child.once('error', (err) => {
    spawnError = err;
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, options.healthTimeoutMs ?? 120_000);
    if (spawnError) throw spawnError;
  } catch (err) {
    await stopChild(child);
    throw err instanceof BrainLoopError
      ? err
      : new BrainLoopError(err instanceof Error ? err.message : String(err));
  }
  return { baseUrl, stop: () => stopChild(child) };
}
