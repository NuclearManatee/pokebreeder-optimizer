/**
 * B05 D4 · Brain loop invariants and end-to-end pipeline (mocked transport).
 */
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { GraphRunner, PokemonSnapshot } from '@pokebreeder/core';
import { buildCompletionRequestBody } from '../../../tools/eval/src/llama-client.js';
import {
  buildLlamaServerArgs,
  buildTaskABody,
  buildTaskBBody,
  loadBrainPrompts,
  resolveDefaultGguf,
  runBrainLoop,
  type BrainPrompts,
  type BrainTransport,
} from './brain-loop.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const prompts: BrainPrompts = {
  dslSystemPrompt: 'SYS-A',
  proseSystemPrompt: 'SYS-B',
  assistantPrefix: ' thinking\n\n</think>\n\n',
  stopSequences: ['<|im_end|>'],
  dsl: { maxTokens: 96, topP: 1, repeatPenalty: 1 },
  prose: { maxTokens: 160, topP: 1, repeatPenalty: 1.05 },
};

class FakeTransport implements BrainTransport {
  readonly bodies: Record<string, unknown>[] = [];
  constructor(private readonly contents: string[]) {}

  async complete(body: Record<string, unknown>) {
    this.bodies.push(body);
    return { content: this.contents.shift() ?? '', tokensPredicted: 7, latencyMs: 3 };
  }
}

function mon(
  overrides: Partial<PokemonSnapshot> & { slug: string; speciesId: number; name: string }
): PokemonSnapshot {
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

function fakeRunner(options: { target?: PokemonSnapshot; spy?: (cypher: string) => void } = {}): GraphRunner {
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
      if (options.target && cypher.includes('HAS_ABILITY')) {
        if (params?.target !== options.target.slug) return [];
        return [{ slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false }] as T[];
      }
      return [];
    },
  };
}

describe('B05 D4 · brain-loop request bodies', () => {
  it('forces the stateless params and GBNF on Task A only', () => {
    const body = buildTaskABody('Which move?', prompts, 'root ::= "intent: abstain"');
    expect(body.temperature).toBe(0);
    expect(body.cache_prompt).toBe(false);
    expect(body.enable_thinking).toBe(false);
    expect(body.grammar).toBe('root ::= "intent: abstain"');
    expect(body.prompt).toBe(
      `<|im_start|>system\nSYS-A<|im_end|>\n<|im_start|>user\nWhich move?<|im_end|>\n<|im_start|>assistant\n${prompts.assistantPrefix}`
    );
    expect('grammar' in buildTaskBBody('Which move?', '<SOLVER_RESULT nonce="abcdef">x</SOLVER_RESULT>', prompts)).toBe(false);
  });

  it('matches the tools/eval llama-server client byte for byte', () => {
    const taskA = buildTaskABody('Which move?', prompts, 'root ::= "x"');
    const referenceA = buildCompletionRequestBody({
      prompt: String(taskA.prompt),
      maxTokens: prompts.dsl.maxTokens,
      stop: prompts.stopSequences,
      grammar: 'root ::= "x"',
      topP: prompts.dsl.topP,
      repeatPenalty: prompts.dsl.repeatPenalty,
    });
    expect(taskA).toEqual(referenceA);

    const taskB = buildTaskBBody('Which move?', '<SOLVER_RESULT nonce="abcdef">x</SOLVER_RESULT>', prompts);
    const referenceB = buildCompletionRequestBody({
      prompt: String(taskB.prompt),
      maxTokens: prompts.prose.maxTokens,
      stop: prompts.stopSequences,
      topP: prompts.prose.topP,
      repeatPenalty: prompts.prose.repeatPenalty,
    });
    expect(taskB).toEqual(referenceB);
  });

  it('loads the frozen prompts from contracts/prompts.json', () => {
    const loaded = loadBrainPrompts(repoRoot);
    expect(loaded.dslSystemPrompt.length).toBeGreaterThan(40);
    expect(loaded.proseSystemPrompt.length).toBeGreaterThan(40);
    expect(loaded.stopSequences).toContain('<|im_end|>');
    expect(loaded.assistantPrefix).toContain('</think>');
  });
});

describe('B05 D4 · runBrainLoop pipeline', () => {
  it('runs Task A -> solver -> Task B and attaches prose', async () => {
    const transport = new FakeTransport([
      'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze',
      'Scorbunny with Blaze is the top route.',
    ]);
    const turn = await runBrainLoop('Squirtle with a fire ability?', {
      runner: fakeRunner({ target: SCORBUNNY }),
      transport,
      prompts,
      dslGbnf: 'root ::= "intent: "',
    });
    expect(turn.kind).toBe('solved');
    if (turn.kind === 'solved') {
      expect(turn.prose).toBe('Scorbunny with Blaze is the top route.');
      expect(turn.trace.origin).toBe('brain');
      expect(turn.trace.timingsMs.llmTaskA).toBe(3);
      expect(turn.trace.timingsMs.llmTaskB).toBe(3);
    }
    expect(transport.bodies).toHaveLength(2);
    expect(transport.bodies[0]?.grammar).toBe('root ::= "intent: "');
    expect('grammar' in (transport.bodies[1] ?? {})).toBe(false);
  });

  it('still asks Task B for an honest empty result', async () => {
    const transport = new FakeTransport([
      'intent: breeding_plan\ntarget: Scorbunny\nability: Blaze',
      '[] No valid route satisfies those constraints.',
    ]);
    const turn = await runBrainLoop('impossible?', {
      runner: fakeRunner({}),
      transport,
      prompts,
      dslGbnf: 'root ::= "intent: "',
    });
    expect(turn.kind).toBe('empty');
    if (turn.kind === 'empty') expect(turn.prose).toContain('[]');
    expect(transport.bodies).toHaveLength(2);
  });

  it('short-circuits abstain after one LLM call and zero RelateDB calls', async () => {
    const spy = vi.fn();
    const transport = new FakeTransport(['intent: abstain\nreason: off_topic']);
    const turn = await runBrainLoop('tell me anime lore', {
      runner: fakeRunner({ spy }),
      transport,
      prompts,
      dslGbnf: 'root ::= "intent: "',
    });
    expect(turn.kind).toBe('abstained');
    expect(spy).not.toHaveBeenCalled();
    expect(transport.bodies).toHaveLength(1);
  });

  it('maps an unparsable Task A output to a typed error turn', async () => {
    const transport = new FakeTransport(['not a dsl at all']);
    const turn = await runBrainLoop('??', {
      runner: fakeRunner({}),
      transport,
      prompts,
      dslGbnf: 'root ::= "intent: "',
    });
    expect(turn.kind).toBe('error');
    if (turn.kind === 'error') expect(turn.errorCode).toBe('DSL_COMPILE_ERROR');
    expect(transport.bodies).toHaveLength(1);
  });
});

describe('B05 D4 · llama-server auto-spawn helpers', () => {
  it('builds single-slot q8_0 server argv', () => {
    const args = buildLlamaServerArgs({ modelPath: 'm.gguf', port: 18080 });
    expect(args.slice(0, 2)).toEqual(['-m', 'm.gguf']);
    expect(args[args.indexOf('--parallel') + 1]).toBe('1');
    expect(args[args.indexOf('--cache-type-k') + 1]).toBe('q8_0');
  });

  it('resolves the fine-tuned Q4_K_M GGUF and honors POKEBREEDER_GGUF', () => {
    const modelsDir = join(repoRoot, 'artifacts', 'models');
    const hasGguf =
      existsSync(modelsDir) &&
      readdirSync(modelsDir).some((name) => /^pokebreeder-.*\.q4_k_m\.gguf$/i.test(name));
    if (hasGguf) {
      expect(resolveDefaultGguf(repoRoot)).toMatch(/pokebreeder-.*\.q4_k_m\.gguf$/i);
    } else {
      // Fresh clone without gated weights: fail with an actionable message.
      expect(() => resolveDefaultGguf(repoRoot)).toThrow(/No local GGUF/);
    }
    const dir = mkdtempSync(join(tmpdir(), 'gguf-'));
    const custom = join(dir, 'custom.gguf');
    writeFileSync(custom, '');
    expect(resolveDefaultGguf(repoRoot, { POKEBREEDER_GGUF: custom })).toBe(custom);
    expect(() => resolveDefaultGguf(repoRoot, { POKEBREEDER_GGUF: join(dir, 'missing.gguf') })).toThrow(
      /does not exist/
    );
  });
});
