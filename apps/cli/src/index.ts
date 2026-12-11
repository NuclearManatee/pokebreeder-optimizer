#!/usr/bin/env node
/**
 * B05 headless CLI entry point (`apps/cli`, deliverable D4).
 *
 * Direct mode (implemented, no LLM required):
 *   cypher "<read-only Cypher>" [--file <path>] [--json]
 *   solve  "<Form A DSL>"       [--file <path>] [--json]
 *   solve  --ir <json-or-file>  [--json]      # serialized BreederQueryIR plan
 *   repl  (the default when no subcommand is passed)
 *
 * Brain-loop mode (full NL pipeline; auto-spawns llama-server when no URL):
 *   ask "<nl-prompt>" [--llama-url http://127.0.0.1:8080] [--json]
 *   repl [--llama-url ...] [--json]
 *
 * Locked command surface: root `npm run cli` -> `npm run start -w apps/cli --`
 * (`domain-eval-and-cli.md` §2.5).
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, resolve as resolvePath } from 'node:path';
import {
  CompilerError,
  DslParseError,
  ReadOnlyCypherError,
  type EngineTurnResult,
  type GraphRunner,
} from '@pokebreeder/core';
import {
  formatCypherRows,
  formatJson,
  formatTurnForHumans,
  runCypherCommand,
  runIrCommand,
  runSolveCommand,
  IrInputError,
  type CypherQueryResult,
} from './direct-query.js';
import {
  BrainLoopError,
  createLlamaTransport,
  loadBrainPrompts,
  resolveDefaultGguf,
  runBrainLoop,
  startLlamaServer,
  type BrainLoopDeps,
  type BrainPrompts,
  type BrainTransport,
  type ManagedLlamaServer,
} from './brain-loop.js';

export class UsageError extends Error {}

export type CliInvocation =
  | { command: 'help'; json: boolean }
  | { command: 'cypher'; query: string | null; file: string | null; json: boolean }
  | { command: 'solve'; dsl: string | null; file: string | null; ir: string | null; json: boolean }
  | { command: 'ask'; prompt: string; llamaUrl: string | null; json: boolean }
  | { command: 'repl'; llamaUrl: string | null; json: boolean };

const KNOWN_FLAGS = new Set(['--json', '--file', '--ir', '--llama-url', '--help', '-h']);

export function formatUsage(): string {
  return [
    'PokéBreeder headless CLI (B05)',
    '',
    'Usage (from the repository root):',
    '  npm run cli -- cypher "MATCH (n:Pokemon) RETURN n.slug LIMIT 5" [--json]',
    '  npm run start -w apps/cli -- cypher --file query.cypher [--json]',
    '  npm run start -w apps/cli -- solve --file plan.dsl [--json]   # multiline DSL via file',
    '  npm run start -w apps/cli -- solve --ir plan.ir.json [--json] # run a serialized BreederQueryIR',
    '  npm run cli -- ask "<natural-language prompt>" [--llama-url http://127.0.0.1:8080]',
    '  npm run cli -- repl',
    '  npm run cli           # repl is the default when no subcommand is passed',
    '  npm run cli -- help',
    '',
    'Commands:',
    '  cypher  Execute a strictly read-only Cypher query against data/pokedex.rl.',
    '  solve   Parse Form A DSL (or run a serialized BreederQueryIR via --ir), compile to read-only Cypher, and run the CORE.3-R solver.',
    '  ask     Full Brain loop: NL -> DSL (GBNF) -> solver -> Top-1 payload -> prose.',
    '  repl    Interactive Brain loop (a line starting with "intent:" runs direct mode).',
    '  help    Show this usage text.',
    '',
    'Flags:',
    '  --json       Machine-readable JSON on stdout (EngineTurnResult).',
    '  --file <p>   Read the Cypher query (cypher) or DSL text (solve) from a file.',
    '  --ir <v>     Run a serialized BreederQueryIR (inline JSON or a path to a .json file) instead of DSL text.',
    '  --llama-url  llama-server endpoint for ask/repl (omit to auto-spawn on PATH).',
    '',
    'llama-server setup (< 2 min):',
    '  Windows  winget install ggml.llamacpp   (or a prebuilt llama.cpp release)',
    '  macOS    brew install llama.cpp',
    '  Linux    a prebuilt llama.cpp release, or Docker (ghcr.io/ggml-org/llama.cpp)',
    '',
    'Notes:',
    '  - Multi-line DSL must be passed via --file or a single quoted argument containing newlines.',
    '  - Relative --file paths resolve against the repository root; data/pokedex.rl is opened read-only.',
    '  - Every Cypher input passes the read-only guard (write/schema/procedure clauses exit non-zero).',
    '  - Emptiness is honest: a solver `[]` is reported as-is and never filled with invented donors.',
    '  - ask/repl use temperature=0, cache_prompt=false, enable_thinking=false and GBNF on Task A only.',
  ].join('\n');
}

/** Parses raw argv (without the node binary/script entries) into a CLI invocation. */
export function parseArgs(rawArgv: readonly string[]): CliInvocation {
  // `npm run cli -- -- solve --file plan.dsl`: npm >= 12 re-parses unknown
  // flags after a single `--` (EUNKNOWNCONFIG), so the flag-safe form is a
  // second `--`, which npm <= 11 forwards verbatim. A leading literal "--"
  // is therefore a separator, never a flag.
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const positional: string[] = [];
  const flags = {
    json: false,
    file: null as string | null,
    ir: null as string | null,
    llamaUrl: null as string | null,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--') && arg !== '-h') {
      positional.push(arg);
      i++;
      continue;
    }
    const name = arg === '-h' ? '--help' : arg;
    if (!KNOWN_FLAGS.has(name)) {
      throw new UsageError(`Unknown flag "${arg}".`);
    }
    if (name === '--help') {
      return { command: 'help', json: false };
    }
    if (name === '--json') {
      flags.json = true;
      i++;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new UsageError(`Flag ${name} requires a value.`);
    }
    if (name === '--file') {
      flags.file = value;
    } else if (name === '--ir') {
      flags.ir = value;
    } else {
      flags.llamaUrl = value;
    }
    i += 2;
  }

  const [head, tail] = positional;
  if (flags.ir !== null && head !== 'solve') {
    throw new UsageError('--ir is only valid for the solve command.');
  }
  if (head === undefined) {
    // `domain-eval-and-cli.md` §2.5: `repl` is the default interactive mode
    // when no subcommand is passed.
    return { command: 'repl', llamaUrl: flags.llamaUrl, json: flags.json };
  }

  switch (head) {
    case 'help':
      return { command: 'help', json: flags.json };

    case 'cypher': {
      if (tail !== undefined && flags.file !== null) {
        throw new UsageError('Pass the Cypher query either inline or via --file, not both.');
      }
      if (tail === undefined && flags.file === null) {
        throw new UsageError('The cypher command requires a read-only Cypher query string or --file <path>.');
      }
      if (flags.llamaUrl !== null) {
        throw new UsageError('--llama-url is only valid for ask/repl; direct mode never contacts a model.');
      }
      return { command: 'cypher', query: tail ?? null, file: flags.file, json: flags.json };
    }

    case 'solve': {
      const inputCount = [tail !== undefined, flags.file !== null, flags.ir !== null].filter(Boolean).length;
      if (inputCount === 0) {
        throw new UsageError('The solve command requires Form A DSL text, --file <path>, or --ir <json-or-file>.');
      }
      if (inputCount > 1) {
        throw new UsageError('Pass the query exactly one way: inline DSL text, --file <path>, or --ir <json-or-file>.');
      }
      if (flags.llamaUrl !== null) {
        throw new UsageError('--llama-url is only valid for ask/repl; direct mode never contacts a model.');
      }
      return { command: 'solve', dsl: tail ?? null, file: flags.file, ir: flags.ir, json: flags.json };
    }

    case 'ask': {
      if (tail === undefined) {
        throw new UsageError('The ask command requires a natural-language prompt string.');
      }
      return { command: 'ask', prompt: tail, llamaUrl: flags.llamaUrl, json: flags.json };
    }

    case 'repl': {
      if (tail !== undefined) {
        throw new UsageError(`The repl command takes no argument (got "${tail}").`);
      }
      return { command: 'repl', llamaUrl: flags.llamaUrl, json: flags.json };
    }

    default:
      throw new UsageError(
        `Unknown command "${head}". Available: cypher, solve, ask, repl, help. ` +
          'Direct mode (cypher/solve) needs no LLM.'
      );
  }
}

interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

function defaultIo(): CliIo {
  return {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  };
}

/** Resolves `data/pokedex.rl` against the repository root, independent of cwd. */
export function resolvePokedexRlPath(): string {
  return resolvePath(resolveRepoRoot(), 'data/pokedex.rl');
}

async function openReadOnlyRunner(): Promise<import('@pokebreeder/core').GraphRunner> {
  const { createRelateGraphRunner } = await import('@pokebreeder/relate-node');
  const dbPath = resolvePokedexRlPath();
  try {
    return createRelateGraphRunner(dbPath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not open the read-only RelateDB store at "${dbPath}" (${message}). ` +
        'Run from a repository checkout that contains data/pokedex.rl (see `npm run etl:build`).'
    );
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}`;
  }
  return String(err);
}

/**
 * Runs one CLI invocation. Returns the process exit code:
 *   0 — a valid query result (including honest `[]` emptiness and abstains)
 *   1 — usage error, read-only guard rejection, parse/compile error, or the
 *       documented C07b brain-loop deferral
 *   2 — unexpected runtime/store failure
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  io: CliIo = defaultIo()
): Promise<number> {
  let invocation: CliInvocation;
  try {
    invocation = parseArgs(argv);
  } catch (err) {
    io.stderr(`${describeError(err)}\n\n${formatUsage()}`);
    return 1;
  }

  if (invocation.command === 'help') {
    io.stdout(formatUsage());
    return 0;
  }

  try {
    const runner = await openReadOnlyRunner();
    if (invocation.command === 'ask' || invocation.command === 'repl') {
      return await runBrainCommand(invocation, runner, io);
    }
    let result: CypherQueryResult | EngineTurnResult;
    let text: string;
    if (invocation.command === 'cypher') {
      const query = invocation.query ?? (await readInputFile(invocation.file));
      result = await runCypherCommand(runner, query);
      text = invocation.json ? formatJson(result) : formatCypherRows(result);
    } else if (invocation.ir !== null) {
      result = await runIrCommand(runner, await loadIrArgument(invocation.ir));
      text = invocation.json ? formatJson(result) : formatTurnForHumans(result);
    } else {
      const dsl = invocation.dsl ?? (await readInputFile(invocation.file));
      result = await runSolveCommand(runner, dsl);
      text = invocation.json ? formatJson(result) : formatTurnForHumans(result);
    }
    io.stdout(text);
    return 0;
  } catch (err) {
    if (err instanceof BrainLoopError) {
      io.stderr(describeError(err));
      return 2;
    }
    if (err instanceof UsageError) {
      io.stderr(`${describeError(err)}\n\n${formatUsage()}`);
      return 1;
    }
    if (err instanceof ReadOnlyCypherError || err instanceof DslParseError || err instanceof CompilerError) {
      io.stderr(describeError(err));
      return 1;
    }
    if (err instanceof InputFileError || err instanceof IrInputError) {
      io.stderr(describeError(err));
      return 1;
    }
    io.stderr(`unexpected CLI failure: ${describeError(err)}`);
    return 2;
  }
}

class InputFileError extends Error {}

/** Human-readable Brain turn: the deterministic rendering plus the prose. */
function formatBrainTurn(turn: EngineTurnResult): string {
  const base = formatTurnForHumans(turn);
  if (turn.kind === 'solved' || turn.kind === 'empty') {
    return turn.prose ? `${base}\n\nprose: ${turn.prose}` : base;
  }
  if (turn.kind === 'error') {
    return `error (${turn.errorCode}): ${turn.message}`;
  }
  return base;
}

interface BrainRuntime {
  runner: GraphRunner;
  transport: BrainTransport;
  prompts: BrainPrompts;
  dslGbnf: string;
}

/** `ask` / `repl`: boots (or reuses) llama-server and runs the Brain loop. */
async function runBrainCommand(
  invocation: Extract<CliInvocation, { command: 'ask' | 'repl' }>,
  runner: GraphRunner,
  io: CliIo
): Promise<number> {
  const repoRoot = resolveRepoRoot();
  const prompts = loadBrainPrompts(repoRoot);
  const dslGbnf = readFileSync(join(repoRoot, 'contracts', 'dsl.gbnf'), 'utf8');
  let server: ManagedLlamaServer | null = null;
  let llamaUrl = invocation.llamaUrl;
  if (!llamaUrl) {
    server = await startLlamaServer({ modelPath: resolveDefaultGguf(repoRoot) });
    llamaUrl = server.baseUrl;
    io.stderr(`[cli] spawned llama-server at ${llamaUrl}`);
  }
  try {
    const runtime: BrainRuntime = {
      runner,
      transport: createLlamaTransport(llamaUrl),
      prompts,
      dslGbnf,
    };
    if (invocation.command === 'ask') {
      const turn = await runBrainLoop(invocation.prompt, runtime);
      io.stdout(invocation.json ? formatJson(turn) : formatBrainTurn(turn));
      return turn.kind === 'error' ? 1 : 0;
    }
    await runRepl(runtime, io, invocation.json);
    return 0;
  } finally {
    await server?.stop();
  }
}

async function runRepl(runtime: BrainRuntime, io: CliIo, json: boolean): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  io.stderr(
    'PokéBreeder Brain REPL. Type a question, "intent: ..." for direct DSL, or /exit. /help for commands.'
  );
  try {
    for (;;) {
      const line = (await rl.question('pb> ')).trim();
      if (line.length === 0) continue;
      if (line === '/exit' || line === '/quit') return;
      if (line === '/help') {
        io.stdout('Commands: /exit  /help  |  "intent: ..." runs direct DSL solve  |  anything else runs the Brain loop');
        continue;
      }
      try {
        const turn = line.startsWith('intent:')
          ? await runSolveCommand(runtime.runner, line)
          : await runBrainLoop(line, runtime);
        io.stdout(json ? formatJson(turn) : formatBrainTurn(turn));
      } catch (err) {
        io.stderr(describeError(err));
      }
    }
  } finally {
    rl.close();
  }
}

/**
 * `--file` paths are resolved against the repository root: `npm run cli`
 * executes workspace scripts with cwd = `apps/cli`, so repo-root-relative
 * paths (`contracts/…`, `local/…`) must not depend on npm's cwd behavior.
 * Absolute paths are used as-is.
 */
function resolveInputPath(path: string): string {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/')) {
    return path;
  }
  return resolvePath(resolveRepoRoot(), path);
}

/**
 * `--ir` accepts either an inline serialized BreederQueryIR JSON string or a
 * path to one (`domain-eval-and-cli.md` §2.5: `solve --ir <json-or-file>`).
 * A value that names an existing file (absolute, or repo-root-relative like
 * `--file`) is read from disk; anything else is parsed as inline JSON.
 */
async function loadIrArgument(value: string): Promise<unknown> {
  const { existsSync } = await import('node:fs');
  const resolved = resolveInputPath(value);
  let text: string;
  if (existsSync(resolved)) {
    text = await readInputFile(value);
  } else {
    text = value;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    const where = text === value ? 'inline JSON' : `file "${resolved}"`;
    throw new IrInputError(
      `Cannot parse the --ir payload (${where}) as JSON: ${describeError(err)}`
    );
  }
}

function resolveRepoRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  return thisFile.replace(/[\\/]apps[\\/]cli[\\/]src[\\/].*$/, '');
}

async function readInputFile(path: string | null): Promise<string> {
  if (path === null) {
    throw new InputFileError('No inline query/DSL text and no --file path given.');
  }
  const resolved = resolveInputPath(path);
  const { readFile } = await import('node:fs/promises');
  try {
    return await readFile(resolved, 'utf8');
  } catch (err) {
    throw new InputFileError(`Cannot read --file "${resolved}": ${describeError(err)}`);
  }
}

/** Only auto-execute when this module is the process entry point (tests import it safely). */
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main()
    .then((code) => {
      if (code !== 0) {
        process.exitCode = code;
      }
    })
    .catch((err: unknown) => {
      process.stderr.write(`unexpected CLI failure: ${describeError(err)}\n`);
      process.exitCode = 2;
    });
}
