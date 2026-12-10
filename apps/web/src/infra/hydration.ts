import type { PokedexSeedPayload } from '@pokebreeder/core';

import { InfraError } from './errors';

/** One batched Cypher statement plus its parameter rows. */
export interface HydrationStatement {
  cypher: string;
  rows: Record<string, unknown>[];
}

export const HYDRATION_BATCH_SIZE = 500;

export const INDEX_STATEMENTS = [
  'CREATE INDEX ON :Pokemon(slug)',
  'CREATE INDEX ON :EggGroup(slug)',
  'CREATE INDEX ON :Move(slug)',
  'CREATE INDEX ON :Ability(slug)',
  'CREATE INDEX ON :Nature(slug)',
  'CREATE INDEX ON :Pokemon(canBreed)',
  'CREATE INDEX ON :Ability(isHatchBooster)',
] as const;

const POKEMON_CYPHER = `UNWIND $rows AS r CREATE (:Pokemon {
  slug: r.slug, speciesId: r.speciesId, speciesSlug: r.speciesSlug, name: r.name,
  introducedInGen: r.introducedInGen, isDefault: r.isDefault, isRegional: r.isRegional,
  region: r.region, requiresEverstoneForForm: r.requiresEverstoneForForm,
  genderRate: r.genderRate, canBeMale: r.canBeMale, canBeFemale: r.canBeFemale,
  isGenderless: r.isGenderless, isDitto: r.isDitto, isBaby: r.isBaby,
  isLegendary: r.isLegendary, isMythical: r.isMythical, canBreed: r.canBreed,
  hatchCycles: r.hatchCycles, baseStageSlug: r.baseStageSlug,
  firstBreedableStageSlug: r.firstBreedableStageSlug, aliases: r.aliases
})`;

const EGG_GROUP_CYPHER = 'UNWIND $rows AS r CREATE (:EggGroup { slug: r.slug, name: r.name })';
const MOVE_CYPHER =
  'UNWIND $rows AS r CREATE (:Move { slug: r.slug, name: r.name, type: r.type, category: r.category, power: r.power })';
const ABILITY_CYPHER =
  'UNWIND $rows AS r CREATE (:Ability { slug: r.slug, name: r.name, isHatchBooster: r.isHatchBooster })';
const NATURE_CYPHER =
  'UNWIND $rows AS r CREATE (:Nature { slug: r.slug, name: r.name, increasedStat: r.increasedStat, decreasedStat: r.decreasedStat, isNeutral: r.isNeutral })';

const IN_EGG_GROUP_CYPHER =
  'UNWIND $rows AS r MATCH (p:Pokemon { slug: r.from }), (eg:EggGroup { slug: r.to }) CREATE (p)-[:IN_EGG_GROUP]->(eg)';

const LEARNS_MOVE_CYPHER = `UNWIND $rows AS r
MATCH (p:Pokemon { slug: r.from }), (m:Move { slug: r.to })
CREATE (p)-[:LEARNS_MOVE {
  methods: r.props.methods, isEggMove: r.props.isEggMove, canBeDirectDonor: r.props.canBeDirectDonor,
  bestDirectMethod: r.props.bestDirectMethod, learnLevel: r.props.learnLevel,
  mirrorHerbTransferable: r.props.mirrorHerbTransferable, specialItem: r.props.specialItem
}]->(m)`;

const HAS_ABILITY_CYPHER = `UNWIND $rows AS r
MATCH (p:Pokemon { slug: r.from }), (a:Ability { slug: r.to })
CREATE (p)-[:HAS_ABILITY { slot: r.props.slot, isHidden: r.props.isHidden }]->(a)`;

const EVOLVES_TO_CYPHER = `UNWIND $rows AS r
MATCH (a:Pokemon { slug: r.from }), (b:Pokemon { slug: r.to })
CREATE (a)-[:EVOLVES_TO {
  trigger: r.props.trigger, minLevel: r.props.minLevel, item: r.props.item,
  requiresTrade: r.props.requiresTrade, requiresStone: r.props.requiresStone,
  requiresItem: r.props.requiresItem, requiresFriendship: r.props.requiresFriendship,
  timeOfDay: r.props.timeOfDay, genderRequired: r.props.genderRequired,
  conditionNote: r.props.conditionNote
}]->(b)`;

export function assertSeedPayload(value: unknown): asserts value is PokedexSeedPayload {
  const candidate = value as Partial<PokedexSeedPayload> | null;
  if (!candidate || typeof candidate !== 'object') {
    throw new InfraError('SEED_INTEGRITY', 'Seed payload must be a JSON object');
  }
  if (candidate.schemaVersion !== 'seed-v1') {
    throw new InfraError('SEED_INTEGRITY', `Unsupported seed schemaVersion: ${String(candidate.schemaVersion)}`);
  }
  if (candidate.domainPerimeter !== 'strict-gen9-scarlet-violet') {
    throw new InfraError('SEED_INTEGRITY', `Unexpected domainPerimeter: ${String(candidate.domainPerimeter)}`);
  }
  if (!candidate.nodes || !candidate.edges) {
    throw new InfraError('SEED_INTEGRITY', 'Seed payload is missing nodes/edges');
  }
}

function sortBy<T>(rows: T[], key: (row: T) => string): T[] {
  // Code-point order, not localeCompare: hydration must be deterministic
  // across browser locales (schema-gen9-relate §2.6).
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows].sort((a, b) => compare(key(a), key(b)));
}

function pushBatched(
  out: HydrationStatement[],
  cypher: string,
  rows: Record<string, unknown>[],
  batchSize: number,
): void {
  for (let i = 0; i < rows.length; i += batchSize) {
    out.push({ cypher, rows: rows.slice(i, i + batchSize) });
  }
}

/**
 * Deterministic hydration plan (domain-schema-gen9-relate §2.6):
 * nodes sorted by slug → primary-key indexes → edges sorted by (from, to).
 * The worker executes it in order inside one RelateDB transaction.
 */
export function buildHydrationPlan(payload: PokedexSeedPayload, batchSize = HYDRATION_BATCH_SIZE): HydrationStatement[] {
  assertSeedPayload(payload);
  const plan: HydrationStatement[] = [];

  pushBatched(plan, POKEMON_CYPHER, sortBy(payload.nodes.pokemon, (r) => String(r.slug)), batchSize);
  pushBatched(plan, EGG_GROUP_CYPHER, sortBy(payload.nodes.eggGroups, (r) => String(r.slug)), batchSize);
  pushBatched(plan, MOVE_CYPHER, sortBy(payload.nodes.moves, (r) => String(r.slug)), batchSize);
  pushBatched(plan, ABILITY_CYPHER, sortBy(payload.nodes.abilities, (r) => String(r.slug)), batchSize);
  pushBatched(plan, NATURE_CYPHER, sortBy(payload.nodes.natures, (r) => String(r.slug)), batchSize);

  for (const cypher of INDEX_STATEMENTS) plan.push({ cypher, rows: [] });

  const byEdge = (a: { from: string; to: string }, b: { from: string; to: string }): number =>
    (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0);

  pushBatched(plan, IN_EGG_GROUP_CYPHER, [...payload.edges.inEggGroup].sort(byEdge), batchSize);
  pushBatched(plan, LEARNS_MOVE_CYPHER, [...payload.edges.learnsMove].sort(byEdge) as unknown as Record<string, unknown>[], batchSize);
  pushBatched(plan, HAS_ABILITY_CYPHER, [...payload.edges.hasAbility].sort(byEdge) as unknown as Record<string, unknown>[], batchSize);
  pushBatched(plan, EVOLVES_TO_CYPHER, [...payload.edges.evolvesTo].sort(byEdge) as unknown as Record<string, unknown>[], batchSize);

  return plan;
}

/** Counts rows touched by a plan (used for progress heartbeats). */
export function planRowCount(plan: HydrationStatement[]): number {
  return plan.reduce((total, statement) => total + statement.rows.length, 0);
}
