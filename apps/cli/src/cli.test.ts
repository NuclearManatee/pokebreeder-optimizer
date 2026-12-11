import { describe, expect, it, vi } from 'vitest';
import {
  DslParseError,
  ReadOnlyCypherError,
  computeTop1Signature,
  type GraphRunner,
  type PokemonSnapshot,
} from '@pokebreeder/core';
import { parseArgs, UsageError, formatUsage } from './index.js';
import { runCypherCommand, runSolveCommand, runIrCommand, IrInputError, formatTurnForHumans } from './direct-query.js';

function mon(overrides: Partial<PokemonSnapshot> & { slug: string; speciesId: number; name: string }): PokemonSnapshot {
  return {
    genderRate: 4,
    canBeMale: true,
    canBeFemale: true,
    isGenderless: false,
    isDitto: false,
    isBaby: false,
    canBreed: true,
    hatchCycles: 20,
    baseStageSlug: overrides.slug,
    firstBreedableStageSlug: overrides.slug,
    requiresEverstoneForForm: false,
    isRegional: false,
    region: null,
    ...overrides,
  };
}

const SCORBUNNY = mon({ slug: 'scorbunny', speciesId: 813, name: 'Scorbunny', genderRate: 1 });

/**
 * Fake in-memory runner following the `ranking.test.ts` pattern: it answers the
 * compiled `target_context` / base-pokemon lookup queries for the requested
 * target and can be told to return no rows at all.
 */
function fakeRunner(options: { target?: PokemonSnapshot; abilities?: { slug: string; name: string; slot: number; isHidden: boolean }[]; spy?: (cypher: string) => void } = {}): GraphRunner {
  return {
    async query<T>(cypher: string, params?: Record<string, unknown>): Promise<T[]> {
      options.spy?.(cypher);
      if (
        options.target &&
        (cypher.includes('target_context') || cypher.includes('OPTIONAL MATCH (base:Pokemon'))
      ) {
        if (params?.target !== options.target.slug) return [];
        return [
          {
            target: options.target,
            basePokemon: options.target,
            breedablePokemon: options.target,
            eggGroupSlug: 'field',
            eggGroupName: 'Field',
          },
        ] as T[];
      }
      if (options.abilities && cypher.includes('HAS_ABILITY')) {
        if (params?.target !== options.target?.slug) return [];
        return options.abilities as T[];
      }
      return [];
    },
  };
}

describe('parseArgs (argument errors)', () => {
  it('accepts a read-only cypher command', () => {
    expect(parseArgs(['cypher', 'MATCH (n) RETURN n'])).toEqual({
      command: 'cypher',
      query: 'MATCH (n) RETURN n',
      file: null,
      json: false,
    });
  });

  it('accepts --json and --file flags on solve', () => {
    expect(parseArgs(['solve', '--json', '--file', 'plan.dsl'])).toEqual({
      command: 'solve',
      dsl: null,
      file: 'plan.dsl',
      ir: null,
      json: true,
    });
  });

  it('accepts help via subcommand and flags', () => {
    for (const argv of [['help'], ['--help'], ['-h']]) {
      expect(parseArgs(argv)).toEqual({ command: 'help', json: false });
    }
  });

  it('rejects an unknown command with a UsageError', () => {
    expect(() => parseArgs(['frobnicate'])).toThrow(UsageError);
  });

  it('rejects missing arguments with a UsageError', () => {
    for (const argv of [['cypher'], ['solve'], ['ask']]) {
      expect(() => parseArgs(argv)).toThrow(UsageError);
    }
  });

  it('defaults to the interactive repl when no subcommand is passed', () => {
    expect(parseArgs([])).toEqual({ command: 'repl', llamaUrl: null, json: false });
    expect(parseArgs(['--json'])).toEqual({ command: 'repl', llamaUrl: null, json: true });
  });

  it('treats a leading literal "--" as the npm >= 12 separator, not a flag', () => {
    expect(parseArgs(['--', 'cypher', 'MATCH (n) RETURN n'])).toEqual(parseArgs(['cypher', 'MATCH (n) RETURN n']));
    expect(parseArgs(['--', 'solve', '--file', 'plan.dsl'])).toEqual(parseArgs(['solve', '--file', 'plan.dsl']));
    expect(parseArgs(['--'])).toEqual({ command: 'repl', llamaUrl: null, json: false });
  });

  it('accepts solve --ir with an inline JSON payload', () => {
    const ir = '{"schemaVersion":"ir-v1","intent":"breeding_plan","entities":{},"constraints":{},"overrides":{}}';
    expect(parseArgs(['solve', '--ir', ir])).toEqual({
      command: 'solve',
      dsl: null,
      file: null,
      ir,
      json: false,
    });
  });

  it('rejects combining --ir with another query source', () => {
    expect(() => parseArgs(['solve', 'intent: abstain\nreason: off_topic', '--ir', '{}'])).toThrow(UsageError);
    expect(() => parseArgs(['solve', '--file', 'plan.dsl', '--ir', '{}'])).toThrow(UsageError);
    expect(() => parseArgs(['cypher', '--ir', '{}'])).toThrow(UsageError);
    expect(() => parseArgs(['repl', '--ir', '{}'])).toThrow(UsageError);
  });

  it('rejects unknown flags with a UsageError', () => {
    expect(() => parseArgs(['cypher', '--json', '--bogus', 'MATCH (n) RETURN n'])).toThrow(UsageError);
    expect(() => parseArgs(['cypher', '--llama-url', 'http://127.0.0.1:8080', 'MATCH (n) RETURN n'])).toThrow(
      UsageError
    );
  });

  it('rejects a --file flag without a path and a solve with both text and file', () => {
    expect(() => parseArgs(['solve', '--file'])).toThrow(UsageError);
    expect(() => parseArgs(['solve', 'intent: abstain\nreason: off_topic', '--file', 'plan.dsl'])).toThrow(UsageError);
  });

  it('accepts ask/repl with the optional llama-server URL', () => {
    expect(parseArgs(['ask', 'which move?', '--llama-url', 'http://127.0.0.1:8080', '--json'])).toEqual({
      command: 'ask',
      prompt: 'which move?',
      llamaUrl: 'http://127.0.0.1:8080',
      json: true,
    });
    expect(parseArgs(['repl'])).toEqual({ command: 'repl', llamaUrl: null, json: false });
  });

  it('documents usage in the help text', () => {
    const usage = formatUsage();
    expect(usage).toContain('cypher');
    expect(usage).toContain('solve');
    expect(usage).toContain('--json');
    expect(usage).toContain('--file');
    expect(usage).toContain('llama-server setup');
    expect(usage).not.toContain('deferred');
  });
});

describe('runCypherCommand (read-only guard)', () => {
  it('executes a read-only query through the runner', async () => {
    const spy = vi.fn();
    const runner = {
      async query<T>(cypher: string): Promise<T[]> {
        spy(cypher);
        return [{ n: 1 }] as T[];
      },
    };
    const result = await runCypherCommand(runner, 'MATCH (n) RETURN n.n AS n');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ command: 'cypher', row_count: 1, rows: [{ n: 1 }] });
  });

  it('rejects mutating Cypher before the runner is touched', async () => {
    const spy = vi.fn();
    const runner: GraphRunner = {
      async query(cypher) {
        spy(cypher);
        return [];
      },
    };
    for (const cypher of [
      'MATCH (n) DELETE n',
      'CREATE (n:Pokemon {slug: "hackmon"})',
      'MATCH (n) SET n.slug = "x"',
      'MERGE (n:Pokemon {slug: "x"})',
      'MATCH (n) RETURN n; DELETE n',
      'CALL db.labels()',
    ]) {
      await expect(runCypherCommand(runner, cypher)).rejects.toThrow(ReadOnlyCypherError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('preserves the trailing semicolon allowance for a single read query', async () => {
    const runner: GraphRunner = {
      async query(cypher) {
        expect(cypher).toBe('MATCH (n) RETURN n');
        return [];
      },
    };
    await expect(runCypherCommand(runner, 'MATCH (n) RETURN n;')).resolves.toEqual({
      command: 'cypher',
      row_count: 0,
      rows: [],
    });
  });
});

describe('runSolveCommand (structured DSL solve on a fake runner)', () => {
  it('solves an ability lookup end to end and reports the Top-1 signature', async () => {
    const spy = vi.fn();
    const runner = fakeRunner({
      target: SCORBUNNY,
      abilities: [{ slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false }],
      spy,
    });
    const turn = await runSolveCommand(runner, 'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze');

    expect(turn.kind).toBe('solved');
    expect(spy).toHaveBeenCalled();
    if (turn.kind === 'solved') {
      expect(turn.solve.status).toBe('ok');
      expect(turn.solve.total_solutions).toBeGreaterThan(0);
      expect(computeTop1Signature(turn.solve)).toBe('bn:scorbunny:none:none:blaze');
    }
  });

  it('reports honest emptiness for a target with no rows', async () => {
    const runner = fakeRunner({});
    const turn = await runSolveCommand(runner, 'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze');

    expect(turn.kind).toBe('empty');
    if (turn.kind === 'empty') {
      expect(turn.solve.status).toBe('empty');
      expect(turn.solve.solutions).toEqual([]);
      expect(turn.solve.brainPayload.shown).toBe(0);
      expect(turn.solve.brainPayload.top_solution).toBeNull();
      expect(turn.solve.emptyReason).toBeTruthy();
    }
  });

  it('short-circuits abstain without touching RelateDB', async () => {
    const spy = vi.fn();
    const runner = fakeRunner({ spy });
    const turn = await runSolveCommand(runner, 'intent: abstain\nreason: off_topic');

    expect(turn.kind).toBe('abstained');
    expect(spy).not.toHaveBeenCalled();
    if (turn.kind === 'abstained') {
      expect(turn.reason).toBe('off_topic');
      expect(turn.staticMessage).toBeTruthy();
    }
  });

  it('surfaces DSL parse errors as structured failures', async () => {
    const runner = fakeRunner({});
    await expect(runSolveCommand(runner, 'intent: breeding_plan\ntarget: Notarealmon')).rejects.toThrow(DslParseError);
    await expect(runSolveCommand(runner, 'foo: bar')).rejects.toThrow(DslParseError);
    await expect(runSolveCommand(runner, '')).rejects.toThrow(DslParseError);
  });

  it('surfaces DSL parse errors for incomplete drafts and unknown entities', async () => {
    const runner = fakeRunner({ target: SCORBUNNY });
    await expect(runSolveCommand(runner, 'intent: breeding_plan')).rejects.toThrow(DslParseError);
    await expect(runSolveCommand(runner, 'intent: breeding_plan\ntarget: Notarealmon')).rejects.toThrow(DslParseError);
  });

  it('formats human-readable output with an honest [] for empty results', () => {
    const runner = fakeRunner({});
    return runSolveCommand(runner, 'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze').then((turn) => {
      const text = formatTurnForHumans(turn);
      expect(text).toContain('[]');
      expect(text).toContain('No valid Gen 9 route');
      expect(text).not.toMatch(/donor/i);
    });
  });

  it('formats abstain output with the static message', async () => {
    const turn = await runSolveCommand(fakeRunner({}), 'intent: abstain\nreason: off_topic');
    const text = formatTurnForHumans(turn);
    expect(text).toContain('abstain');
    expect(text.length).toBeGreaterThan(10);
  });
});

describe('runIrCommand (serialized BreederQueryIR plans, solve --ir)', () => {
  const SCORBUNNY_IR = {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: { targetPokemon: 'scorbunny', ability: { kind: 'named', slug: 'blaze' } },
    constraints: {
      allowMirrorHerb: false,
      allowDitto: true,
      forbidTrade: false,
      forbidEvoItems: false,
      maxHops: 3,
      excludedFamilies: [],
    },
    overrides: {},
  } as const;

  it('solves a serialized IR plan with the same Top-1 signature as the equivalent DSL', async () => {
    const dslTurn = await runSolveCommand(
      fakeRunner({ target: SCORBUNNY, abilities: [{ slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false }] }),
      'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze'
    );
    const irTurn = await runIrCommand(
      fakeRunner({ target: SCORBUNNY, abilities: [{ slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false }] }),
      SCORBUNNY_IR
    );
    expect(irTurn.kind).toBe('solved');
    expect(dslTurn.kind).toBe('solved');
    if (irTurn.kind === 'solved' && dslTurn.kind === 'solved') {
      expect(irTurn.solve.status).toBe('ok');
      expect(computeTop1Signature(irTurn.solve)).toBe(computeTop1Signature(dslTurn.solve));
    }
  });

  it('short-circuits abstain IR without touching RelateDB', async () => {
    const spy = vi.fn();
    const runner = fakeRunner({ spy });
    const turn = await runIrCommand(runner, {
      ...SCORBUNNY_IR,
      intent: 'abstain',
      abstainReason: 'off_topic',
    });
    expect(turn.kind).toBe('abstained');
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects structurally invalid IR payloads with IrInputError', async () => {
    const runner = fakeRunner({});
    await expect(runIrCommand(runner, 'not an object')).rejects.toThrow(IrInputError);
    await expect(runIrCommand(runner, [])).rejects.toThrow(IrInputError);
    await expect(runIrCommand(runner, { ...SCORBUNNY_IR, schemaVersion: 'ir-v2' })).rejects.toThrow(/schemaVersion/);
    await expect(runIrCommand(runner, { ...SCORBUNNY_IR, intent: 'teleport' })).rejects.toThrow(/intent/);
    await expect(
      runIrCommand(runner, { ...SCORBUNNY_IR, constraints: { ...SCORBUNNY_IR.constraints, excludedFamilies: 'none' } })
    ).rejects.toThrow(/excludedFamilies/);
    await expect(runIrCommand(runner, { ...SCORBUNNY_IR, entities: null })).rejects.toThrow(/entities/);
  });
});
