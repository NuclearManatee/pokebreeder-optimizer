// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type SessionSettings, type SolveResponse, type EngineTurnResult } from '@pokebreeder/core';

import { WorkerBreederEngine, type BrainGenerationRequest, type BrainLlmPort } from './workerBreederEngine';

const mockSolve = vi.hoisted(() => ({ current: null as SolveResponse | null }));
const mockMap = vi.hoisted(() => ({
  current: null as
    | null
    | ((ir: unknown, solve: unknown, trace: unknown, prose?: string) => unknown),
}));

vi.mock('@pokebreeder/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pokebreeder/core')>();
  return {
    ...actual,
    solveBreederQuery: vi.fn(async () => mockSolve.current),
    mapSolveToTurnResult: vi.fn((ir, solve, trace, prose) =>
      mockMap.current
        ? mockMap.current(ir, solve, trace, prose)
        : {
            kind: (solve as SolveResponse).status === 'empty' ? 'empty' : 'solved',
            query: ir,
            solve,
            graph: { nodes: [], edges: [], paths: [], activePathId: null },
            cards: [],
            trace,
            prose,
          }
    ),
  };
});

class FakeWorker {
  onmessage: ((event: MessageEvent<any>) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  posted: any[] = [];

  postMessage(message: any): void {
    this.posted.push(message);
    if (message.type === 'boot') {
      setTimeout(() => {
        this.onmessage?.(
          new MessageEvent('message', {
            data: { type: 'ready', storageMode: 'in-memory', seedHash12: 'abc', hydrated: true, cacheHit: true },
          })
        );
      }, 0);
    } else if (message.type === 'query') {
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'result', id: message.id, rows: [{ n: 1 }] } }));
      }, 0);
    }
  }

  terminate(): void {}
}

class FakeBrain implements BrainLlmPort {
  requests: BrainGenerationRequest[] = [];
  taskAResponse = 'intent: abstain\nreason: off_topic';
  taskBResponse = 'The top route is Squirtle.';
  onTaskBToken?: (req: BrainGenerationRequest) => void;

  async generate(request: BrainGenerationRequest): Promise<string> {
    this.requests.push(request);
    if (request.grammar !== undefined) {
      return this.taskAResponse;
    }
    for (const word of this.taskBResponse.split(' ')) {
      if (request.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      this.onTaskBToken?.(request);
      request.onToken?.(`${word} `);
    }
    return this.taskBResponse;
  }
}

const manifest = {
  database: {
    seed: {
      url: 'x',
      filename: 'pokedex-seed-000000000000.json.gz',
      sizeBytes: 100,
      sha256: '0'.repeat(64),
      compression: 'gzip',
      uncompressedSizeBytes: 200,
      domainPerimeter: 'strict-gen9-scarlet-violet',
    },
  },
} as any;

/** MEMORY is loaded through the manual action (bootMemory) before any ASK. */
function makeEngine(brain: BrainLlmPort, worker = new FakeWorker()): WorkerBreederEngine {
  const engine = new WorkerBreederEngine({
    worker: worker as any,
    manifest,
    r2BaseUrl: 'https://r2.test/poke-breeder-test',
    brain,
  });
  void engine.bootMemory();
  return engine;
}

function settings(): SessionSettings {
  return { ...DEFAULT_SETTINGS };
}

describe('MEMORY gate · ASK on an ejected engine', () => {
  it('refuses ASK before Task A and never boots the seed while MEMORY is ejected', async () => {
    const brain = new FakeBrain();
    const worker = new FakeWorker();
    const engine = new WorkerBreederEngine({
      worker: worker as any,
      manifest,
      r2BaseUrl: 'https://r2.test/poke-breeder-test',
      brain,
    });

    const result = await engine.askNaturalLanguageWithProgress('what can breed with squirtle?', {
      brainTier: 'plus',
      sessionSettings: settings(),
    }, undefined);

    expect(result.kind).toBe('error');
    expect(brain.requests).toHaveLength(0);
    expect(worker.posted.filter((m) => m.type === 'boot')).toHaveLength(0);
  });
});

describe('B09a · Task B token forwarding without a caller callback', () => {
  it('still hands Task B an internal onToken and returns its prose when opts.onToken is omitted', async () => {
    const requests: BrainGenerationRequest[] = [];
    const brain: BrainLlmPort = {
      generate: async (request) => {
        requests.push(request);
        if (request.grammar !== undefined) {
          return 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
        }
        request.onToken?.('The top ');
        request.onToken?.('route is Squirtle.');
        return 'The top route is Squirtle.';
      },
    };
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 1,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };

    const engine = makeEngine(brain);
    const result = await engine.askNaturalLanguageWithProgress('get dragon dance on squirtle', {
      brainTier: 'plus',
      sessionSettings: settings(),
    }, undefined);

    expect(requests).toHaveLength(2);
    expect(typeof requests[1]!.onToken).toBe('function');
    expect(requests[0]!.onToken).toBeUndefined();
    expect(() => requests[1]!.onToken?.('chunk')).not.toThrow();
    expect(result.kind).toBe('solved');
    if (result.kind === 'solved') expect(result.prose).toBe('The top route is Squirtle.');
  });
});

describe('B09a · askNaturalLanguage orchestration', () => {
  it('Task A carries GBNF plus stateless flags (cache off, thinking off, temperature 0)', async () => {
    const brain = new FakeBrain();
    const engine = makeEngine(brain);
    const sessionSettings = settings();

    await engine.askNaturalLanguage('what can breed with squirtle?', {
      brainTier: 'plus',
      sessionSettings,
    });

    const taskA = brain.requests[0]!;
    expect(taskA.grammar).toBeTruthy();
    expect(taskA.grammar).toContain('root ::=');
    expect(taskA.disablePromptCache).toBe(true);
    expect(taskA.enableThinking).toBe(false);
    expect(taskA.temperature).toBe(0);
    expect(taskA.system.length).toBeGreaterThan(0);
    expect(taskA.prompt).toBe('what can breed with squirtle?');
  });

  it('abstain short-circuits: zero DB queries, zero Task B, static pool message', async () => {
    const brain = new FakeBrain();
    const worker = new FakeWorker();
    const engine = makeEngine(brain, worker);

    const result = await engine.askNaturalLanguage('what are garchomp base stats?', {
      brainTier: 'plus',
      sessionSettings: settings(),
    });

    expect(result.kind).toBe('abstained');
    if (result.kind === 'abstained') {
      expect(result.staticMessage.length).toBeGreaterThan(0);
      expect(result.trace.origin).toBe('brain');
      expect(result.trace.cypherQuery).toBeNull();
    }
    expect(brain.requests).toHaveLength(1);
    expect(worker.posted.filter((m) => m.type === 'query')).toHaveLength(0);
  });

  it('solved path: K = 1 payload with a fresh 6-hex nonce passed to Task B (no GBNF)', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 5,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 5,
        shown: 1,
        active_constraints: ['allow_ditto=true'],
        top_solution: {
          headline: 'BEST_OPTION [1-hop, level-up]:',
          summaryTag: '1-hop, level-up',
          steps: ['STEP 1 (Donor): Male Horsea (learns Dragon Dance at lv 30)'],
        },
        notes: ['Hatch time: ~5,120 steps.'],
        empty_reason: null,
      },
    };

    const engine = makeEngine(brain);
    const result = await engine.askNaturalLanguage('get dragon dance on squirtle', {
      brainTier: 'plus',
      sessionSettings: settings(),
    });

    expect(result.kind).toBe('solved');
    expect(mockSolve.current!.brainPayload.shown).toBe(1);

    const taskB = brain.requests[1]!;
    expect(taskB.grammar).toBeUndefined();
    expect(taskB.disablePromptCache).toBe(true);
    expect(taskB.enableThinking).toBe(false);
    expect(taskB.temperature).toBe(0);
    expect(taskB.prompt).toContain('BEST_OPTION [1-hop, level-up]:');
    expect(taskB.prompt).toContain('TOTAL_SOLUTIONS: 5');
    const nonce = /<SOLVER_RESULT nonce="([a-f0-9]{6})">/.exec(taskB.prompt)?.[1];
    expect(nonce).toMatch(/^[a-f0-9]{6}$/);
    expect(taskB.prompt).toContain('</SOLVER_RESULT>');

    // A second turn must mint a different nonce (fresh per call).
    await engine.askNaturalLanguage('get dragon dance on squirtle', {
      brainTier: 'plus',
      sessionSettings: settings(),
    });
    const secondNonce = /<SOLVER_RESULT nonce="([a-f0-9]{6})">/.exec(brain.requests[3]!.prompt)?.[1];
    expect(secondNonce).toMatch(/^[a-f0-9]{6}$/);
    expect(secondNonce).not.toBe(nonce);
  });

  it('empty result keeps shown = 0 and still lets Task B explain the empty reason', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Gengar\nmove: Dragon Dance';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'empty',
      total_solutions: 0,
      solutions: [],
      emptyReason: 'No valid route.',
      brainPayload: {
        intent: 'breeding_plan',
        status: 'empty',
        total_solutions: 0,
        shown: 0,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: 'No valid route.',
      },
    };

    const engine = makeEngine(brain);
    const result = await engine.askNaturalLanguage('gengar with dragon dance?', {
      brainTier: 'silly',
      sessionSettings: settings(),
    });

    expect(result.kind).toBe('empty');
    expect(mockSolve.current!.brainPayload.shown).toBe(0);
    expect(brain.requests).toHaveLength(2);
    expect(brain.requests[1]!.prompt).toContain('STATUS: empty');
  });

  it('never mutates SessionSettings (turn overrides stay on the IR)', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nmirror_herb: allow';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 1,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };

    const engine = makeEngine(brain);
    const sessionSettings = settings();
    const before = JSON.stringify(sessionSettings);

    const result = await engine.askNaturalLanguage('mirror herb dragon dance onto squirtle', {
      brainTier: 'plus',
      sessionSettings,
    });

    expect(JSON.stringify(sessionSettings)).toBe(before);
    expect(sessionSettings.allowMirrorHerb).toBe(false);
    if (result.kind === 'solved' || result.kind === 'empty') {
      expect(result.trace.activeOverrides).toContain('allowMirrorHerb');
      expect(result.query.overrides.allowMirrorHerb).toBe(true);
    }
  });

  it('returns ABORTED when the signal is already aborted', async () => {
    const brain = new FakeBrain();
    const engine = makeEngine(brain);
    const controller = new AbortController();
    controller.abort();

    const result = await engine.askNaturalLanguage(
      'anything',
      { brainTier: 'plus', sessionSettings: settings() },
      controller.signal
    );

    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('ABORTED');
    expect(brain.requests).toHaveLength(0);
  });

  it('abort mid-stream returns ABORTED and stops forwarding tokens', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
    brain.taskBResponse = 'one two three four five six';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 1,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };

    const controller = new AbortController();
    const tokens: string[] = [];
    brain.onTaskBToken = () => controller.abort();

    const engine = makeEngine(brain);
    const result = await engine.askNaturalLanguage(
      'dragon dance squirtle',
      {
        brainTier: 'plus',
        sessionSettings: settings(),
        onToken: (chunk) => tokens.push(chunk),
      },
      controller.signal
    );

    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('ABORTED');
    expect(tokens.length).toBeLessThan(6);
  });
});

describe('B09a · askNaturalLanguageWithProgress (app-local seam)', () => {
  it('emits task-a → solving → result-ready → task-b, with the solver turn before Task B prose', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 5,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 5,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };

    const engine = makeEngine(brain);
    const phases: string[] = [];
    const intermediateTurns: unknown[] = [];

    const result = await engine.askNaturalLanguageWithProgress(
      'get dragon dance on squirtle',
      { brainTier: 'plus', sessionSettings: settings() },
      undefined,
      (progress) => {
        phases.push(progress.phase);
        if (progress.phase === 'result-ready') intermediateTurns.push(progress.turn);
      }
    );

    expect(phases).toEqual(['task-a', 'solving', 'result-ready', 'task-b']);
    expect(intermediateTurns).toHaveLength(1);
    const intermediate = intermediateTurns[0] as Extract<EngineTurnResult, { kind: 'solved' }>;
    expect(intermediate.kind).toBe('solved');
    expect(intermediate.prose).toBeUndefined();
    expect(intermediate.trace.timingsMs.llmTaskB).toBeUndefined();

    expect(result.kind).toBe('solved');
    if (result.kind === 'solved') expect(result.prose).toBe('The top route is Squirtle.');
  });

  it('result-ready fires before Task B is even requested', async () => {
    const brain = new FakeBrain();
    brain.taskAResponse = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
    mockSolve.current = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 1,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };

    const engine = makeEngine(brain);
    let resultReadyRequests = -1;
    await engine.askNaturalLanguageWithProgress(
      'get dragon dance on squirtle',
      { brainTier: 'plus', sessionSettings: settings() },
      undefined,
      (progress) => {
        if (progress.phase === 'result-ready') resultReadyRequests = brain.requests.length;
      }
    );

    // Only Task A had been sent to the LLM port when the solver turn was ready.
    expect(resultReadyRequests).toBe(1);
    expect(brain.requests).toHaveLength(2);
  });

  it('abstain emits result-ready with the static refusal and never reaches solving/task-b', async () => {
    const brain = new FakeBrain();
    const worker = new FakeWorker();
    const engine = makeEngine(brain, worker);
    const phases: string[] = [];

    const result = await engine.askNaturalLanguageWithProgress(
      'what are garchomp base stats?',
      { brainTier: 'plus', sessionSettings: settings() },
      undefined,
      (progress) => phases.push(progress.phase)
    );

    expect(phases).toEqual(['task-a', 'result-ready']);
    expect(result.kind).toBe('abstained');
    if (result.kind === 'abstained') expect(result.staticMessage.length).toBeGreaterThan(0);
    expect(brain.requests).toHaveLength(1);
    expect(worker.posted.filter((m) => m.type === 'query')).toHaveLength(0);
  });

  it('plain askNaturalLanguage keeps its contract (no progress listener involved)', async () => {
    const brain = new FakeBrain();
    const engine = makeEngine(brain);
    const result = await engine.askNaturalLanguage('what can breed with squirtle?', {
      brainTier: 'plus',
      sessionSettings: settings(),
    });
    expect(result.kind).toBe('abstained');
    expect(brain.requests).toHaveLength(1);
  });

  it('bootMemory boots the worker without running any query or preset solve', async () => {
    const brain = new FakeBrain();
    const worker = new FakeWorker();
    const engine = makeEngine(brain, worker);

    await engine.bootMemory();

    expect(worker.posted.some((m) => m.type === 'boot')).toBe(true);
    expect(worker.posted.filter((m) => m.type === 'query')).toHaveLength(0);
    expect(brain.requests).toHaveLength(0);
  });
});
