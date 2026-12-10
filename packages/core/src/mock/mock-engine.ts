import {
  DEFAULT_SETTINGS,
  type BreederQueryIR,
  type SessionSettings,
} from '../contracts/query-ir.js';
import type {
  BreederEnginePort,
  EngineErrorCode,
  EngineTurnResult,
  ProgressBus,
  ProgressEvent,
  QueryExecutionTrace,
} from '../contracts/engine-port.js';
import type {
  CatalogItem,
  CatalogKind,
  TerminalFieldDescriptor,
  TerminalPreset,
} from '../contracts/terminal-schema.js';
import { compileQueryToCypher, CompilerError } from '../compiler/cypher-compiler.js';
import { assertReadOnlyCypher } from '../compiler/read-only-guard.js';
import { DslParseError, searchCatalogItems } from '../dsl/entity-resolver.js';
import { formatDsl } from '../dsl/formatter.js';
import {
  deriveEffectiveIr,
  getActiveOverrides,
  selectAbstainMessage,
} from '../dsl/merge-settings.js';
import { parseDsl } from '../dsl/parser.js';
import { TERMINAL_FIELDS, TERMINAL_PRESETS } from '../schema/terminal-schema.js';
import { serializeBrainPayload } from '../solver/brain-payload.js';
import { solveBreederQuery } from '../solver/solver.js';
import { mapSolveToTurnResult } from '../ui-mapper/graph-mapper.js';
import { createMockGraphRunner } from './fixtures.js';

export function createProgressBus(): ProgressBus {
  const listeners = new Set<(ev: ProgressEvent) => void>();
  return {
    emit(event) {
      for (const cb of listeners) cb(event);
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

export interface MockEngineOptions {
  safeGuard?: boolean;
  simulatedError?: EngineErrorCode | null;
}

function inferMockDsl(prompt: string): string {
  const lower = prompt.toLowerCase();
  if (/\b(iv|ivs|ev|evs|damage|vgc|destiny knot|base stat)\b/.test(lower)) {
    return 'intent: abstain\nreason: battle_stats';
  }
  if (/\b(mega|gigantamax|dynamax|incense|sun and moon|gen 7)\b/.test(lower)) {
    return 'intent: abstain\nreason: unsupported_gen';
  }
  if (/\band\b.*\b(egg move|moves)\b/.test(lower) || lower.includes('both ')) {
    return 'intent: abstain\nreason: multi_move';
  }
  if (lower.includes('volt tackle') && lower.includes('pichu')) {
    const mirror = lower.includes('mirror herb') ? '\nmirror_herb: allow' : '';
    const forbidEvo = lower.includes('no evo') || lower.includes('forbid') ? '\nevo_items: forbid' : '';
    return `intent: breeding_plan\ntarget: Pichu\nmove: Volt Tackle${mirror}${forbidEvo}`;
  }
  if (lower.includes('dragon dance') && lower.includes('squirtle')) {
    const mirror = lower.includes('mirror herb') ? '\nmirror_herb: allow' : '';
    const trade = lower.includes('no trade') ? '\ntrade: forbid' : '';
    return `intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance${mirror}${trade}`;
  }
  if (lower.includes('scyther') && (lower.includes('kleavor') || lower.includes('evolve'))) {
    const to = lower.includes('kleavor') ? '\nto: Kleavor' : '';
    const trade = lower.includes('allow trade') ? '\ntrade: allow' : '\ntrade: forbid';
    return `intent: evolution_path\nfrom: Scyther${to}${trade}`;
  }
  if (lower.includes('bridge') || (lower.includes('monster') && lower.includes('water 1'))) {
    return 'intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1';
  }
  if (lower.includes('hatch') || lower.includes('flame body')) {
    return 'intent: breeding_plan\nhatch_booster: true';
  }
  if (lower.includes('gengar') && lower.includes('hidden')) {
    return 'intent: breeding_plan\ntarget: Gengar\nability: hidden';
  }
  return 'intent: abstain\nreason: off_topic';
}

/**
 * M1/L2: records the only session-bound constraint adjustment (maxHops) for
 * the trace. `capped-by-settings` when the turn's request was lowered to the
 * SessionSettings cap; `per-turn-tightened` when the turn asked for fewer
 * hops than the session default (honored as requested, still surfaced so the
 * adjustment is never silent). dslText stays pure Form A DSL.
 */
export function maxHopsAdjustmentNote(
  requested: BreederQueryIR['constraints']['maxHops'],
  effective: BreederQueryIR['constraints']['maxHops'],
  sessionMaxHops: SessionSettings['maxHops']
): QueryExecutionTrace['maxHopsAdjustment'] {
  if (requested > effective) {
    return { requested, effective, direction: 'capped-by-settings' };
  }
  if (effective < sessionMaxHops) {
    return { requested, effective, direction: 'per-turn-tightened' };
  }
  return undefined;
}

export class MockBreederEngine implements BreederEnginePort {
  private readonly bus = createProgressBus();
  private readonly runner = createMockGraphRunner();
  private readonly opts: MockEngineOptions;

  constructor(opts: MockEngineOptions = {}) {
    this.opts = opts;
  }

  getTerminalSchema(): TerminalFieldDescriptor[] {
    return TERMINAL_FIELDS;
  }

  getPresets(): TerminalPreset[] {
    return TERMINAL_PRESETS;
  }

  async searchCatalog(kind: CatalogKind, query: string, limit = 8): Promise<CatalogItem[]> {
    return searchCatalogItems(kind, query, limit);
  }

  subscribeProgress(cb: (ev: ProgressEvent) => void): () => void {
    return this.bus.subscribe(cb);
  }

  async runReadOnlyCypher(cypher: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) {
      throw new Error('ABORTED');
    }
    assertReadOnlyCypher(cypher);
    return this.runner.query(cypher);
  }

  async solveStructured(
    query: BreederQueryIR,
    sessionSettings: SessionSettings = DEFAULT_SETTINGS,
    signal?: AbortSignal
  ): Promise<EngineTurnResult> {
    if (signal?.aborted) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }
    if (this.opts.simulatedError) {
      return {
        kind: 'error',
        errorCode: this.opts.simulatedError,
        message: `Simulated runtime error: ${this.opts.simulatedError}`,
      };
    }

    this.bus.emit({ stage: 'ir_parsed', message: `Mode: ${query.intent}` });
    this.bus.emit({ stage: 'ready', message: 'Eyes Ready' });

    // B02-H02: the per-turn request (IR constraints + overrides) wins over
    // SessionSettings in both directions; only maxHops stays Settings-bound
    // (the IR may tighten it, never raise it).
    const effectiveIR = deriveEffectiveIr(query, sessionSettings);
    const dslText = formatDsl(effectiveIR, sessionSettings);
    const activeOverrides = getActiveOverrides(effectiveIR, sessionSettings);
    // M1/L2: maxHops is Settings-only and not an overrides key, so a
    // capped/tightened request is surfaced via the dedicated trace field —
    // never inside dslText, which must stay Form A parseable.
    const maxHopsAdjustment = maxHopsAdjustmentNote(
      query.constraints.maxHops,
      effectiveIR.constraints.maxHops,
      sessionSettings.maxHops
    );

    if (effectiveIR.intent === 'abstain') {
      const reason = effectiveIR.abstainReason ?? 'off_topic';
      return {
        kind: 'abstained',
        query: effectiveIR,
        reason,
        staticMessage: selectAbstainMessage(reason, dslText),
        trace: {
          origin: 'guided-terminal',
          dslText,
          cypherQuery: null,
          activeOverrides,
          maxHopsAdjustment,
          timingsMs: { compile: 1, db: 0, solve: 0 },
        },
      };
    }

    // B02-M10: an incomplete draft (e.g. breeding_plan with no target) cannot
    // compile; the port boundary must surface a structured error turn instead
    // of leaking a thrown CompilerError into the application.
    let plan;
    let solve;
    try {
      plan = compileQueryToCypher(effectiveIR);
      solve = await solveBreederQuery(effectiveIR, this.runner);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof DslParseError && err.code === 'ENTITY_UNRESOLVED') {
        return { kind: 'error', errorCode: 'ENTITY_UNRESOLVED', message };
      }
      if (err instanceof CompilerError || err instanceof DslParseError) {
        return { kind: 'error', errorCode: 'DSL_COMPILE_ERROR', message };
      }
      throw err;
    }

    const trace: QueryExecutionTrace = {
      origin: 'guided-terminal',
      dslText,
      cypherQuery: plan.cypher,
      cypherParams: plan.params,
      activeOverrides,
      maxHopsAdjustment,
      timingsMs: { compile: 2, db: 4, solve: 1 },
    };

    return mapSolveToTurnResult(effectiveIR, solve, trace);
  }

  async askNaturalLanguage(
    prompt: string,
    opts: {
      brainTier: 'silly' | 'plus';
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal?: AbortSignal
  ): Promise<EngineTurnResult> {
    if (signal?.aborted) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }
    if (this.opts.simulatedError) {
      return {
        kind: 'error',
        errorCode: this.opts.simulatedError,
        message: `Simulated runtime error: ${this.opts.simulatedError}`,
      };
    }
    if (this.opts.safeGuard) {
      return {
        kind: 'error',
        errorCode: 'OOM_GUARD',
        message: 'SAFE_GUARD profile active: local LLM disabled; use Guided Terminal.',
      };
    }

    this.bus.emit({ stage: 'checking_header', message: 'Checking model contract...' });
    this.bus.emit({
      stage: 'model_streaming',
      bytesLoaded: 256_000_000,
      bytesTotal: 533_000_000,
      etaSeconds: 2,
      message: 'Streaming mock GGUF...',
    });
    this.bus.emit({ stage: 'warming_up', message: 'Warming up Brain...' });

    const dslText = inferMockDsl(prompt);
    // R1: the Brain path routes through the same effective-IR derivation as
    // the Guided Terminal so both sources enforce identical precedence and
    // can never disagree on the same query.
    const parsed = parseDsl(dslText, opts.sessionSettings);
    const ir = deriveEffectiveIr(parsed, opts.sessionSettings);
    const activeOverrides = getActiveOverrides(ir, opts.sessionSettings);
    const maxHopsAdjustment = maxHopsAdjustmentNote(
      parsed.constraints.maxHops,
      ir.constraints.maxHops,
      opts.sessionSettings.maxHops
    );

    if (ir.intent === 'abstain') {
      const reason = ir.abstainReason ?? 'off_topic';
      this.bus.emit({ stage: 'ready', message: 'Static refusal returned' });
      return {
        kind: 'abstained',
        query: ir,
        reason,
        staticMessage: selectAbstainMessage(reason, prompt),
        trace: {
          origin: 'brain',
          dslText,
          cypherQuery: null,
          activeOverrides,
          maxHopsAdjustment,
          timingsMs: { llmTaskA: 120, compile: 0, db: 0, solve: 0 },
        },
      };
    }

    // B02-M10: same structured-error surface on the Brain path.
    let plan;
    let solve;
    try {
      plan = compileQueryToCypher(ir);
      solve = await solveBreederQuery(ir, this.runner);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof DslParseError && err.code === 'ENTITY_UNRESOLVED') {
        return { kind: 'error', errorCode: 'ENTITY_UNRESOLVED', message };
      }
      if (err instanceof CompilerError || err instanceof DslParseError) {
        return { kind: 'error', errorCode: 'DSL_COMPILE_ERROR', message };
      }
      throw err;
    }
    const serialized = serializeBrainPayload(solve.brainPayload);

    let prose: string;
    if (opts.brainTier === 'silly') {
      prose =
        solve.status === 'empty'
          ? 'Maybe try breeding with another Pokémon or check a different move.'
          : 'Try pairing a Dragon or Water Pokémon at the Picnic Basket.';
    } else {
      prose =
        solve.status === 'empty'
          ? `No valid Gen 9 route satisfies all active constraints. ${solve.emptyReason ?? ''}`
          : `${solve.brainPayload.top_solution?.steps.join(' ') ?? ''} ${solve.total_solutions > 1 ? `This is the top route out of ${solve.total_solutions} valid options—open Eyes to inspect the rest.` : ''}`.trim();
    }

    if (opts.onToken) {
      for (const word of prose.split(' ')) {
        if (signal?.aborted) {
          return { kind: 'error', errorCode: 'ABORTED', message: 'Stream aborted.' };
        }
        opts.onToken(`${word} `);
      }
    }

    this.bus.emit({ stage: 'ready', message: 'Brain ready' });

    const trace: QueryExecutionTrace = {
      origin: 'brain',
      dslText,
      cypherQuery: plan.cypher,
      cypherParams: { ...plan.params, serializedPayloadLength: serialized.length },
      activeOverrides,
      maxHopsAdjustment,
      timingsMs: { llmTaskA: 140, compile: 2, db: 4, solve: 1, llmTaskB: 210 },
    };

    return mapSolveToTurnResult(ir, solve, trace, prose);
  }
}
