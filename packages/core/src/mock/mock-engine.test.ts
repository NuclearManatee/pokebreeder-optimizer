import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type BreederQueryIR } from '../contracts/query-ir.js';
import type { ProgressEvent } from '../contracts/engine-port.js';
import { formatDsl } from '../dsl/formatter.js';
import { parseDsl } from '../dsl/parser.js';
import { TERMINAL_FIELDS, TERMINAL_PRESETS } from '../schema/terminal-schema.js';
import { applyGraphAction } from '../ui-mapper/apply-action.js';
import { MockBreederEngine } from './mock-engine.js';

describe('packages/core/src/mock · MockBreederEngine & UI Mapper', () => {
  it('solves presets, emits ProgressBus events, and returns purely geometric GraphScene + ResultCards', async () => {
    const engine = new MockBreederEngine();
    const events: ProgressEvent[] = [];
    const unsub = engine.subscribeProgress((ev) => events.push(ev));

    const presets = engine.getPresets();
    expect(presets.length).toBeGreaterThanOrEqual(5);
    const squirtlePreset = presets.find((p) => p.id === 'squirtle-aqua-jet')!;

    const res = await engine.solveStructured(squirtlePreset.ir, DEFAULT_SETTINGS);
    unsub();

    expect(res.kind).toBe('solved');
    if (res.kind === 'solved') {
      expect(res.solve.brainPayload.shown).toBe(1);
      expect(res.graph.activePathId).toBe('path-1');
      expect(res.cards[0]?.isTop1).toBe(true);
      expect(res.trace.cypherQuery).toContain('MATCH');
    }
    expect(events.some((e) => e.stage === 'ready')).toBe(true);
  });

  it('handles empty [], abstain static short-circuit, Silly vs Plus contrast, and AbortSignal', async () => {
    const engine = new MockBreederEngine();
    const streamed: string[] = [];

    const abstainRes = await engine.askNaturalLanguage(
      'What EVs should I use for VGC?',
      { brainTier: 'plus', sessionSettings: DEFAULT_SETTINGS }
    );
    expect(abstainRes.kind).toBe('abstained');
    if (abstainRes.kind === 'abstained') {
      expect(abstainRes.reason).toBe('battle_stats');
      expect(abstainRes.trace.cypherQuery).toBeNull();
    }

    const sillyRes = await engine.askNaturalLanguage(
      'How do I breed Dragon Dance onto Squirtle?',
      { brainTier: 'silly', sessionSettings: DEFAULT_SETTINGS }
    );
    const plusRes = await engine.askNaturalLanguage(
      'How do I breed Dragon Dance onto Squirtle?',
      {
        brainTier: 'plus',
        sessionSettings: DEFAULT_SETTINGS,
        onToken: (tok) => streamed.push(tok),
      }
    );
    expect(sillyRes.kind).toBe('solved');
    expect(plusRes.kind).toBe('solved');
    if (sillyRes.kind === 'solved' && plusRes.kind === 'solved') {
      expect(plusRes.prose).not.toBe(sillyRes.prose);
      expect(plusRes.prose).toContain('Horsea');
      expect(streamed.join('').trim()).toBe(plusRes.prose);
    }

    const emptyRes = await engine.askNaturalLanguage(
      'Teach Pichu Volt Tackle with forbid evo items',
      { brainTier: 'plus', sessionSettings: DEFAULT_SETTINGS }
    );
    expect(emptyRes.kind).toBe('empty');
    if (emptyRes.kind === 'empty') {
      expect(emptyRes.graph.edges).toEqual([]);
      expect(emptyRes.solve.brainPayload.shown).toBe(0);
    }

    const ac = new AbortController();
    ac.abort();
    const aborted = await engine.solveStructured(
      engine.getPresets()[0]!.ir,
      DEFAULT_SETTINGS,
      ac.signal
    );
    expect(aborted.kind).toBe('error');
    if (aborted.kind === 'error') expect(aborted.errorCode).toBe('ABORTED');
  });

  it('enforces SAFE_GUARD and simulated R2/Contract errors + applyGraphAction immutability', async () => {
    const safeGuardEngine = new MockBreederEngine({ safeGuard: true });
    const guardRes = await safeGuardEngine.askNaturalLanguage('Squirtle Dragon Dance', {
      brainTier: 'plus',
      sessionSettings: DEFAULT_SETTINGS,
    });
    expect(guardRes.kind).toBe('error');
    if (guardRes.kind === 'error') expect(guardRes.errorCode).toBe('OOM_GUARD');

    const mismatchEngine = new MockBreederEngine({ simulatedError: 'CONTRACT_VERSION_MISMATCH' });
    const mismatchRes = await mismatchEngine.solveStructured(
      mismatchEngine.getPresets()[0]!.ir,
      DEFAULT_SETTINGS
    );
    expect(mismatchRes.kind).toBe('error');
    if (mismatchRes.kind === 'error') expect(mismatchRes.errorCode).toBe('CONTRACT_VERSION_MISMATCH');

    const baseDraft = safeGuardEngine.getPresets()[0]!.ir;
    const toggled = applyGraphAction(baseDraft, {
      type: 'TOGGLE_CONSTRAINT_TAG',
      constraintKey: 'allowMirrorHerb',
    });
    expect(toggled.constraints.allowMirrorHerb).toBe(true);
    expect(toggled.overrides.allowMirrorHerb).toBe(true);
    expect(baseDraft.constraints.allowMirrorHerb).toBe(false);
  });

  it('solves every single TERMINAL_PRESETS fixture cleanly without empty regressions', async () => {
    const engine = new MockBreederEngine();
    for (const preset of engine.getPresets()) {
      const res = await engine.solveStructured(preset.ir, DEFAULT_SETTINGS);
      expect(res.kind, `Preset "${preset.id}" should solve`).toBe('solved');
    }
  });

  it('applies the per-turn request over SessionSettings in both directions (B02-H02 decided policy)', async () => {
    const engine = new MockBreederEngine();
    const scytherPreset = engine.getPresets().find((p) => p.id === 'scyther-no-trade')!;

    // A per-turn `trade: allow` (constraints field, empty patch) loosens a
    // session-level forbid: the Scizor trade route reappears for this turn.
    const permissiveDraft: BreederQueryIR = {
      ...scytherPreset.ir,
      overrides: {},
      constraints: { ...DEFAULT_SETTINGS, forbidTrade: false, excludedFamilies: [] },
    };
    const res = await engine.solveStructured(permissiveDraft, {
      ...DEFAULT_SETTINGS,
      forbidTrade: true,
    });
    expect(res.kind).toBe('solved');
    if (res.kind !== 'solved') return;
    expect(res.query.constraints.forbidTrade).toBe(false);
    expect(res.query.overrides.forbidTrade).toBe(false); // recorded for the trace
    expect(res.trace.activeOverrides).toContain('forbidTrade');
    expect(res.trace.dslText).toContain('trade: allow'); // I1: override visible in dslText
    expect(res.solve.solutions.length).toBe(2);
    expect(
      res.solve.solutions.some(
        (s) => s.kind === 'evolution_path' && s.edges.some((e) => e.requiresTrade)
      )
    ).toBe(true);

    // A per-turn forbid still tightens the session default (original audit
    // case): constraints edited directly with an empty overrides patch.
    const auditDraft: BreederQueryIR = {
      ...scytherPreset.ir,
      overrides: {},
      constraints: { ...DEFAULT_SETTINGS, forbidTrade: true, excludedFamilies: [] },
    };
    const res2 = await engine.solveStructured(auditDraft, DEFAULT_SETTINGS);
    expect(res2.kind).toBe('solved');
    if (res2.kind !== 'solved') return;
    expect(res2.query.constraints.forbidTrade).toBe(true);
    expect(res2.trace.activeOverrides).toContain('forbidTrade');
    expect(res2.solve.solutions.length).toBe(1);
    expect(
      res2.solve.solutions.every(
        (s) => s.kind !== 'evolution_path' || s.edges.every((e) => !e.requiresTrade)
      )
    ).toBe(true);

    // A forbidding override is never dropped, even when the constraints
    // field disagrees: the override wins within the per-turn layer.
    const overrideForbidsDraft: BreederQueryIR = {
      ...scytherPreset.ir,
      overrides: { forbidTrade: true },
      constraints: { ...DEFAULT_SETTINGS, forbidTrade: false, excludedFamilies: [] },
    };
    const res3 = await engine.solveStructured(overrideForbidsDraft, DEFAULT_SETTINGS);
    expect(res3.kind).toBe('solved');
    if (res3.kind === 'solved') {
      expect(res3.query.constraints.forbidTrade).toBe(true);
      expect(res3.query.overrides.forbidTrade).toBe(true);
      expect(res3.trace.activeOverrides).toContain('forbidTrade');
      expect(res3.solve.solutions.length).toBe(1);
    }

    // Likewise a permissive override beats a stale forbidding constraints
    // field — the explicit per-turn toggle is authoritative within the layer.
    const permissiveOverrideDraft: BreederQueryIR = {
      ...scytherPreset.ir,
      overrides: { forbidTrade: false },
      constraints: { ...DEFAULT_SETTINGS, forbidTrade: true, excludedFamilies: [] },
    };
    const res4 = await engine.solveStructured(permissiveOverrideDraft, DEFAULT_SETTINGS);
    expect(res4.kind).toBe('solved');
    if (res4.kind === 'solved') {
      expect(res4.query.constraints.forbidTrade).toBe(false);
      expect(res4.solve.solutions.length).toBe(2);
    }
  });

  it('applies per-turn mirror_herb in both directions over SessionSettings (B02-H02 decided policy)', async () => {
    const engine = new MockBreederEngine();
    const squirtlePreset = engine.getPresets().find((p) => p.id === 'squirtle-aqua-jet')!;

    // Per-turn `mirror_herb: allow` (constraints field) over a session default
    // of off: the 0-hop Mirror Herb shortcut is enabled for this turn.
    const allowDraft: BreederQueryIR = {
      ...squirtlePreset.ir,
      overrides: {},
      constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: true, excludedFamilies: [] },
    };
    const res = await engine.solveStructured(allowDraft, DEFAULT_SETTINGS);
    expect(res.kind).toBe('solved');
    if (res.kind !== 'solved') return;
    expect(res.query.constraints.allowMirrorHerb).toBe(true);
    expect(res.trace.activeOverrides).toContain('allowMirrorHerb');
    expect(res.trace.dslText).toContain('mirror_herb: allow'); // I1: override visible in dslText
    expect(
      res.solve.solutions.some((s) => s.kind === 'breeding_plan' && s.subKind === 'mirror_herb')
    ).toBe(true);

    // Per-turn forbid (override) over a session default of on, with a stale
    // permissive constraints field: the override wins and the route vanishes.
    const forbidDraft: BreederQueryIR = {
      ...squirtlePreset.ir,
      overrides: { allowMirrorHerb: false },
      constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: true, excludedFamilies: [] },
    };
    const res2 = await engine.solveStructured(forbidDraft, {
      ...DEFAULT_SETTINGS,
      allowMirrorHerb: true,
    });
    expect(res2.kind).toBe('solved');
    if (res2.kind === 'solved') {
      expect(res2.query.constraints.allowMirrorHerb).toBe(false);
      expect(res2.trace.activeOverrides).toContain('allowMirrorHerb');
      expect(
        res2.solve.solutions.some((s) => s.kind === 'breeding_plan' && s.subKind === 'mirror_herb')
      ).toBe(false);
    }
  });

  it('keeps maxHops Settings-bound and records the adjustment in the trace (B02-H02 + M1/L2)', async () => {
    const engine = new MockBreederEngine();
    const squirtlePreset = engine.getPresets().find((p) => p.id === 'squirtle-aqua-jet')!;

    // Session caps at 1 hop; a 3-hop IR request cannot raise the cap
    // (maxHops is Settings-only per ui-decoupling §2). The cap is recorded
    // in the dedicated trace field — dslText stays pure Form A DSL.
    const raisedDraft: BreederQueryIR = {
      ...squirtlePreset.ir,
      overrides: {},
      constraints: { ...DEFAULT_SETTINGS, maxHops: 3, excludedFamilies: [] },
    };
    const capped = await engine.solveStructured(raisedDraft, {
      ...DEFAULT_SETTINGS,
      maxHops: 1,
    });
    expect(capped.kind).toBe('solved');
    if (capped.kind !== 'solved') return;
    expect(capped.query.constraints.maxHops).toBe(1);
    expect(capped.solve.solutions.length).toBe(1);
    for (const sol of capped.solve.solutions) {
      expect(sol.kind).toBe('breeding_plan');
      if (sol.kind === 'breeding_plan') {
        expect(sol.hopCount).toBeLessThanOrEqual(1);
      }
    }
    expect(capped.trace.dslText).not.toContain('# max_hops');
    expect(capped.trace.maxHopsAdjustment).toEqual({
      requested: 3,
      effective: 1,
      direction: 'capped-by-settings',
    });

    // The IR may only tighten: a 1-hop request under default settings is
    // honored as requested, and the tightening is recorded (L2), not silent.
    const tightenedDraft: BreederQueryIR = {
      ...squirtlePreset.ir,
      overrides: {},
      constraints: { ...DEFAULT_SETTINGS, maxHops: 1, excludedFamilies: [] },
    };
    const tightened = await engine.solveStructured(tightenedDraft, DEFAULT_SETTINGS);
    expect(tightened.kind).toBe('solved');
    if (tightened.kind === 'solved') {
      expect(tightened.query.constraints.maxHops).toBe(1);
      expect(tightened.solve.solutions.length).toBe(1);
      expect(tightened.trace.dslText).not.toContain('# max_hops');
      expect(tightened.trace.maxHopsAdjustment).toEqual({
        requested: 1,
        effective: 1,
        direction: 'per-turn-tightened',
      });
    }

    // Control: session 3 + IR 3 still surfaces the 2-hop Horsea -> Axew route
    // with no adjustment note.
    const full = await engine.solveStructured(squirtlePreset.ir, DEFAULT_SETTINGS);
    expect(full.kind).toBe('solved');
    if (full.kind === 'solved') {
      expect(full.solve.solutions.length).toBe(2);
      expect(
        full.solve.solutions.some((s) => s.kind === 'breeding_plan' && s.hopCount === 2)
      ).toBe(true);
      expect(full.trace.maxHopsAdjustment).toBeUndefined();
    }
  });

  it('keeps trace.dslText parseable Form A DSL that round-trips for solved turns, including a capped one (M1)', async () => {
    const engine = new MockBreederEngine();
    const squirtlePreset = engine.getPresets().find((p) => p.id === 'squirtle-aqua-jet')!;
    const scytherPreset = engine.getPresets().find((p) => p.id === 'scyther-no-trade')!;

    // Capped turn: the adjustment lives in trace.maxHopsAdjustment, so the
    // codec string still parses and byte-round-trips.
    const cappedSettings = { ...DEFAULT_SETTINGS, maxHops: 1 as const };
    const capped = await engine.solveStructured(
      {
        ...squirtlePreset.ir,
        overrides: {},
        constraints: { ...DEFAULT_SETTINGS, maxHops: 3, excludedFamilies: [] },
      },
      cappedSettings
    );
    expect(capped.kind).toBe('solved');
    if (capped.kind !== 'solved') return;
    const cappedReparse = parseDsl(capped.trace.dslText!, cappedSettings);
    expect(cappedReparse.intent).toBe('breeding_plan');
    expect(cappedReparse.entities.targetPokemon).toBe('squirtle');
    expect(cappedReparse.entities.move).toBe('aqua-jet');
    expect(formatDsl(cappedReparse, cappedSettings)).toBe(capped.trace.dslText);

    // Turn with an active override line: still parseable and round-trips.
    const forbidSettings = { ...DEFAULT_SETTINGS, forbidTrade: true as const };
    const permissive = await engine.solveStructured(
      {
        ...scytherPreset.ir,
        overrides: {},
        constraints: { ...DEFAULT_SETTINGS, forbidTrade: false, excludedFamilies: [] },
      },
      forbidSettings
    );
    expect(permissive.kind).toBe('solved');
    if (permissive.kind !== 'solved') return;
    expect(permissive.trace.dslText).toContain('trade: allow'); // I1: override visible in dslText
    const permissiveReparse = parseDsl(permissive.trace.dslText!, forbidSettings);
    expect(permissiveReparse.constraints.forbidTrade).toBe(false);
    expect(formatDsl(permissiveReparse, forbidSettings)).toBe(permissive.trace.dslText);

    // Default solved turn: parseable, round-trips, no adjustment note.
    const full = await engine.solveStructured(squirtlePreset.ir, DEFAULT_SETTINGS);
    expect(full.kind).toBe('solved');
    if (full.kind === 'solved') {
      const fullReparse = parseDsl(full.trace.dslText!, DEFAULT_SETTINGS);
      expect(formatDsl(fullReparse, DEFAULT_SETTINGS)).toBe(full.trace.dslText);
    }
  });

  it('routes the Brain path through the same derivation: trade beats Settings both ways (R1)', async () => {
    const engine = new MockBreederEngine();

    // Brain `trade: allow` loosens a Settings-level forbid (same effective-IR
    // derivation as the Guided path — the two can no longer disagree).
    const allowed = await engine.askNaturalLanguage(
      'Evolve my Scyther; allow trade evolutions.',
      { brainTier: 'plus', sessionSettings: { ...DEFAULT_SETTINGS, forbidTrade: true } }
    );
    expect(allowed.kind).toBe('solved');
    if (allowed.kind !== 'solved') return;
    expect(allowed.query.constraints.forbidTrade).toBe(false);
    expect(allowed.trace.activeOverrides).toContain('forbidTrade');
    expect(allowed.trace.dslText).toContain('trade: allow');
    expect(allowed.solve.solutions.length).toBe(2);
    expect(
      allowed.solve.solutions.some(
        (s) => s.kind === 'evolution_path' && s.edges.some((e) => e.requiresTrade)
      )
    ).toBe(true);

    // Brain `trade: forbid` tightens a Settings-level allow.
    const forbidden = await engine.askNaturalLanguage('Evolve my Scyther; no trade please.', {
      brainTier: 'plus',
      sessionSettings: DEFAULT_SETTINGS,
    });
    expect(forbidden.kind).toBe('solved');
    if (forbidden.kind === 'solved') {
      expect(forbidden.query.constraints.forbidTrade).toBe(true);
      expect(forbidden.trace.activeOverrides).toContain('forbidTrade');
      expect(forbidden.trace.dslText).toContain('trade: forbid');
      expect(forbidden.solve.solutions.length).toBe(1);
      expect(
        forbidden.solve.solutions.every(
          (s) => s.kind !== 'evolution_path' || s.edges.every((e) => !e.requiresTrade)
        )
      ).toBe(true);
    }
  });

  it('still abstains on off-topic Scyther prompts after narrowing inferMockDsl (L1)', async () => {
    const engine = new MockBreederEngine();

    // "evolve" phrasing is required for the Scyther mapping; generic Scyther
    // mentions fall back to the static abstain pool like before.
    const offTopic = await engine.askNaturalLanguage('What is Scyther good at?', {
      brainTier: 'plus',
      sessionSettings: DEFAULT_SETTINGS,
    });
    expect(offTopic.kind).toBe('abstained');
    if (offTopic.kind === 'abstained') {
      expect(offTopic.reason).toBe('off_topic');
      expect(offTopic.trace.cypherQuery).toBeNull();
    }

    const evolutionChat = await engine.askNaturalLanguage(
      'Tell me about Scyther evolution.',
      { brainTier: 'plus', sessionSettings: DEFAULT_SETTINGS }
    );
    expect(evolutionChat.kind).toBe('abstained');
    if (evolutionChat.kind === 'abstained') {
      expect(evolutionChat.reason).toBe('off_topic');
    }
  });

  it('returns kind:"error" (never throws) for incomplete Guided drafts (B02-M10)', async () => {
    const engine = new MockBreederEngine();
    const incompleteDraft: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: {},
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    // breeding_plan with no target / hatch_booster / nature fields cannot be
    // compiled; the engine must surface a structured error turn, not a thrown
    // CompilerError leaking out of the port boundary.
    const res = await engine.solveStructured(incompleteDraft, DEFAULT_SETTINGS);
    expect(res.kind).toBe('error');
    if (res.kind === 'error') {
      expect(res.errorCode).toBe('DSL_COMPILE_ERROR');
      expect(res.message).toContain('target');
    }

    // Ditto-forbidden egg_bridge-style incompleteness routes through the same
    // structured error surface.
    const noGroups: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'egg_bridge',
      entities: {},
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const res2 = await engine.solveStructured(noGroups, DEFAULT_SETTINGS);
    expect(res2.kind).toBe('error');
    if (res2.kind === 'error') {
      expect(res2.errorCode).toBe('DSL_COMPILE_ERROR');
    }
  });

  it('exports TERMINAL_FIELDS / TERMINAL_PRESETS frozen so shared schema objects cannot mutate (B02-L09)', () => {
    expect(Object.isFrozen(TERMINAL_FIELDS)).toBe(true);
    expect(Object.isFrozen(TERMINAL_PRESETS)).toBe(true);
    for (const field of TERMINAL_FIELDS) {
      expect(Object.isFrozen(field)).toBe(true);
    }
    for (const preset of TERMINAL_PRESETS) {
      expect(Object.isFrozen(preset)).toBe(true);
      expect(Object.isFrozen(preset.ir)).toBe(true);
      expect(Object.isFrozen(preset.ir.entities)).toBe(true);
      expect(Object.isFrozen(preset.ir.constraints)).toBe(true);
    }
  });
});
