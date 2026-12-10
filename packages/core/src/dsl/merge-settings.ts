import {
  DEFAULT_SETTINGS,
  type AbstainReason,
  type BreederQueryIR,
  type SessionSettings,
} from '../contracts/query-ir.js';

export type ConstraintOverridePatch = Partial<{
  allowMirrorHerb: boolean;
  allowDitto: boolean;
  forbidTrade: boolean;
  forbidEvoItems: boolean;
}>;

const OVERRIDE_KEYS: ReadonlyArray<keyof BreederQueryIR['overrides']> = [
  'allowMirrorHerb',
  'allowDitto',
  'forbidTrade',
  'forbidEvoItems',
];

/**
 * Overlays per-turn DSL overrides onto SessionSettings without mutating SessionSettings.
 */
export function mergeQueryWithSettings(
  overridePatch: ConstraintOverridePatch,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS,
  excludedFamilies: string[] = []
): {
  constraints: BreederQueryIR['constraints'];
  overrides: BreederQueryIR['overrides'];
} {
  const overrides: BreederQueryIR['overrides'] = {};
  for (const key of OVERRIDE_KEYS) {
    const val = overridePatch[key];
    if (val !== undefined) {
      overrides[key] = val;
    }
  }

  const constraints: BreederQueryIR['constraints'] = {
    allowMirrorHerb: overrides.allowMirrorHerb ?? sessionSettings.allowMirrorHerb,
    allowDitto: overrides.allowDitto ?? sessionSettings.allowDitto,
    forbidTrade: overrides.forbidTrade ?? sessionSettings.forbidTrade,
    forbidEvoItems: overrides.forbidEvoItems ?? sessionSettings.forbidEvoItems,
    maxHops: sessionSettings.maxHops,
    excludedFamilies: Array.from(new Set(excludedFamilies)),
  };

  return { constraints, overrides };
}

/**
 * Builds the effective BreederQueryIR at the BreederEnginePort boundary.
 * Decided policy: the per-turn request — `BreederQueryIR.constraints` plus
 * the explicit `overrides` patch emitted by the DSL / Guided Terminal — wins
 * over SessionSettings in BOTH directions. A per-turn `trade: allow` loosens
 * a session default; a per-turn forbid tightens it. Within the per-turn layer
 * an explicit override beats the constraints field (`TOGGLE_CONSTRAINT_TAG`
 * keeps the two in sync for UI edits). SessionSettings supply defaults for
 * anything the turn does not mention (`parseDsl` pre-merges them into
 * constraints, and Guided drafts initialize from Settings). The only
 * session-bound value is `maxHops` (Settings-only per
 * `domain-ui-decoupling` §2): the turn may tighten it via `min()`, never
 * raise it. The per-turn override map is re-derived from the effective
 * constraints vs SessionSettings so the trace and `formatDsl` always report
 * exactly the constraints the engine enforced (never a stale patch).
 */
export function deriveEffectiveIr(
  query: BreederQueryIR,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): BreederQueryIR {
  const constraints: BreederQueryIR['constraints'] = {
    allowMirrorHerb: query.overrides.allowMirrorHerb ?? query.constraints.allowMirrorHerb,
    allowDitto: query.overrides.allowDitto ?? query.constraints.allowDitto,
    forbidTrade: query.overrides.forbidTrade ?? query.constraints.forbidTrade,
    forbidEvoItems: query.overrides.forbidEvoItems ?? query.constraints.forbidEvoItems,
    maxHops: Math.min(sessionSettings.maxHops, query.constraints.maxHops) as 1 | 2 | 3,
    excludedFamilies: Array.from(new Set(query.constraints.excludedFamilies)),
  };
  const overrides: BreederQueryIR['overrides'] = {};
  for (const key of OVERRIDE_KEYS) {
    if (constraints[key] !== sessionSettings[key]) {
      overrides[key] = constraints[key];
    }
  }
  return { ...query, constraints, overrides };
}

/**
 * Returns deterministic list of active overrides differing from SessionSettings
 * (for QueryExecutionTrace.activeOverrides and Guided Terminal "Turn override" pills).
 */
export function getActiveOverrides(
  ir: BreederQueryIR,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): (keyof BreederQueryIR['overrides'])[] {
  const active: (keyof BreederQueryIR['overrides'])[] = [];
  for (const key of OVERRIDE_KEYS) {
    if (ir.constraints[key] !== sessionSettings[key]) {
      active.push(key);
    }
  }
  return active;
}

/**
 * B02-M09: kept byte-identical to `contracts/prompts.json`
 * `abstain_pool.buckets` — `merge-settings.test.ts` asserts the equality so the
 * duplication can never drift silently.
 */
export const DEFAULT_ABSTAIN_POOL: Record<AbstainReason, readonly string[]> = {
  battle_stats: [
    'PokéBreeder handles Scarlet & Violet breeding chains, Egg Groups, abilities, natures, and evolutions—not IVs, EVs, base stats, or damage math.',
    'IV/EV spreads, Destiny Knot stat inheritance, and competitive battle calculations are outside PokéBreeder\'s breeding-graph scope.',
    'I can plan Gen 9 Egg Move paths, evolutions, abilities, and natures, but I do not calculate IVs, EVs, stats, or battle damage.',
  ],
  unsupported_gen: [
    'PokéBreeder covers strictly Pokémon Scarlet & Violet (Gen 9 plus DLC); Mega Evolutions, Gigantamax, and non-SV mechanics are unsupported.',
    'This terminal models the Strict Gen 9 Paldea/DLC breeding graph only, so earlier-generation rules and non-SV species are out of scope.',
    'Only Scarlet & Violet breeding and evolution rules are supported here—pre-Gen 9 mechanics, Incenses, and non-SV forms are excluded.',
  ],
  multi_move: [
    'PokéBreeder plans one Egg Move per query. Please ask for one move at a time so I can trace the exact breeding route.',
    'Multiple target Egg Moves in a single request are not supported in DSL v1—split your request into one move per query.',
    'Please target a single Egg Move per query; once you check the first route, you can run a separate query for the next move.',
  ],
  off_topic: [
    'I am PokéBreeder, an offline Scarlet & Violet breeding-graph assistant. Ask me about Egg Moves, evolutions, Egg Bridges, abilities, or natures.',
    'That topic is outside Pokémon Scarlet & Violet breeding and evolution planning. Try asking about a target Pokémon, Egg Move, or evolution path.',
    'PokéBreeder only answers Gen 9 breeding, Egg Group bridge, ability, nature, and evolution questions.',
  ],
};

/**
 * 32-bit FNV-1a hash matching contracts/prompts.json selection_strategy: "deterministic_fnv1a_mod".
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function selectAbstainMessage(
  reason: AbstainReason,
  userQuery: string,
  buckets: Record<AbstainReason, readonly string[]> = DEFAULT_ABSTAIN_POOL
): string {
  const pool = buckets[reason] ?? DEFAULT_ABSTAIN_POOL.off_topic;
  const normalized = userQuery.trim().toLowerCase();
  const idx = fnv1a32(normalized) % pool.length;
  return pool[idx] ?? pool[0] ?? 'Query out of PokéBreeder Gen 9 scope.';
}
