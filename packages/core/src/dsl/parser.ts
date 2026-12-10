import {
  DEFAULT_SETTINGS,
  type AbstainReason,
  type AbilitySpec,
  type BreederQueryIR,
  type NatureStat,
  type QueryIntent,
  type SessionSettings,
} from '../contracts/query-ir.js';
import { DslParseError, resolveEntitySlug } from './entity-resolver.js';
import { mergeQueryWithSettings, type ConstraintOverridePatch } from './merge-settings.js';

const VALID_INTENTS = new Set<QueryIntent>([
  'breeding_plan',
  'evolution_path',
  'egg_bridge',
  'abstain',
]);

const VALID_ABSTAIN_REASONS = new Set<AbstainReason>([
  'battle_stats',
  'unsupported_gen',
  'multi_move',
  'off_topic',
]);

const VALID_STATS = new Set<NatureStat>([
  'attack',
  'defense',
  'sp_atk',
  'sp_def',
  'speed',
]);

const VALID_EGG_GROUPS = new Set<string>([
  'Monster',
  'Water 1',
  'Bug',
  'Flying',
  'Field',
  'Fairy',
  'Grass',
  'Human-Like',
  'Water 3',
  'Mineral',
  'Amorphous',
  'Water 2',
  'Ditto',
  'Dragon',
  'Undiscovered',
]);

const VALID_NATURES = new Set<string>([
  'Hardy',
  'Lonely',
  'Brave',
  'Adamant',
  'Naughty',
  'Bold',
  'Docile',
  'Relaxed',
  'Impish',
  'Lax',
  'Timid',
  'Hasty',
  'Serious',
  'Jolly',
  'Naive',
  'Modest',
  'Mild',
  'Quiet',
  'Bashful',
  'Rash',
  'Calm',
  'Gentle',
  'Sassy',
  'Careful',
  'Quirky',
]);

const KNOWN_KEYS = new Set<string>([
  'intent',
  'target',
  'partner',
  'move',
  'ability',
  'nature',
  'nature_up',
  'nature_down',
  'hatch_booster',
  'from',
  'to',
  'group_a',
  'group_b',
  'reason',
  'mirror_herb',
  'ditto',
  'trade',
  'evo_items',
  'exclude',
]);

function parsePolicy(value: string, field: string): boolean {
  if (value === 'allow') return true;
  if (value === 'forbid') return false;
  throw new DslParseError(
    'DSL_SYNTAX_ERROR',
    `Invalid policy "${value}" for "${field}". Expected "allow" or "forbid".`,
    field
  );
}

function parseStat(value: string, field: string): NatureStat {
  if (VALID_STATS.has(value as NatureStat)) {
    return value as NatureStat;
  }
  throw new DslParseError('DSL_SYNTAX_ERROR', `Invalid stat "${value}" for "${field}".`, field);
}

function parseEntityList(value: string): string[] {
  const parts = value.split(', ').map((p) => p.trim());
  if (parts.length === 0 || parts.length > 5 || parts.some((p) => p.length === 0)) {
    throw new DslParseError(
      'DSL_SYNTAX_ERROR',
      `Invalid exclude list "${value}". Expected 1..5 comma-separated Pokémon names.`,
      'exclude'
    );
  }
  return parts.map((name) => resolveEntitySlug('pokemon', name, 'exclude'));
}

/**
 * Parses Form A flat DSL text into a normalized BreederQueryIR without mutating SessionSettings.
 */
export function parseDsl(
  dslText: string,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): BreederQueryIR {
  const normalized = dslText.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    throw new DslParseError('DSL_SYNTAX_ERROR', 'DSL input cannot be empty.');
  }

  const lines = normalized.split('\n');
  const fields = new Map<string, string>();
  const orderedKeys: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const match = /^([a-z][a-z0-9_]*):\s*(.+)$/.exec(line);
    if (!match) {
      throw new DslParseError(
        'DSL_SYNTAX_ERROR',
        `Malformed DSL line ${i + 1}: "${line}". Expected "key: value".`
      );
    }
    const key = match[1]!;
    const val = match[2]!.trim();

    if (!KNOWN_KEYS.has(key)) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        `Unsupported DSL key "${key}" (DSL v1 rejects out-of-schema keys such as maxHops).`,
        key
      );
    }
    if (fields.has(key)) {
      throw new DslParseError('DSL_INVALID_SHAPE', `Duplicate DSL key "${key}".`, key);
    }
    fields.set(key, val);
    orderedKeys.push(key);
  }

  if (orderedKeys[0] !== 'intent') {
    throw new DslParseError(
      'DSL_SYNTAX_ERROR',
      `First DSL line must be "intent:", got "${orderedKeys[0] ?? 'none'}".`,
      'intent'
    );
  }

  const rawIntent = fields.get('intent')!;
  if (!VALID_INTENTS.has(rawIntent as QueryIntent)) {
    throw new DslParseError('DSL_INVALID_SHAPE', `Unknown intent "${rawIntent}".`, 'intent');
  }
  const intent = rawIntent as QueryIntent;

  const assertAllowedKeys = (allowed: Set<string>, branchName: string) => {
    for (const key of orderedKeys) {
      if (key === 'intent') continue;
      if (!allowed.has(key)) {
        throw new DslParseError(
          'DSL_INVALID_SHAPE',
          `Field "${key}" is not allowed in ${branchName}.`,
          key
        );
      }
    }
  };

  if (intent === 'abstain') {
    assertAllowedKeys(new Set(['reason']), 'abstain');
    const reason = fields.get('reason');
    if (!reason || !VALID_ABSTAIN_REASONS.has(reason as AbstainReason)) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        `Invalid or missing abstain reason "${reason ?? ''}".`,
        'reason'
      );
    }
    const { constraints, overrides } = mergeQueryWithSettings({}, sessionSettings, []);
    return {
      schemaVersion: 'ir-v1',
      intent: 'abstain',
      entities: {},
      constraints,
      overrides,
      abstainReason: reason as AbstainReason,
    };
  }

  const overridePatch: ConstraintOverridePatch = {};
  if (fields.has('mirror_herb')) {
    overridePatch.allowMirrorHerb = parsePolicy(fields.get('mirror_herb')!, 'mirror_herb');
  }
  if (fields.has('ditto')) {
    overridePatch.allowDitto = parsePolicy(fields.get('ditto')!, 'ditto');
  }
  if (fields.has('trade')) {
    overridePatch.forbidTrade = !parsePolicy(fields.get('trade')!, 'trade');
  }
  if (fields.has('evo_items')) {
    overridePatch.forbidEvoItems = !parsePolicy(fields.get('evo_items')!, 'evo_items');
  }

  const excludedFamilies = fields.has('exclude')
    ? parseEntityList(fields.get('exclude')!)
    : [];

  const { constraints, overrides } = mergeQueryWithSettings(
    overridePatch,
    sessionSettings,
    excludedFamilies
  );

  if (intent === 'egg_bridge') {
    assertAllowedKeys(
      new Set(['group_a', 'group_b', 'trade', 'evo_items', 'exclude']),
      'egg_bridge'
    );
    const rawA = fields.get('group_a');
    const rawB = fields.get('group_b');
    if (!rawA || !rawB) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        'egg_bridge requires both "group_a" and "group_b".'
      );
    }
    if (!VALID_EGG_GROUPS.has(rawA)) {
      throw new DslParseError('ENTITY_UNRESOLVED', `Invalid Egg Group "${rawA}".`, 'group_a');
    }
    if (!VALID_EGG_GROUPS.has(rawB)) {
      throw new DslParseError('ENTITY_UNRESOLVED', `Invalid Egg Group "${rawB}".`, 'group_b');
    }
    return {
      schemaVersion: 'ir-v1',
      intent: 'egg_bridge',
      entities: {
        groupA: resolveEntitySlug('egg_group', rawA, 'group_a'),
        groupB: resolveEntitySlug('egg_group', rawB, 'group_b'),
      },
      constraints,
      overrides,
    };
  }

  if (intent === 'evolution_path') {
    assertAllowedKeys(
      new Set(['from', 'to', 'trade', 'evo_items', 'exclude']),
      'evolution_path'
    );
    const rawFrom = fields.get('from');
    const rawTo = fields.get('to');
    if (!rawFrom && !rawTo) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        'evolution_path requires at least one of "from" or "to".'
      );
    }
    const entities: BreederQueryIR['entities'] = {};
    if (rawFrom) entities.fromPokemon = resolveEntitySlug('pokemon', rawFrom, 'from');
    if (rawTo) entities.toPokemon = resolveEntitySlug('pokemon', rawTo, 'to');
    return {
      schemaVersion: 'ir-v1',
      intent: 'evolution_path',
      entities,
      constraints,
      overrides,
    };
  }

  // intent === 'breeding_plan'
  const hasTarget = fields.has('target');
  const hasHatchBooster = fields.has('hatch_booster');

  if (hasTarget) {
    if (hasHatchBooster) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        'breeding_plan cannot combine "target" and "hatch_booster".',
        'hatch_booster'
      );
    }
    const targetSlug = resolveEntitySlug('pokemon', fields.get('target')!, 'target');

    if (fields.has('partner')) {
      assertAllowedKeys(
        new Set(['target', 'partner', 'ditto', 'trade', 'evo_items']),
        'breeding_plan (partner)'
      );
      const partnerSlug = resolveEntitySlug('pokemon', fields.get('partner')!, 'partner');
      return {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: targetSlug, partnerPokemon: partnerSlug },
        constraints,
        overrides,
      };
    }

    assertAllowedKeys(
      new Set([
        'target',
        'move',
        'ability',
        'nature',
        'nature_up',
        'nature_down',
        'mirror_herb',
        'ditto',
        'trade',
        'evo_items',
        'exclude',
      ]),
      'breeding_plan (target)'
    );

    const entities: BreederQueryIR['entities'] = { targetPokemon: targetSlug };
    if (fields.has('move')) {
      entities.move = resolveEntitySlug('move', fields.get('move')!, 'move');
    }
    if (fields.has('ability')) {
      const rawAb = fields.get('ability')!;
      if (rawAb.toLowerCase() === 'hidden') {
        entities.ability = { kind: 'hidden' };
      } else {
        const abSlug = resolveEntitySlug('ability', rawAb, 'ability');
        const spec: AbilitySpec = { kind: 'named', slug: abSlug };
        entities.ability = spec;
      }
    }

    const hasNature = fields.has('nature');
    const hasNatureUp = fields.has('nature_up');
    const hasNatureDown = fields.has('nature_down');
    if (hasNature && (hasNatureUp || hasNatureDown)) {
      throw new DslParseError(
        'DSL_INVALID_SHAPE',
        'Cannot combine "nature" with "nature_up" / "nature_down".',
        'nature'
      );
    }
    if (hasNature) {
      const rawNat = fields.get('nature')!;
      if (!VALID_NATURES.has(rawNat)) {
        throw new DslParseError('ENTITY_UNRESOLVED', `Invalid Nature "${rawNat}".`, 'nature');
      }
      entities.nature = resolveEntitySlug('nature', rawNat, 'nature');
    }
    if (hasNatureUp) {
      entities.natureUp = parseStat(fields.get('nature_up')!, 'nature_up');
    }
    if (hasNatureDown) {
      entities.natureDown = parseStat(fields.get('nature_down')!, 'nature_down');
    }

    return {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities,
      constraints,
      overrides,
    };
  }

  if (hasHatchBooster) {
    assertAllowedKeys(
      new Set(['hatch_booster', 'trade', 'evo_items', 'exclude']),
      'breeding_plan (hatch_booster)'
    );
    if (fields.get('hatch_booster') !== 'true') {
      throw new DslParseError(
        'DSL_SYNTAX_ERROR',
        'hatch_booster must have value "true".',
        'hatch_booster'
      );
    }
    return {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { hatchBooster: true },
      constraints,
      overrides,
    };
  }

  // Sub-branch C: Pure Nature Lookup
  // B02-L15: constraint overrides participate in the nature_lookup round-trip
  // exactly like in the target branch (same keys, same policy values).
  assertAllowedKeys(
    new Set([
      'nature',
      'nature_up',
      'nature_down',
      'mirror_herb',
      'ditto',
      'trade',
      'evo_items',
      'exclude',
    ]),
    'breeding_plan (nature_lookup)'
  );
  const hasNature = fields.has('nature');
  const hasNatureUp = fields.has('nature_up');
  const hasNatureDown = fields.has('nature_down');
  if (!hasNature && !hasNatureUp && !hasNatureDown) {
    throw new DslParseError(
      'DSL_INVALID_SHAPE',
      'breeding_plan requires target, hatch_booster, or nature/nature_up/nature_down.'
    );
  }
  if (hasNature && (hasNatureUp || hasNatureDown)) {
    throw new DslParseError(
      'DSL_INVALID_SHAPE',
      'Cannot combine "nature" with "nature_up" / "nature_down".',
      'nature'
    );
  }

  const entities: BreederQueryIR['entities'] = {};
  if (hasNature) {
    const rawNat = fields.get('nature')!;
    if (!VALID_NATURES.has(rawNat)) {
      throw new DslParseError('ENTITY_UNRESOLVED', `Invalid Nature "${rawNat}".`, 'nature');
    }
    entities.nature = resolveEntitySlug('nature', rawNat, 'nature');
  }
  if (hasNatureUp) entities.natureUp = parseStat(fields.get('nature_up')!, 'nature_up');
  if (hasNatureDown) entities.natureDown = parseStat(fields.get('nature_down')!, 'nature_down');

  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities,
    constraints,
    overrides,
  };
}
