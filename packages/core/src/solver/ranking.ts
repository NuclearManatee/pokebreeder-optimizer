import type {
  BreedingAcquireMethod,
  EvolutionEdgeInfo,
  PokemonSnapshot,
} from '../contracts/solver-types.js';

export type SortKey = readonly (number | string)[];

/**
 * Shared evolutionary edge friction (domain-solver-ranking §3.2):
 * 1: Plain level-up
 * 2: Conditional evolution (friendship, timeOfDay, gender, trigger='other', conditionNote)
 * 3: Item / Stone evolution
 * 4: Trade evolution
 */
export function computeEdgeFriction(edge: EvolutionEdgeInfo): 1 | 2 | 3 | 4 {
  if (edge.requiresTrade) return 4;
  if (edge.requiresItem || edge.requiresStone) return 3;
  if (
    edge.requiresFriendship ||
    edge.timeOfDay !== null ||
    edge.genderRequired !== null ||
    edge.trigger === 'other' ||
    edge.conditionNote !== null
  ) {
    return 2;
  }
  return 1;
}

export function aggregateChainFriction(edges: readonly EvolutionEdgeInfo[]): [number, number] {
  if (edges.length === 0) return [0, 0];
  let maxF = 0;
  for (const e of edges) {
    const f = computeEdgeFriction(e);
    if (f > maxF) maxF = f;
  }
  return [maxF, edges.length];
}

export function sumEdgeFriction(edges: readonly EvolutionEdgeInfo[]): number {
  let total = 0;
  for (const e of edges) total += computeEdgeFriction(e);
  return total;
}

/**
 * Finds the minimum-friction evolution edge sequence from `fromSlug` to `toSlug`
 * respecting `forbidTrade` and `forbidEvoItems`. Returns `null` if unreachable.
 */
export function findBestEvolutionChain(
  fromSlug: string,
  toSlug: string,
  allEdges: readonly EvolutionEdgeInfo[],
  constraints: { forbidTrade: boolean; forbidEvoItems: boolean }
): EvolutionEdgeInfo[] | null {
  if (fromSlug === toSlug) return [];

  const allowedEdges = allEdges.filter((e) => {
    if (constraints.forbidTrade && e.requiresTrade) return false;
    if (constraints.forbidEvoItems && e.requiresItem) return false;
    return true;
  });

  const byFrom = new Map<string, EvolutionEdgeInfo[]>();
  for (const e of allowedEdges) {
    let list = byFrom.get(e.from);
    if (!list) {
      list = [];
      byFrom.set(e.from, list);
    }
    list.push(e);
  }

  let bestPath: EvolutionEdgeInfo[] | null = null;
  let bestTuple: [number, number] | null = null;
  let bestChainKey: string | null = null;

  const dfs = (cur: string, path: EvolutionEdgeInfo[], visited: Set<string>) => {
    if (cur === toSlug) {
      const tuple = aggregateChainFriction(path);
      // B02-M01: equal (maxEdgeFriction, totalEvoSteps) tuples are broken by a
      // lexicographic slug-chain key so the winner can never depend on the
      // runtime's row delivery order.
      const chainKey = path.map((e) => `${e.from}>${e.to}`).join('|');
      if (
        bestTuple === null ||
        tuple[0] < bestTuple[0] ||
        (tuple[0] === bestTuple[0] &&
          (tuple[1] < bestTuple[1] ||
            (tuple[1] === bestTuple[1] && (bestChainKey === null || chainKey < bestChainKey))))
      ) {
        bestTuple = tuple;
        bestPath = [...path];
        bestChainKey = chainKey;
      }
      return;
    }
    if (path.length >= 4) return;
    for (const edge of byFrom.get(cur) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      path.push(edge);
      dfs(edge.to, path, visited);
      path.pop();
      visited.delete(edge.to);
    }
  };

  dfs(fromSlug, [], new Set([fromSlug]));
  return bestPath;
}

export function compareSortKeys(a: SortKey, b: SortKey): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    if (va === undefined && vb === undefined) return 0;
    if (va === undefined) return -1;
    if (vb === undefined) return 1;
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return va - vb;
    } else {
      const sa = String(va);
      const sb = String(vb);
      if (sa < sb) return -1;
      if (sa > sb) return 1;
    }
  }
  return 0;
}

export function donorMethodRank(
  method: BreedingAcquireMethod | undefined,
  specialItem?: string | null
): number {
  if (specialItem) return 3;
  switch (method) {
    case 'level-up':
      return 0;
    case 'machine':
      return 1;
    case 'tutor':
      return 2;
    case 'light-ball':
      return 3;
    case 'mirror-herb':
      return 0;
    default:
      return 4;
  }
}

function donorGenderPenalty(genderRate: number): number {
  if (genderRate <= 4) return 0; // >= 50% male (0, 1, 2, 4)
  if (genderRate === 6) return 1; // 25% male
  return 2; // 12.5% male (7) or unexpected
}

function bridgeGenderPenalty(genderRate: number): number {
  if (genderRate === 4) return 0; // 50/50
  if (genderRate === 2 || genderRate === 6) return 1; // 75/25 or 25/75
  return 2; // 87.5/12.5 (1 or 7)
}

/**
 * §3.3.1 · breeding_plan (Egg Move Chains & Mirror Herb Transfer) — 5-key ascending comparator.
 */
export function buildBreedingMoveSortKey(params: {
  hopCount: number;
  donor: PokemonSnapshot;
  bridges: readonly PokemonSnapshot[];
  sharedEggGroups?: ReadonlyArray<{ slug: string }>;
  targetBreedable?: PokemonSnapshot;
  donorLearnMethod?: BreedingAcquireMethod;
  donorLearnLevel?: number | null;
  donorSpecialItem?: string | null;
  requiredEvolutions: readonly EvolutionEdgeInfo[];
  usesDitto: boolean;
}): SortKey {
  const methodCost = donorMethodRank(params.donorLearnMethod, params.donorSpecialItem);
  const [maxF, totalEvo] = aggregateChainFriction(params.requiredEvolutions);

  let genderPenalty = 0;
  if (params.hopCount > 0 && !params.usesDitto) {
    genderPenalty += donorGenderPenalty(params.donor.genderRate);
    for (const br of params.bridges) {
      genderPenalty += bridgeGenderPenalty(br.genderRate);
    }
  }

  const chainBreeders = [params.donor, ...params.bridges];
  const formEverstoneCount = chainBreeders.filter((n) => n.requiresEverstoneForForm).length;

  const hatchStages =
    params.hopCount > 0 && params.targetBreedable
      ? [...chainBreeders, params.targetBreedable]
      : chainBreeders;
  const avgHatchCycles =
    hatchStages.reduce((acc, s) => acc + s.hatchCycles, 0) / Math.max(1, hatchStages.length);

  // Critical: use nullish coalescing ?? so learnLevel === 0 remains 0 (never degrades to 999)
  const learnLevelKey = params.donorLearnLevel ?? 999;
  const egKey = (params.sharedEggGroups ?? []).map((g) => g.slug).join(',');
  const chainSlugTuple = [
    params.donor.slug,
    ...params.bridges.map((b) => b.slug),
    params.targetBreedable?.slug ?? '',
    egKey,
  ].join('>');

  return [
    params.hopCount,
    methodCost,
    maxF,
    totalEvo,
    genderPenalty,
    formEverstoneCount,
    avgHatchCycles,
    learnLevelKey,
    params.donor.speciesId,
    params.donor.slug,
    chainSlugTuple,
  ];
}

/**
 * §3.3.2 · evolution_path — 4-key ascending comparator.
 */
export function buildEvolutionPathSortKey(
  path: readonly PokemonSnapshot[],
  edges: readonly EvolutionEdgeInfo[]
): SortKey {
  const [maxF] = aggregateChainFriction(edges);
  const sumF = sumEdgeFriction(edges);
  const levelCost = edges.reduce((acc, e) => acc + (e.minLevel ?? 999), 0);
  const target = path[path.length - 1]!;
  const pathSlugTuple = path.map((n) => n.slug).join('>');

  return [edges.length, maxF, sumF, levelCost, target.speciesId, pathSlugTuple];
}

/**
 * §3.3.3 · egg_bridge — 5-key ascending comparator.
 */
export function buildEggBridgeSortKey(
  bridge: PokemonSnapshot,
  requiredEvolutions: readonly EvolutionEdgeInfo[]
): SortKey {
  const bidirectional = bridge.canBeMale && bridge.canBeFemale ? 0 : 1;
  const genderBalance = Math.abs(bridge.genderRate - 4);
  const [maxF, totalEvo] = aggregateChainFriction(requiredEvolutions);
  return [bidirectional, genderBalance, maxF, totalEvo, bridge.hatchCycles, bridge.speciesId, bridge.slug];
}

/**
 * §3.3.4 · breeding_plan Hatch Booster — 3-key ascending comparator.
 */
export function buildHatchBoosterSortKey(
  pokemon: PokemonSnapshot,
  isHidden: boolean,
  requiredEvolutions: readonly EvolutionEdgeInfo[]
): SortKey {
  const accessibility = isHidden ? 1 : 0;
  const [maxF, totalEvo] = aggregateChainFriction(requiredEvolutions);
  return [accessibility, maxF, totalEvo, pokemon.speciesId, pokemon.slug];
}
