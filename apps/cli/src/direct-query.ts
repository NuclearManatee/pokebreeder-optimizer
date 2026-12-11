/**
 * B05 direct-query phase (`C07a`): read-only RelateDB inspection and structured
 * DSL solves with zero LLM required (`domain-eval-and-cli.md` §2.5, mode 1).
 *
 * Both commands accept an injected `GraphRunner` so unit tests run against an
 * in-memory fake; the real entry point wires
 * `createRelateGraphRunner('<repo-root>/data/pokedex.rl')`.
 */
import {
  DEFAULT_SETTINGS,
  assertReadOnlyCypher,
  compileQueryToCypher,
  computeTop1Signature,
  deriveEffectiveIr,
  formatDsl,
  getActiveOverrides,
  mapSolveToTurnResult,
  parseDsl,
  selectAbstainMessage,
  solveBreederQuery,
  type BreederQueryIR,
  type EngineTurnResult,
  type GraphRunner,
  type SessionSettings,
} from '@pokebreeder/core';

export interface CypherQueryResult {
  command: 'cypher';
  row_count: number;
  rows: Record<string, unknown>[];
}

/** A `solve --ir` payload failed structural validation (not a DSL parse error). */
export class IrInputError extends Error {}

const KNOWN_INTENTS = new Set(['breeding_plan', 'evolution_path', 'egg_bridge', 'abstain']);

/**
 * Structural validation of an externally supplied serialized `BreederQueryIR`
 * (`domain-eval-and-cli.md` §2.5 mode 1: "deterministic `BreederQueryIR` plans").
 * Deliberately narrower than the full parse pipeline: the IR arrives compiled
 * (as `gold_ir` does in `contracts/golden-eval.jsonl`), so unknown entity keys
 * are tolerated — the solver/compile stages reject semantically invalid plans.
 */
export function assertBreederQueryIr(value: unknown): BreederQueryIR {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new IrInputError('The --ir payload must be a JSON object (a serialized BreederQueryIR).');
  }
  const ir = value as Record<string, unknown>;
  if (ir.schemaVersion !== 'ir-v1') {
    throw new IrInputError(`The --ir payload requires schemaVersion "ir-v1" (got ${JSON.stringify(ir.schemaVersion)}).`);
  }
  if (typeof ir.intent !== 'string' || !KNOWN_INTENTS.has(ir.intent)) {
    throw new IrInputError(
      `The --ir payload requires intent one of ${[...KNOWN_INTENTS].join(' | ')} (got ${JSON.stringify(ir.intent)}).`
    );
  }
  for (const section of ['entities', 'constraints', 'overrides'] as const) {
    if (typeof ir[section] !== 'object' || ir[section] === null || Array.isArray(ir[section])) {
      throw new IrInputError(`The --ir payload requires a "${section}" object.`);
    }
  }
  const constraints = ir.constraints as Record<string, unknown>;
  if (!Array.isArray(constraints.excludedFamilies)) {
    throw new IrInputError('The --ir payload requires constraints.excludedFamilies to be an array.');
  }
  return value as BreederQueryIR;
}

/**
 * Runs a user-supplied Cypher query against a read-only runner after the core
 * `assertReadOnlyCypher` guard (the same guard SEC-F1 adopts) rejects every
 * write/schema/procedure clause before the store is touched.
 */
export async function runCypherCommand(
  runner: GraphRunner,
  cypher: string
): Promise<CypherQueryResult> {
  const validated = assertReadOnlyCypher(cypher);
  // The guard permits at most one trailing semicolon; runners do not need it.
  const trimmed = validated.replace(/;\s*$/, '');
  const rows = await runner.query(trimmed);
  return { command: 'cypher', row_count: rows.length, rows };
}

/**
 * Parses Form A DSL and executes the full `parseDsl -> compile -> CORE.3-R
 * solve` pipeline exactly as `MockBreederEngine.solveStructured` does over a
 * live `GraphRunner`.
 *
 * Throws `DslParseError` / `CompilerError` for invalid input; abstain turns
 * short-circuit with zero runner calls (0 RelateDB reads).
 */
export async function runSolveCommand(
  runner: GraphRunner,
  dslText: string,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): Promise<EngineTurnResult> {
  const parsed = parseDsl(dslText, sessionSettings);
  const ir = deriveEffectiveIr(parsed, sessionSettings);
  const effectiveDsl = formatDsl(ir, sessionSettings);
  return runEffectiveIrQuery(runner, ir, effectiveDsl, sessionSettings);
}

/**
 * Executes an externally supplied serialized `BreederQueryIR` plan directly
 * (`solve --ir <json-or-file>`, `domain-eval-and-cli.md` §2.5 mode 1): no DSL
 * parsing, zero LLM, identical compile -> CORE.3-R solve -> turn mapping as
 * `runSolveCommand` so the two entry points stay parity-diffable.
 *
 * Throws `IrInputError` for structurally invalid plans; abstain turns
 * short-circuit with zero runner calls (0 RelateDB reads).
 */
export async function runIrCommand(
  runner: GraphRunner,
  irValue: unknown,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): Promise<EngineTurnResult> {
  const ir = assertBreederQueryIr(irValue);
  const effectiveDsl = formatDsl(ir, sessionSettings);
  return runEffectiveIrQuery(runner, ir, effectiveDsl, sessionSettings);
}

/** Shared post-parse pipeline: overrides, abstain short-circuit, compile, solve, map. */
async function runEffectiveIrQuery(
  runner: GraphRunner,
  ir: BreederQueryIR,
  effectiveDsl: string,
  sessionSettings: SessionSettings
): Promise<EngineTurnResult> {
  const activeOverrides = getActiveOverrides(ir, sessionSettings);

  if (ir.intent === 'abstain') {
    const reason = ir.abstainReason ?? 'off_topic';
    return {
      kind: 'abstained',
      query: ir,
      reason,
      staticMessage: selectAbstainMessage(reason, effectiveDsl),
      trace: {
        origin: 'guided-terminal',
        dslText: effectiveDsl,
        cypherQuery: null,
        activeOverrides,
        timingsMs: { compile: 0, db: 0, solve: 0 },
      },
    };
  }

  const t0 = performance.now();
  const plan = compileQueryToCypher(ir);
  const compileMs = performance.now() - t0;

  // The trace contract splits RelateDB time from solver bookkeeping; the CLI
  // has no progress bus, so the runner wall clock is accumulated through a
  // measuring wrapper and the remainder is reported as solve time.
  let dbMs = 0;
  const measuringRunner: GraphRunner = {
    async query(cypher, params) {
      const start = performance.now();
      try {
        return await runner.query(cypher, params);
      } finally {
        dbMs += performance.now() - start;
      }
    },
  };

  const t1 = performance.now();
  const solve = await solveBreederQuery(ir, measuringRunner);
  const solveTotalMs = performance.now() - t1;

  const turn = mapSolveToTurnResult(ir, solve, {
    origin: 'guided-terminal',
    dslText: effectiveDsl,
    cypherQuery: plan.cypher,
    cypherParams: plan.params,
    activeOverrides,
    timingsMs: {
      compile: Math.round(compileMs),
      db: Math.round(dbMs),
      solve: Math.max(0, Math.round(solveTotalMs - dbMs)),
    },
  });
  return turn;
}

/**
 * Human-readable rendering of a structured solve turn. `[]` honesty: empty
 * results must never invent donors (`domain-eval-and-cli` §3.1 metric #8).
 */
export function formatTurnForHumans(turn: EngineTurnResult): string {
  if (turn.kind === 'abstained') {
    return `abstain (${turn.reason}): ${turn.staticMessage}`;
  }

  if (turn.kind === 'empty') {
    const reason = turn.solve.emptyReason ? ` (${turn.solve.emptyReason.trim()})` : '';
    return `[] No valid Gen 9 route satisfies the active constraints${reason}`;
  }

  if (turn.kind === 'error') {
    return `error (${turn.errorCode}): ${turn.message}`;
  }

  const lines: string[] = [
    `status: ok · intent: ${turn.solve.intent} · solutions: ${turn.solve.total_solutions}`,
    `top-1: ${computeTop1Signature(turn.solve)}`,
  ];
  if (turn.cards[0]) {
    lines.push(`top card: ${turn.cards[0].title}`);
    for (const step of turn.cards[0].steps) {
      lines.push(`  - ${step}`);
    }
  }
  for (const note of turn.solve.brainPayload.notes) {
    lines.push(`note: ${note}`);
  }
  return lines.join('\n');
}

/** Human-readable rendering of a raw Cypher result. */
export function formatCypherRows(result: CypherQueryResult): string {
  return `${result.row_count} row(s)\n${JSON.stringify(result.rows, null, 2)}`;
}

/** Machine-readable JSON rendering shared by every command (`--json`). */
export function formatJson(result: CypherQueryResult | EngineTurnResult): string {
  return JSON.stringify(result, null, 2);
}
